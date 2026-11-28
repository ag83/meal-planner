import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IngestProgress, RecipeFull, RecipeSummary } from '../../../shared/types'
import {
  electronModule,
  handlers,
  invoke,
  makeTempDir,
  paths,
  sentToRenderer
} from '../../__tests__/electronMock'
import { closeDb, getDb } from '../../db/connection'
import { runOcr } from '../../ocr/worker'
import { vaultManager } from '../../vault/manager'
import { registerRecipeHandlers } from '../recipes'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)
vi.mock('../../ocr/worker', () => ({ runOcr: vi.fn() }))

let root: string
let vaultPath: string

const tagId = (label: string): number =>
  (getDb().prepare('SELECT id FROM tags WHERE label=?').get(label) as { id: number }).id

const insertRecipe = (id: string, createdAt: number, missing = 0): void => {
  getDb()
    .prepare(
      "INSERT INTO recipes (id,type,ext,sha256,width,height,created_at,updated_at,missing) VALUES (?,'ocr',?,?,?,?,?,?,?)"
    )
    .run(id, 'jpg', id, 10, 10, createdAt, createdAt, missing)
}

const insertWebRecipe = (id: string, createdAt: number): void => {
  getDb()
    .prepare(
      `INSERT INTO recipes (id,type,source_url,title,text,ingredients,steps,created_at,updated_at)
       VALUES (?,'web',?,'Щи','капуста',?,?,?,?)`
    )
    .run(
      id,
      `https://example.com/${id}`,
      JSON.stringify(['капуста', 'вода']),
      JSON.stringify(['Сварить.']),
      createdAt,
      createdAt
    )
}

const tagAsMachine = (recipeId: string, tag: number): void => {
  getDb()
    .prepare("INSERT INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES (?,?,1,'ocr')")
    .run(recipeId, tag)
}

