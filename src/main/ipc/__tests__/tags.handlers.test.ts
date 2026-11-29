import fs from 'fs/promises'
import path from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TagSuggestion, TagWithAliases } from '../../../shared/types'
import { invoke, makeTempDir, paths } from '../../__tests__/electronMock'
import { closeDb, getDb } from '../../db/connection'
import { vaultManager } from '../../vault/manager'
import { registerTagHandlers } from '../tags'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

let root: string

const allTags = (kind?: string): Promise<TagWithAliases[]> => invoke('tags:list', kind)

const findTag = async (label: string): Promise<TagWithAliases> => {
  const tag = (await allTags()).find((t) => t.label === label)
  if (!tag) throw new Error(`No tag ${label}`)
  return tag
}

describe('tag handlers without a vault', () => {
  beforeAll(() => registerTagHandlers())

  it('returns empty results', async () => {
    await expect(invoke('tags:suggest', 'кур')).resolves.toEqual([])
    await expect(invoke('tags:list')).resolves.toEqual([])
    await expect(invoke('tags:retagAll')).resolves.toEqual({ updated: 0 })
  })
})

describe('tag handlers', () => {
  beforeAll(async () => {
    registerTagHandlers()
    root = await makeTempDir()
    paths.userData = root
    await vaultManager.open(path.join(root, 'vault'))
  })

  afterAll(async () => {
    closeDb()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('suggests canonical labels for a prefix and respects the limit', async () => {
    const found = await invoke<TagSuggestion[]>('tags:suggest', 'кур')
    expect(found.map((t) => t.label)).toContain('Курица')
    await expect(invoke('tags:suggest', 'кур', 1)).resolves.toHaveLength(1)
  })

  it.each([[''], ['   '], [5], ['!!!']])('suggests nothing for %j', async (prefix) => {
    await expect(invoke('tags:suggest', prefix)).resolves.toEqual([])
  })

  it('lists tags, optionally by kind', async () => {
    const ingredients = await allTags('ingredient')
    expect(ingredients.length).toBeGreaterThan(0)
    expect(ingredients.every((t) => t.kind === 'ingredient')).toBe(true)
    expect(ingredients[0].aliases.length).toBeGreaterThan(0)
    expect((await allTags()).length).toBeGreaterThan(ingredients.length)
  })

  it('creates a user tag with a primary and extra aliases', async () => {
    const id = await invoke<number>('tags:create', {
      label: ' Авокадо ',
      kind: 'user',
      aliases: ['авокадо', 'avocado', '!!!']
    })
    const tag = (await allTags()).find((t) => t.id === id)
    expect(tag).toMatchObject({ label: 'Авокадо', source: 'user', disabled: false })
    expect(tag?.aliases.filter((a) => a.isPrimary)).toHaveLength(1)
    expect(tag?.aliases).toHaveLength(2)
  })

  it('creates a tag whose label normalizes to nothing without a primary alias', async () => {
    const id = await invoke<number>('tags:create', { label: '!!!', kind: 'user' })
    expect((await allTags()).find((t) => t.id === id)?.aliases).toEqual([])
  })

  it.each([
    [null, 'Invalid input'],
    [{ label: ' ', kind: 'user' }, 'Label is required'],
    [{ label: 'x', kind: 'bad' }, 'Invalid kind']
  ])('rejects creating %j', async (input, message) => {
    await expect(invoke('tags:create', input)).rejects.toThrow(message)
  })

  it('updates label, kind and disabled state', async () => {
    const id = await invoke<number>('tags:create', { label: 'Кинза', kind: 'user' })
    await invoke('tags:update', id, { label: ' Кориандр ', kind: 'ingredient', disabled: true })
    expect((await allTags()).find((t) => t.id === id)).toMatchObject({
      label: 'Кориандр',
      kind: 'ingredient',
      disabled: true
    })
    await invoke('tags:update', id, { disabled: false })
    expect((await allTags()).find((t) => t.id === id)?.disabled).toBe(false)
    await expect(invoke('tags:update', id, { label: ' ' })).rejects.toThrow('Label cannot be empty')
    await expect(invoke('tags:update', 'x', {})).rejects.toThrow('Invalid tag id')
    await expect(invoke('tags:update', id, null)).rejects.toThrow('Invalid patch')
  })

  it('counts the recipes carrying each tag', async () => {
    const chicken = await findTag('Курица')
    expect(chicken.recipeCount).toBe(0)
    getDb()
      .prepare(
        "INSERT INTO recipes (id,type,ext,sha256,created_at,updated_at) VALUES ('c','ocr','jpg','c',1,1)"
      )
      .run()
    getDb()
      .prepare(
        "INSERT INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES ('c',?,1,'ocr')"
      )
      .run(chicken.id)

    expect((await findTag('Курица')).recipeCount).toBe(1)

    getDb().prepare("DELETE FROM recipes WHERE id='c'").run()
  })

  it('adds aliases and refuses ones owned by another tag', async () => {
    const chicken = await findTag('Курица')
    const liver = await findTag('Печень')
    await invoke('tags:addAlias', chicken.id, 'цыпленок табака')
    await invoke('tags:addAlias', chicken.id, 'цыпленок табака')
    expect((await findTag('Курица')).aliases.length).toBe(chicken.aliases.length + 1)

    await expect(invoke('tags:addAlias', liver.id, 'цыпленок табака')).rejects.toThrow(
      'already assigned'
    )
    await expect(invoke('tags:addAlias', 'x', 'a')).rejects.toThrow('Invalid tag id')
    await expect(invoke('tags:addAlias', chicken.id, ' ')).rejects.toThrow('Invalid alias')
    await expect(invoke('tags:addAlias', chicken.id, '!!!')).rejects.toThrow('empty string')
  })

  it('disables builtin aliases, deletes user ones and protects the primary', async () => {
    const chicken = await findTag('Курица')
    await invoke('tags:addAlias', chicken.id, 'пулярка')
    const { aliases } = await findTag('Курица')
    const user = aliases.find((a) => a.source === 'user' && !a.isPrimary)!
    const primary = aliases.find((a) => a.isPrimary)!
    const builtin = (await allTags())
      .flatMap((t) => t.aliases)
      .find((a) => a.source === 'builtin' && !a.isPrimary)!

    await invoke('tags:removeAlias', user.id)
    await invoke('tags:removeAlias', builtin.id)
    await invoke('tags:removeAlias', 999999)
    await expect(invoke('tags:removeAlias', primary.id)).rejects.toThrow('primary alias')
    await expect(invoke('tags:removeAlias', 'x')).rejects.toThrow('Invalid alias id')

    const after = (await allTags()).flatMap((t) => t.aliases)
    expect(after.find((a) => a.id === user.id)).toBeUndefined()
    expect(after.find((a) => a.id === builtin.id)?.disabled).toBe(true)
  })

  it('disables builtin tags and deletes user tags', async () => {
    const builtin = await findTag('Курага')
    const id = await invoke<number>('tags:create', { label: 'Временный', kind: 'user' })

    await invoke('tags:delete', builtin.id)
    await invoke('tags:delete', id)
    expect(getDb().prepare('SELECT * FROM tag_aliases WHERE tag_id=?').all(id)).toEqual([])
    await invoke('tags:delete', 999999)
    await expect(invoke('tags:delete', 'x')).rejects.toThrow('Invalid tag id')

    expect((await findTag('Курага')).disabled).toBe(true)
    expect((await allTags()).find((t) => t.id === id)).toBeUndefined()
  })
})

describe('tags:retagAll', () => {
  let chicken: number
  let liver: number
  let apricot: number

  beforeAll(async () => {
    root = await makeTempDir()
    paths.userData = root
    await vaultManager.open(path.join(root, 'vault'))
    chicken = (await findTag('Курица')).id
    liver = (await findTag('Печень')).id
    apricot = (await findTag('Курага')).id
  })

  afterAll(async () => {
    closeDb()
    await fs.rm(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    getDb().prepare('DELETE FROM recipes').run()
  })

  const insertPhoto = (id: string, text: string | null): void => {
    getDb()
      .prepare(
        "INSERT INTO recipes (id,type,ext,sha256,text,created_at,updated_at) VALUES (?,'ocr','jpg',?,?,1,1)"
      )
      .run(id, id, text)
  }

  const insertTag = (recipeId: string, tagId: number, source: 'ocr' | 'user'): void => {
    getDb()
      .prepare('INSERT INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES (?,?,1,?)')
      .run(recipeId, tagId, source)
  }

  const tagsOf = (recipeId: string): { id: number; source: string }[] =>
    getDb()
      .prepare('SELECT tag_id AS id, source FROM recipe_tags WHERE recipe_id=? ORDER BY tag_id')
      .all(recipeId) as { id: number; source: string }[]

  const idsOf = (recipeId: string): number[] => tagsOf(recipeId).map((t) => t.id)

  it('updates nothing in an empty vault', async () => {
    await expect(invoke('tags:retagAll')).resolves.toEqual({ updated: 0 })
  })

  it('retags every recipe from its stored text', async () => {
    insertPhoto('a', 'курица')
    insertPhoto('b', 'печень')
    insertPhoto('none', null)

    await expect(invoke('tags:retagAll')).resolves.toEqual({ updated: 3 })

    expect(idsOf('a')).toEqual([chicken])
    expect(idsOf('b')).toEqual([liver])
    expect(idsOf('none')).toEqual([])
  })

  it('tags a web recipe from its title and text', async () => {
    getDb()
      .prepare(
        `INSERT INTO recipes (id,type,source_url,title,text,created_at,updated_at)
         VALUES ('web','web','https://example.com/a','Курица','печень',1,1)`
      )
      .run()

    await invoke('tags:retagAll')

    expect(idsOf('web')).toHaveLength(2)
    expect(idsOf('web')).toEqual(expect.arrayContaining([chicken, liver]))
  })

  it('replaces stale machine tags but keeps user tags', async () => {
    insertPhoto('a', 'курица')
    insertTag('a', liver, 'ocr')
    insertTag('a', apricot, 'user')

    await invoke('tags:retagAll')

    expect(tagsOf('a')).toHaveLength(2)
    expect(tagsOf('a')).toEqual(
      expect.arrayContaining([
        { id: chicken, source: 'ocr' },
        { id: apricot, source: 'user' }
      ])
    )
  })

  it('does not bring back a suppressed tag', async () => {
    insertPhoto('a', 'курица и печень')
    getDb()
      .prepare('INSERT INTO recipe_tag_suppressions (recipe_id,tag_id) VALUES (?,?)')
      .run('a', chicken)

    await invoke('tags:retagAll')

    expect(idsOf('a')).toEqual([liver])
  })

  it('picks up an alias added after the recipe', async () => {
    insertPhoto('a', 'томлёная пулярка')
    await invoke('tags:retagAll')
    expect(idsOf('a')).toEqual([])

    await invoke('tags:addAlias', chicken, 'пулярка')
    await invoke('tags:retagAll')

    expect(idsOf('a')).toEqual([chicken])
  })
})
