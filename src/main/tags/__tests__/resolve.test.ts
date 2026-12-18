import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runMigrations } from '../../db/migrations'
import { normalizeSurface } from '../normalize'
import {
  applyProductPlan,
  type FindSynonyms,
  ingredientTagLabels,
  resolveProducts
} from '../resolve'
import type { SeedEntry } from '../seed'
import { seedFromEntries } from '../seed'

const SEED: SeedEntry[] = [
  {
    slug: 'tomato',
    label: 'Помидор',
    kind: 'ingredient',
    aliases: ['помидоры', 'томат', 'томаты']
  },
  {
    slug: 'bell_pepper',
    label: 'Болгарский перец',
    kind: 'ingredient',
    aliases: ['перец болгарский', 'сладкий перец']
  },
  { slug: 'chicken', label: 'Курица', kind: 'ingredient', aliases: ['куриное филе'] },
  { slug: 'currant', label: 'Чёрная смородина', kind: 'ingredient', aliases: [] },
  { slug: 'cherry', label: 'Черри', kind: 'ingredient', aliases: ['помидоры черри'] },
  { slug: 'soup', label: 'Суп', kind: 'dish_type', aliases: ['бульон'] },
  { slug: 'liver', label: 'Печень', kind: 'ingredient', aliases: ['печень куриная'] },
  {
    slug: 'dessert',
    label: 'Десерт',
    kind: 'dish_type',
    aliases: ['сладкое'],
    exact_aliases: ['печенье']
  }
]

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  seedFromEntries(db, SEED)
})

afterEach(() => db.close())

const idOf = (slug: string): number =>
  (
    db.prepare<[string], { id: number }>('SELECT id FROM tags WHERE slug=?').get(slug) as {
      id: number
    }
  ).id

const product = (
  name: string,
  tag: string | null = null
): { name: string; tag: string | null } => ({
  name,
  tag
})

const noSynonyms = (): ReturnType<typeof vi.fn<FindSynonyms>> =>
  vi.fn<FindSynonyms>(async (names) => Object.fromEntries(names.map((n) => [n, null])))

describe('ingredientTagLabels', () => {
  it('lists enabled ingredient labels only, by label', () => {
    db.prepare("UPDATE tags SET disabled=1 WHERE slug='chicken'").run()

    expect(ingredientTagLabels(db)).toEqual([
      'Болгарский перец',
      'Печень',
      'Помидор',
      'Черри',
      'Чёрная смородина'
    ])
  })
})