const countRows = (table: 'recipe_tags' | 'recipe_tag_suppressions'): number =>
  (getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

const recipeTags = async (id: string): Promise<RecipeFull['tags']> =>
  (await invoke<RecipeFull>('recipes:get', id)).tags

describe('recipe handlers without a vault', () => {
  beforeAll(() => registerRecipeHandlers())

  it('returns empty results', async () => {
    await expect(invoke('recipes:list')).resolves.toEqual([])
    await expect(invoke('recipes:filterByTags', [1], 'and')).resolves.toEqual([])
    await expect(invoke('recipes:get', 'x')).resolves.toBeNull()
  })

  it.each(['recipes:update', 'recipes:reOcr'])('does not register %s', (channel) => {
    expect(handlers.has(channel)).toBe(false)
  })

  it.each([
    ['recipes:delete', 'x'],
    ['recipes:ingest', []]
  ])('%s rejects', async (channel, arg) => {
    await expect(invoke(channel, arg)).rejects.toThrow('No vault open')
  })
})

describe('recipe handlers', () => {
  beforeAll(async () => {
    registerRecipeHandlers()
    root = await makeTempDir()
    paths.userData = root
    vaultPath = path.join(root, 'vault')
    await vaultManager.open(vaultPath)
  })

  afterAll(async () => {
    closeDb()
    await fs.rm(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    vi.mocked(runOcr).mockReset()
    getDb().prepare('DELETE FROM recipes').run()
    insertRecipe('older', 1000)
    insertRecipe('newer', 2000)
    insertRecipe('gone', 3000, 1)
  })

  it('lists present recipes newest first with tag counts', async () => {
    await invoke('recipes:setTag', 'older', tagId('Курица'), true)
    const list = await invoke<RecipeSummary[]>('recipes:list')
    expect(list.map((r) => [r.id, r.tagCount])).toEqual([
      ['newer', 0],
      ['older', 1]
    ])
  })

  it('summarises both recipe types, with no ext for a recipe without an image', async () => {
    insertWebRecipe('web', 4000)
    await invoke('recipes:setTag', 'older', tagId('Курица'), true)
    await invoke('recipes:setTag', 'web', tagId('Курица'), true)

    const photo = {
      id: 'older',
      type: 'ocr',
      ext: 'jpg',
      title: null,
      width: 10,
      height: 10,
      createdAt: 1000,
      tagCount: 1
    }
    const web = {
      id: 'web',
      type: 'web',
      ext: null,
      title: 'Щи',
      width: null,
      height: null,
      createdAt: 4000,
      tagCount: 1
    }
    const list = await invoke<RecipeSummary[]>('recipes:list')
    expect(list[0]).toEqual(web)
    expect(list.at(-1)).toEqual(photo)
    for (const mode of ['and', 'or']) {
      await expect(invoke('recipes:filterByTags', [tagId('Курица')], mode)).resolves.toEqual([
        web,
        photo
      ])
    }
  })

  it('filters by tags in AND and OR modes', async () => {
    const chicken = tagId('Курица')
    const liver = tagId('Печень')
    await invoke('recipes:setTag', 'older', chicken, true)
    await invoke('recipes:setTag', 'older', liver, true)
    await invoke('recipes:setTag', 'newer', chicken, true)

    const ids = async (mode: string): Promise<string[]> =>
      (await invoke<RecipeSummary[]>('recipes:filterByTags', [chicken, liver], mode)).map(
        (r) => r.id
      )
    await expect(ids('and')).resolves.toEqual(['older'])
    await expect(ids('or')).resolves.toEqual(['newer', 'older'])
    await expect(invoke('recipes:filterByTags', [], 'or')).resolves.toEqual([])
    await expect(invoke('recipes:filterByTags', [], 'and')).resolves.toEqual([])
  })

  it.each(['and', 'or'])(
    'counts every tag of a match and hides missing recipes in %s mode',
    async (mode) => {
      const chicken = tagId('Курица')
      await invoke('recipes:setTag', 'older', chicken, true)
      await invoke('recipes:setTag', 'older', tagId('Печень'), true)
      await invoke('recipes:setTag', 'gone', chicken, true)

      const found = await invoke<RecipeSummary[]>('recipes:filterByTags', [chicken], mode)

      expect(found.map((r) => [r.id, r.tagCount])).toEqual([['older', 2]])
    }
  )

  it('validates arguments', async () => {
    await expect(invoke('recipes:filterByTags', ['a'], 'and')).rejects.toThrow('Invalid tagIds')
    await expect(invoke('recipes:filterByTags', [1], 'xor')).rejects.toThrow('Invalid mode')
    await expect(invoke('recipes:get', 1)).rejects.toThrow('Invalid id')
    await expect(invoke('recipes:setTag', 1, 1, true)).rejects.toThrow('Invalid id')
    await expect(invoke('recipes:setTag', 'a', 'b', true)).rejects.toThrow('Invalid tagId')
    await expect(invoke('recipes:setTag', 'a', 1, 'yes')).rejects.toThrow('Invalid on')
    await expect(invoke('recipes:delete', 1)).rejects.toThrow('Invalid id')
    await expect(invoke('recipes:ingest', [1])).rejects.toThrow('Invalid paths')
  })

  it('returns null for an unknown recipe', async () => {
    await expect(invoke('recipes:get', 'nope')).resolves.toBeNull()
  })

  it('returns a web recipe with its source, text and parsed lists', async () => {
    insertWebRecipe('web', 4000)

    await expect(invoke('recipes:get', 'web')).resolves.toEqual({
      id: 'web',
      type: 'web',
      ext: null,
      title: 'Щи',
      sourceUrl: 'https://example.com/web',
      text: 'капуста',
      ingredients: ['капуста', 'вода'],
      steps: ['Сварить.'],
      width: null,
      height: null,
      createdAt: 4000,
      updatedAt: 4000,
      tags: []
    })
  })

  it('returns a photo recipe with no source and no lists', async () => {
    await expect(invoke('recipes:get', 'older')).resolves.toMatchObject({
      type: 'ocr',
      ext: 'jpg',
      sourceUrl: null,
      text: null,
      ingredients: null,
      steps: null,
      tags: []
    })
  })

  it('returns tags with their labels and sources, user tags first', async () => {
    const chicken = tagId('Курица')
    const liver = tagId('Печень')
    tagAsMachine('older', chicken)
    await invoke('recipes:setTag', 'older', liver, true)

    await expect(recipeTags('older')).resolves.toEqual([
      { tagId: liver, label: 'Печень', kind: 'ingredient', source: 'user', confidence: 1 },
      { tagId: chicken, label: 'Курица', kind: 'ingredient', source: 'ocr', confidence: 1 }
    ])
  })

  it('adds a tag only once', async () => {
    await invoke('recipes:setTag', 'older', tagId('Курица'), true)
    await invoke('recipes:setTag', 'older', tagId('Курица'), true)

    await expect(recipeTags('older')).resolves.toHaveLength(1)
  })

  it('suppresses a removed OCR tag but not a removed user tag', async () => {
    const chicken = tagId('Курица')
    const liver = tagId('Печень')
    tagAsMachine('older', chicken)
    await invoke('recipes:setTag', 'older', liver, true)

    await invoke('recipes:setTag', 'older', chicken, false)
    await invoke('recipes:setTag', 'older', liver, false)

    expect(getDb().prepare('SELECT tag_id FROM recipe_tag_suppressions').all()).toEqual([
      { tag_id: chicken }
    ])
    await expect(recipeTags('older')).resolves.toEqual([])

    await invoke('recipes:setTag', 'older', chicken, true)
    expect(getDb().prepare('SELECT * FROM recipe_tag_suppressions').all()).toEqual([])
  })

  it('deletes the row and its files, tolerating missing files', async () => {
    const picture = path.join(vaultPath, 'pictures', 'older.jpg')
    await fs.writeFile(picture, 'x')

    await invoke('recipes:delete', 'older')
    await invoke('recipes:delete', 'older')

    await expect(fs.access(picture)).rejects.toThrow()
    await expect(invoke('recipes:get', 'older')).resolves.toBeNull()
  })

  it('deletes the tags and suppressions along with the recipe', async () => {
    await invoke('recipes:setTag', 'older', tagId('Курица'), true)
    getDb()
      .prepare('INSERT INTO recipe_tag_suppressions (recipe_id,tag_id) VALUES (?,?)')
      .run('older', tagId('Печень'))

    await invoke('recipes:delete', 'older')

    expect(countRows('recipe_tags')).toBe(0)
    expect(countRows('recipe_tag_suppressions')).toBe(0)
  })

  it('unlinks no picture for a recipe without an image', async () => {
    insertWebRecipe('web', 4000)
    // A file that a path built from a NULL ext would hit.
    const decoy = path.join(vaultPath, 'pictures', 'web.null')
    await fs.writeFile(decoy, 'x')

    await invoke('recipes:delete', 'web')

    await expect(fs.access(decoy)).resolves.toBeUndefined()
    await expect(invoke('recipes:get', 'web')).resolves.toBeNull()
    await fs.rm(decoy)
  })

  it('returns picked files, or nothing when cancelled', async () => {
    electronModule.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['a.jpg']
    })
    await expect(invoke('recipes:pickFiles')).resolves.toEqual(['a.jpg'])
    electronModule.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await expect(invoke('recipes:pickFiles')).resolves.toEqual([])
  })

  it('ingests files and reports progress to the window', async () => {
    const source = path.join(root, 'photo.png')
    await sharp({ create: { width: 20, height: 10, channels: 3, background: '#fff' } })
      .png()
      .toFile(source)
    vi.mocked(runOcr).mockResolvedValue({ text: 'курица', confidence: 90 })

    await invoke('recipes:ingest', [source])

    const statuses = sentToRenderer.mock.calls.map(([, p]) => (p as IngestProgress).status)
    expect(statuses.at(-1)).toBe('done')
    await expect(invoke<RecipeSummary[]>('recipes:list')).resolves.toHaveLength(3)
  })
})
