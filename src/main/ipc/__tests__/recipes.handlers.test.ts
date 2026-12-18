import type { Dirent } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IngestProgress, RecipeFull, RecipeSummary } from '../../../shared/types'
import {
  electronModule,
  fakeWindow,
  handlers,
  invoke,
  makeTempDir,
  paths,
  sentToRenderer
} from '../../__tests__/electronMock'
import { FakeIncoming, FakeRequest } from '../../__tests__/fakeNet'
import { cleanRecipe } from '../../ai/clean'
import { closeDb, getDb } from '../../db/connection'
import { runOcr } from '../../ocr/client'
import { vaultManager } from '../../vault/manager'
import { registerRecipeHandlers } from '../recipes'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)
vi.mock('../../ocr/client', () => ({ runOcr: vi.fn() }))
vi.mock('../../ai/clean', () => ({ cleanRecipe: vi.fn(), findSynonyms: vi.fn() }))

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
    ['recipes:ingest', []],
    ['recipes:addFromUrl', 'https://example.com/shchi'],
    ['recipes:openSource', 'x']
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
    vi.mocked(cleanRecipe)
      .mockReset()
      .mockImplementation(async ({ text }) => ({ title: text, text, products: [] }))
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
    await expect(invoke('recipes:addFromUrl', 1)).rejects.toThrow('Invalid url')
    await expect(invoke('recipes:openSource', 1)).rejects.toThrow('Invalid id')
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

  it('deletes the row before its files, so a failed delete never leaves a recipe without them', async () => {
    const rowAtUnlink: unknown[] = []
    const unlink = vi.spyOn(fs, 'unlink').mockImplementation(async () => {
      rowAtUnlink.push(getDb().prepare("SELECT id FROM recipes WHERE id = 'older'").get())
    })

    await invoke('recipes:delete', 'older')
    unlink.mockRestore()

    expect(rowAtUnlink).toEqual([undefined, undefined])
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

  it('returns every image under a picked folder, sorted', async () => {
    const folder = path.join(root, 'photos')
    const nested = path.join(folder, 'soups', 'old')
    await fs.mkdir(nested, { recursive: true })
    const images = [
      path.join(folder, 'z.PNG'),
      path.join(folder, 'a.jpg'),
      path.join(folder, 'soups', 'b.jpeg'),
      path.join(nested, 'c.webp')
    ]
    const others = [
      path.join(folder, 'notes.txt'),
      path.join(folder, 'jpg'),
      path.join(nested, 'c.webp.bak')
    ]
    await Promise.all([...images, ...others].map((file) => fs.writeFile(file, 'x')))
    electronModule.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: [folder]
    })

    await expect(invoke('recipes:pickFolder')).resolves.toEqual([...images].sort())
    expect(electronModule.dialog.showOpenDialog).toHaveBeenLastCalledWith(
      fakeWindow,
      expect.objectContaining({ properties: ['openDirectory'] })
    )
  })

  it('returns null when the folder pick is cancelled', async () => {
    electronModule.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await expect(invoke('recipes:pickFolder')).resolves.toBeNull()
  })

  const pickFolder = (folder: string): Promise<string[] | null> => {
    electronModule.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: [folder]
    })
    return invoke<string[] | null>('recipes:pickFolder')
  }

  it('skips everything inside the open vault, also when its parent is picked', async () => {
    await fs.writeFile(path.join(vaultPath, 'pictures', 'older.jpg'), 'x')
    await fs.writeFile(path.join(vaultPath, 'thumbs', 'older.webp'), 'x')
    const outside = path.join(root, 'beside-the-vault.jpg')
    await fs.writeFile(outside, 'x')

    await expect(pickFolder(vaultPath)).resolves.toEqual([])
    await expect(pickFolder(path.join(vaultPath, 'pictures'))).resolves.toEqual([])
    const fromParent = (await pickFolder(root)) ?? []
    expect(fromParent).toContain(outside)
    expect(fromParent.filter((file) => file.startsWith(vaultPath))).toEqual([])
    await fs.rm(outside)
  })

  it('skips a subfolder it cannot read and keeps the rest', async () => {
    const folder = path.join(root, 'locked-photos')
    const locked = path.join(folder, 'private')
    await fs.mkdir(locked, { recursive: true })
    await fs.writeFile(path.join(folder, 'a.jpg'), 'x')
    await fs.writeFile(path.join(locked, 'b.jpg'), 'x')
    const realReaddir = fs.readdir
    const readdir = vi.spyOn(fs, 'readdir').mockImplementation((async (
      dir: string,
      options: never
    ) => {
      if (path.resolve(dir) === locked) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      }
      return realReaddir(dir, options)
    }) as typeof fs.readdir)

    const picked = await pickFolder(folder)
    readdir.mockRestore()

    expect(picked).toEqual([path.join(folder, 'a.jpg')])
    await fs.rm(folder, { recursive: true })
  })

  it('does not follow a folder link back into the picked folder', async () => {
    const folder = path.join(root, 'looped')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'a.jpg'), 'x')
    await fs.symlink(folder, path.join(folder, 'loop'), 'junction')

    await expect(pickFolder(folder)).resolves.toEqual([path.join(folder, 'a.jpg')])
    await fs.rm(folder, { recursive: true })
  })

  // Cloud and deduplicated files can be listed as links, yet stat reports an ordinary file.
  it('includes an image that the folder listing reports as a link', async () => {
    const folder = path.join(root, 'cloud-photos')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'cloud.jpg'), 'x')
    await fs.writeFile(path.join(folder, 'cloud.txt'), 'x')
    const realReaddir = fs.readdir
    const readdir = vi.spyOn(fs, 'readdir').mockImplementation((async (
      dir: string,
      options: never
    ) => {
      const entries = (await realReaddir(dir, options)) as unknown as Dirent[]
      for (const entry of entries) {
        Object.assign(entry, { isFile: () => false, isSymbolicLink: () => true })
      }
      return entries
    }) as unknown as typeof fs.readdir)

    const picked = await pickFolder(folder)
    readdir.mockRestore()

    expect(picked).toEqual([path.join(folder, 'cloud.jpg')])
    await fs.rm(folder, { recursive: true })
  })

  it('skips a link named like an image that leads to a folder or to nothing', async () => {
    const folder = path.join(root, 'odd-links')
    const elsewhere = path.join(root, 'elsewhere')
    await fs.mkdir(folder)
    await fs.mkdir(elsewhere)
    await fs.writeFile(path.join(elsewhere, 'inner.jpg'), 'x')
    await fs.writeFile(path.join(folder, 'a.jpg'), 'x')
    await fs.symlink(elsewhere, path.join(folder, 'album.jpg'), 'junction')
    await fs.symlink(path.join(root, 'nowhere'), path.join(folder, 'gone.jpg'), 'junction')

    await expect(pickFolder(folder)).resolves.toEqual([path.join(folder, 'a.jpg')])
    await fs.rm(folder, { recursive: true })
    await fs.rm(elsewhere, { recursive: true })
  })

  it('saves a recipe from a url over net.request and reports progress to the window', async () => {
    const url = 'https://example.com/shchi'
    const recipe = { '@type': 'Recipe', name: 'Щи', recipeIngredient: ['капуста'] }
    electronModule.net.request.mockImplementationOnce(() => {
      const request = new FakeRequest()
      request.end.mockImplementation(() => {
        const incoming = new FakeIncoming(200, { 'content-type': 'text/html; charset=utf-8' })
        request.emit('redirect', 301, 'GET', `${url}/final`, {})
        request.emit('response', incoming)
        incoming.emit(
          'data',
          Buffer.from(`<script type="application/ld+json">${JSON.stringify(recipe)}</script>`)
        )
        incoming.emit('end')
      })
      return request
    })
    sentToRenderer.mockClear()

    await invoke('recipes:addFromUrl', url)

    expect(sentToRenderer.mock.calls.map(([channel, p]) => [channel, p.status, p.source])).toEqual(
      ['fetching', 'extracting', 'tagging', 'done'].map((status) => [
        'ingest:progress',
        status,
        url
      ])
    )
    const saved = (sentToRenderer.mock.lastCall![1] as IngestProgress).recipeId
    await expect(invoke('recipes:get', saved)).resolves.toMatchObject({
      type: 'web',
      title: 'Щи',
      sourceUrl: `${url}/final`
    })
  })

  it('opens the source link of a web recipe', async () => {
    insertWebRecipe('web', 4000)
    electronModule.shell.openExternal.mockClear()

    await invoke('recipes:openSource', 'web')

    expect(electronModule.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electronModule.shell.openExternal).toHaveBeenCalledWith('https://example.com/web')
  })

  it.each([
    ['a photo recipe', 'older'],
    ['an unknown recipe', 'nope'],
    ['a stored link that is not http', 'file'],
    ['a stored link that is not an address', 'junk']
  ])('opens no source link for %s', async (_case, id) => {
    const insert = getDb().prepare(
      "INSERT INTO recipes (id,type,source_url,created_at,updated_at) VALUES (?,'web',?,1,1)"
    )
    insert.run('file', 'file:///C:/Windows/System32/calc.exe')
    insert.run('junk', 'junk')
    // A photo recipe stays closed even if its row somehow carries a link.
    getDb().prepare("UPDATE recipes SET source_url='https://example.com/p' WHERE id='older'").run()
    electronModule.shell.openExternal.mockClear()

    await expect(invoke('recipes:openSource', id)).rejects.toThrow('Recipe has no source link')
    expect(electronModule.shell.openExternal).not.toHaveBeenCalled()
  })

  it('carries on with the batch when one photo cannot be stored', async () => {
    const photos = await Promise.all(
      ['#111', '#eee'].map(async (background, i) => {
        const file = path.join(root, `batch-${i}.png`)
        await sharp({ create: { width: 20, height: 10, channels: 3, background } })
          .png()
          .toFile(file)
        return file
      })
    )
    vi.mocked(runOcr)
      .mockResolvedValueOnce({ text: 'отказ', blocks: [] })
      .mockResolvedValue({ text: 'курица', blocks: [] })
    getDb().exec(
      `CREATE TRIGGER refuse BEFORE INSERT ON recipes WHEN NEW.text = 'отказ'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`
    )
    sentToRenderer.mockClear()

    try {
      await expect(invoke('recipes:ingest', photos)).resolves.toBeUndefined()
    } finally {
      getDb().exec('DROP TRIGGER refuse')
    }

    const finished = sentToRenderer.mock.calls
      .map(([, p]) => p as IngestProgress)
      .filter((p) => p.status === 'done' || p.status === 'error')
    expect(finished.map((p) => [p.source, p.status])).toEqual([
      [photos[0], 'error'],
      [photos[1], 'done']
    ])
  })

  it('ingests files and reports progress to the window', async () => {
    const source = path.join(root, 'photo.png')
    await sharp({ create: { width: 20, height: 10, channels: 3, background: '#fff' } })
      .png()
      .toFile(source)
    vi.mocked(runOcr).mockResolvedValue({ text: 'курица', blocks: [] })

    await invoke('recipes:ingest', [source])

    const statuses = sentToRenderer.mock.calls.map(([, p]) => (p as IngestProgress).status)
    expect(statuses.at(-1)).toBe('done')
    await expect(invoke<RecipeSummary[]>('recipes:list')).resolves.toHaveLength(3)
  })
})