describe('resolveProducts', () => {
  it('reuses a tag whose label differs only in case or ё', async () => {
    const find = noSynonyms()

    const plan = await resolveProducts(
      db,
      [product('чёрная смородина'), product('ЧЕРНАЯ СМОРОДИНА')],
      find
    )

    expect(plan).toEqual({ tagIds: [idOf('currant')], aliases: [], create: [] })
    expect(find).not.toHaveBeenCalled()
  })

  it('uses the label the model matched', async () => {
    const plan = await resolveProducts(db, [product('помидорчики', 'Помидор')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('tomato')])
    expect(plan.create).toEqual([])
  })

  it('ignores a model tag label that is not in the library', async () => {
    const plan = await resolveProducts(db, [product('Томаты', 'Нет такого тега')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('tomato')])
  })

  it('matches a name to an alias regardless of word order', async () => {
    const plan = await resolveProducts(db, [product('Перец сладкий')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('bell_pepper')])
  })

  it('matches a name through an existing alias', async () => {
    const plan = await resolveProducts(db, [product('Томаты')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('tomato')])
  })

  it('drops a product whose tag is disabled', async () => {
    db.prepare("UPDATE tags SET disabled=1 WHERE slug='tomato'").run()
    const find = noSynonyms()

    const plan = await resolveProducts(db, [product('Томаты'), product('Помидор')], find)

    expect(plan).toEqual({ tagIds: [], aliases: [], create: [] })
    expect(find).not.toHaveBeenCalled()
  })

  it('uses a tag of another kind with the same label', async () => {
    const plan = await resolveProducts(db, [product('суп')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('soup')])
    expect(plan.create).toEqual([])
  })

  it('never tags a dish type through a stem alias such as бульон', async () => {
    const plan = await resolveProducts(db, [product('Бульон')], noSynonyms())

    expect(plan.tagIds).toEqual([])
    expect(plan.create).toEqual(['Бульон'])
  })

  it('does not tag печенье as печень, which stem alike', async () => {
    const plan = await resolveProducts(db, [product('Печенье', 'Печень')], noSynonyms())

    expect(plan.tagIds).toEqual([])
    expect(plan.create).toEqual(['Печенье'])
  })

  it('still tags печень as печень', async () => {
    const plan = await resolveProducts(db, [product('печень')], noSynonyms())

    expect(plan.tagIds).toEqual([idOf('liver')])
  })

  it('asks for synonyms only for leftovers, in one call', async () => {
    const find = noSynonyms()

    await resolveProducts(db, [product('Томаты'), product('Тыква'), product('Кабачок')], find)

    expect(find).toHaveBeenCalledTimes(1)
    expect(find).toHaveBeenCalledWith(
      ['Тыква', 'Кабачок'],
      ['Болгарский перец', 'Курица', 'Печень', 'Помидор', 'Черри', 'Чёрная смородина']
    )
  })

  it('makes no synonym call when every product matched', async () => {
    const find = noSynonyms()

    await resolveProducts(db, [product('Томаты'), product('Курица')], find)

    expect(find).not.toHaveBeenCalled()
  })

  it('adds a synonym as an alias of the matched tag', async () => {
    db.prepare('UPDATE tag_aliases SET disabled=1 WHERE lemma=?').run(
      normalizeSurface('помидоры черри')
    )
    const find = vi.fn<FindSynonyms>(async () => ({ 'Томаты-черри': 'Помидор' }))

    const plan = await resolveProducts(db, [product('Томаты-черри')], find)

    expect(plan.tagIds).toEqual([idOf('tomato')])
    expect(plan.aliases).toEqual([
      { tagId: idOf('tomato'), lemma: normalizeSurface('Томаты-черри') }
    ])
    expect(plan.create).toEqual([])
  })

  it('adds no alias when another tag owns the lemma', async () => {
    // The owner's alias is disabled, so step 2 skips it, but the lemma still belongs to that tag.
    db.prepare('UPDATE tag_aliases SET disabled=1 WHERE lemma=?').run(
      normalizeSurface('помидоры черри')
    )
    const find = vi.fn<FindSynonyms>(async () => ({ 'Помидоры черри': 'Помидор' }))

    const plan = await resolveProducts(db, [product('Помидоры черри')], find)

    expect(plan.tagIds).toEqual([idOf('tomato')])
    expect(plan.aliases).toEqual([])
  })

  it('treats a synonym label not in the library as new', async () => {
    const find = vi.fn<FindSynonyms>(async () => ({ Тыква: 'Выдуманный тег' }))

    const plan = await resolveProducts(db, [product('Тыква')], find)

    expect(plan).toEqual({ tagIds: [], aliases: [], create: ['Тыква'] })
  })

  it('creates one tag for two new names with the same stems', async () => {
    const find = noSynonyms()

    const plan = await resolveProducts(
      db,
      [product('Красная чечевица'), product('чечевица красная')],
      find
    )

    expect(plan.create).toEqual(['Красная чечевица'])
    expect(find).toHaveBeenCalledWith(['Красная чечевица'], expect.any(Array))
  })

  it('upper-cases the first letter of a new label', async () => {
    const plan = await resolveProducts(db, [product('тыква')], noSynonyms())

    expect(plan.create).toEqual(['Тыква'])
  })

  it('reuses a synonym answer for every spelling of the same product', async () => {
    const find = vi.fn<FindSynonyms>(async () => ({ 'Помидоры черри': 'Помидор' }))
    db.prepare('UPDATE tag_aliases SET disabled=1 WHERE lemma=?').run(
      normalizeSurface('помидоры черри')
    )

    const plan = await resolveProducts(
      db,
      [product('Помидоры черри'), product('черри помидоры')],
      find
    )

    expect(plan.tagIds).toEqual([idOf('tomato')])
    expect(find).toHaveBeenCalledWith(['Помидоры черри'], expect.any(Array))
  })
})

describe('applyProductPlan', () => {
  it('creates a new ingredient tag with its primary alias and a user source', () => {
    const [id] = applyProductPlan(db, { tagIds: [], aliases: [], create: ['Тыква'] })

    const tag = db.prepare('SELECT * FROM tags WHERE id=?').get(id) as Record<string, unknown>
    expect(tag).toMatchObject({ label: 'Тыква', kind: 'ingredient', source: 'user', disabled: 0 })
    expect(String(tag.slug)).toMatch(/^тыква_/)
    expect(db.prepare('SELECT * FROM tag_aliases WHERE tag_id=?').all(id)).toEqual([
      expect.objectContaining({
        lemma: normalizeSurface('Тыква'),
        is_primary: 1,
        source: 'user',
        match_mode: 'stem',
        disabled: 0
      })
    ])
  })

  it('returns existing and new ids without duplicates, and writes the aliases', () => {
    const tomato = idOf('tomato')

    const ids = applyProductPlan(db, {
      tagIds: [tomato, tomato],
      aliases: [{ tagId: tomato, lemma: 'помидор черр' }],
      create: ['Тыква']
    })

    expect(ids).toHaveLength(2)
    expect(ids).toContain(tomato)
    expect(
      db
        .prepare('SELECT source, is_primary FROM tag_aliases WHERE tag_id=? AND lemma=?')
        .get(tomato, 'помидор черр')
    ).toEqual({ source: 'user', is_primary: 0 })
  })
})
