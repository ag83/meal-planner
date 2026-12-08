import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runMigrations } from '../migrations'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
})

afterEach(() => {
  db.close()
})

const namesOf = (type: 'table' | 'index'): string[] =>
  db
    .prepare<[string], { name: string }>('SELECT name FROM sqlite_master WHERE type=?')
    .all(type)
    .map((r) => r.name)

const insertRecipe = (columns: Record<string, unknown>): void => {
  const row = { created_at: 1, updated_at: 1, ...columns }
  const names = Object.keys(row)
  db.prepare(
    `INSERT INTO recipes (${names.join(',')}) VALUES (${names.map((n) => `@${n}`).join(',')})`
  ).run(row)
}

const photo = { id: 'p1', type: 'ocr', sha256: 'abc', ext: 'jpg' }
const web = { id: 'w1', type: 'web', source_url: 'https://example.com/a' }

const insertTag = (): number =>
  db
    .prepare(
      `INSERT INTO tags (slug, label, kind, source, created_at) VALUES ('t1','T','ingredient','builtin',1)`
    )
    .run().lastInsertRowid as number

describe('runMigrations', () => {
  it('creates all expected tables', () => {
    expect(namesOf('table')).toEqual(
      expect.arrayContaining([
        'recipes',
        'tags',
        'tag_aliases',
        'recipe_tags',
        'recipe_tag_suppressions'
      ])
    )
  })

  it('creates the lookup indices', () => {
    expect(namesOf('index')).toEqual(
      expect.arrayContaining(['idx_tags_kind', 'idx_tag_aliases_lemma', 'idx_recipe_tags_tag'])
    )
  })

  it('builds the whole schema as a single version', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(1)
  })

  it('is idempotent — running twice does not throw', () => {
    expect(() => runMigrations(db)).not.toThrow()
  })

  it('refuses a database from a newer schema instead of running against it', () => {
    const newer = new Database(':memory:')
    newer.pragma('user_version = 9')

    expect(() => runMigrations(newer)).toThrow(
      'This database was created by a newer version of Meal Planner (database version 9).'
    )
    newer.close()
  })
})

describe('recipes table', () => {
  it('creates the v7 recipes table', () => {
    const columns = (db.pragma('table_info(recipes)') as { name: string }[]).map((c) => c.name)
    expect(columns).toEqual([
      'id',
      'type',
      'source_url',
      'sha256',
      'ext',
      'width',
      'height',
      'bytes',
      'title',
      'text',
      'ingredients',
      'steps',
      'created_at',
      'updated_at',
      'missing'
    ])
  })

  it('accepts a photo recipe and a web recipe without an image', () => {
    insertRecipe(photo)
    insertRecipe(web)
    expect(db.prepare('SELECT COUNT(*) AS n FROM recipes').get()).toEqual({ n: 2 })
  })

  it.each([
    ['an unknown type', { ...photo, type: 'pdf' }],
    ['a web recipe without a source URL', { ...web, source_url: null }],
    ['a photo recipe without a hash', { ...photo, sha256: null }],
    ['a photo recipe without an image', { ...photo, ext: null }]
  ])('rejects %s', (_case, row) => {
    expect(() => insertRecipe(row)).toThrow('CHECK constraint failed')
  })

  it('lets several web recipes go without a hash', () => {
    insertRecipe(web)
    expect(() =>
      insertRecipe({ ...web, id: 'w2', source_url: 'https://example.com/b' })
    ).not.toThrow()
  })

  it.each([
    ['source URL', web, { ...web, id: 'w2' }],
    ['photo hash', photo, { ...photo, id: 'p2' }]
  ])('rejects a repeated %s', (_case, first, second) => {
    insertRecipe(first)
    expect(() => insertRecipe(second)).toThrow('UNIQUE constraint failed')
  })

  it('defaults missing to 0', () => {
    insertRecipe(photo)
    expect(db.prepare('SELECT missing FROM recipes').get()).toEqual({ missing: 0 })
  })
})

describe('tag tables', () => {
  it('tag_aliases has match_mode defaulting to stem', () => {
    db.prepare(
      `INSERT INTO tag_aliases (tag_id, lemma, is_primary, source) VALUES (?,'лемма',1,'builtin')`
    ).run(insertTag())
    expect(db.prepare('SELECT match_mode FROM tag_aliases').get()).toEqual({ match_mode: 'stem' })
  })

  it('tag_aliases rejects an unknown match_mode', () => {
    const tagId = insertTag()
    expect(() => {
      db.prepare(
        `INSERT INTO tag_aliases (tag_id, lemma, is_primary, source, match_mode) VALUES (?,'лемма',1,'builtin','bogus')`
      ).run(tagId)
    }).toThrow('CHECK constraint failed')
  })

  it('tag kind constraint rejects unknown kind', () => {
    expect(() => {
      db.prepare(
        `INSERT INTO tags (slug, label, kind, source, created_at) VALUES ('x','X','bad','builtin',1)`
      ).run()
    }).toThrow('CHECK constraint failed')
  })

  it('cascades recipe deletion to recipe_tags and suppressions', () => {
    insertRecipe(photo)
    const tagId = insertTag()
    db.prepare(
      `INSERT INTO recipe_tags (recipe_id, tag_id, confidence, source) VALUES ('p1',?,1.0,'user')`
    ).run(tagId)
    db.prepare(`INSERT INTO recipe_tag_suppressions (recipe_id, tag_id) VALUES ('p1',?)`).run(tagId)

    db.prepare('DELETE FROM recipes WHERE id=?').run('p1')

    expect(db.prepare('SELECT COUNT(*) AS n FROM recipe_tags').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM recipe_tag_suppressions').get()).toEqual({ n: 0 })
  })
})
