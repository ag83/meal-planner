import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IngestProgress } from '../../../shared/types'
import { makeTempDir, paths } from '../../__tests__/electronMock'
import { cleanRecipe, findSynonyms } from '../../ai/clean'
import { closeDb, getDb } from '../../db/connection'
import { runOcr } from '../../ocr/client'
import { vaultManager } from '../../vault/manager'
import { ingestFile } from '../pipeline'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)
vi.mock('../../ocr/client', () => ({ runOcr: vi.fn() }))
vi.mock('../../ai/clean', () => ({ cleanRecipe: vi.fn(), findSynonyms: vi.fn() }))

// libvips caches open files, which stops Windows from deleting the temp vault.
sharp.cache(false)

let root: string
let vaultPath: string
let source: string

const ingest = async (srcPath: string, target = vaultPath): Promise<IngestProgress[]> => {
  const events: IngestProgress[] = []
  await ingestFile(getDb(), target, srcPath, (p) => events.push(p))
  return events
}

const recipeRows = (): Record<string, unknown>[] =>
  getDb().prepare('SELECT * FROM recipes').all() as Record<string, unknown>[]

const vaultFiles = async (): Promise<string[]> => [
  ...(await fs.readdir(path.join(vaultPath, 'pictures'))),
  ...(await fs.readdir(path.join(vaultPath, 'thumbs')))
]

// WebP is what libvips keeps open after reading it by path.
const webpPhoto = async (): Promise<string> => {
  const file = path.join(root, 'photo.webp')
  await sharp(source).webp().toFile(file)
  return file
}

// Reads the stored copy the way the AI service does, with sharp's cache on as in the app: Windows
// refuses to delete a file anything still holds. `meanwhile` runs before OCR returns.
const readCopyDuringOcr = (meanwhile: () => Promise<void> = async () => undefined): void => {
  sharp.cache(true)
  vi.mocked(runOcr).mockImplementationOnce(async (picture) => {
    await fs.readFile(picture)
    await meanwhile()
    return { text: 'курица', blocks: [] }
  })
}

const CLEANED = {
  title: 'Курица с рисом',
  text: '## Ингредиенты\n- курица',
  products: [{ name: 'Курица', tag: 'Курица' }]
}

const tagMatches = (): { label: string; confidence: number }[] =>
  getDb()
    .prepare(
      `SELECT t.label, rt.confidence FROM recipe_tags rt
       JOIN tags t ON t.id = rt.tag_id ORDER BY t.label`
    )
    .all() as { label: string; confidence: number }[]

beforeEach(async () => {
  root = await makeTempDir()
  paths.userData = root
  vaultPath = path.join(root, 'vault')
  await vaultManager.open(vaultPath)
  source = path.join(root, 'photo.JPG')
  await sharp({ create: { width: 800, height: 600, channels: 3, background: '#eee' } })
    .jpeg()
    .toFile(source)
  vi.mocked(runOcr).mockReset().mockResolvedValue({ text: 'курица', blocks: [] })
  vi.mocked(cleanRecipe).mockReset().mockResolvedValue(CLEANED)
  vi.mocked(findSynonyms).mockReset().mockResolvedValue({})
})

afterEach(async () => {
  sharp.cache(false)
  closeDb()
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('ingestFile', () => {
  it('copies, thumbnails, cleans, tags and stores the recipe', async () => {
    const events = await ingest(source)

    expect(events.map((e) => e.status)).toEqual([
      'hashing',
      'copying',
      'thumbnail',
      'ocr',
      'cleaning',
      'tagging',
      'done'
    ])
    const [row] = recipeRows()
    expect(row).toMatchObject({
      type: 'ocr',
      source_url: null,
      ext: 'jpg',
      width: 800,
      height: 600,
      ingredients: null,
      steps: null
    })
    const thumb = await sharp(path.join(vaultPath, 'thumbs', `${row.id}.webp`)).metadata()
    expect(thumb.width).toBe(512)
    await expect(
      fs.access(path.join(vaultPath, 'pictures', `${row.id}.jpg`))
    ).resolves.toBeUndefined()
  })

  it('saves the cleaned title, text and product tags, not the raw OCR', async () => {
    vi.mocked(runOcr).mockResolvedValue({ text: 'RAW OCR TEXT', blocks: [] })
    vi.mocked(cleanRecipe).mockResolvedValue({
      title: 'Свинина со сливами',
      text: '## Ингредиенты\n- 300 г свинины',
      products: [{ name: 'Свинина', tag: 'Свинина' }]
    })

    await ingest(source)

    expect(recipeRows()[0]).toMatchObject({
      title: 'Свинина со сливами',
      text: '## Ингредиенты\n- 300 г свинины'
    })
    expect(getDb().prepare('SELECT text FROM recipes').all()).not.toContainEqual({
      text: 'RAW OCR TEXT'
    })
    expect(tagMatches()).toEqual([{ label: 'Свинина', confidence: 1 }])
    expect(getDb().prepare('SELECT source FROM recipe_tags').all()).toEqual([{ source: 'ocr' }])
    expect(
      getDb()
        .prepare(
          "SELECT 1 FROM recipe_tags rt JOIN tags t ON t.id=rt.tag_id WHERE t.kind <> 'ingredient'"
        )
        .all()
    ).toEqual([])
  })

  it('sends the OCR text, its blocks and the ingredient tag labels to the cleaner', async () => {
    const blocks = [
      { label: 'text', text: 'курица', bbox: [0, 0, 1, 1] as [number, number, number, number] }
    ]
    vi.mocked(runOcr).mockResolvedValue({ text: 'курица', blocks })

    await ingest(source)

    const input = vi.mocked(cleanRecipe).mock.calls[0][0]
    expect(input.text).toBe('курица')
    expect(input.blocks).toEqual(blocks)
    expect(input.ingredientTags).toContain('Курица')
  })

  it('falls back to the file name when the cleaned title is empty', async () => {
    const named = path.join(root, 'суп.jpg')
    await fs.copyFile(source, named)
    vi.mocked(cleanRecipe).mockResolvedValue({ ...CLEANED, title: '' })

    await ingest(named)

    expect(recipeRows()[0]).toMatchObject({ title: 'суп' })
  })

  it.each(['5 минут — шоколадный кекс', '100% ржаной хлеб'])(
    'keeps a cleaned title that starts with a number: %s',
    async (title) => {
      vi.mocked(cleanRecipe).mockResolvedValue({ ...CLEANED, title })

      await ingest(source)

      expect(recipeRows()[0]).toMatchObject({ title })
    }
  )

  it('creates a tag for a new product', async () => {
    vi.mocked(cleanRecipe).mockResolvedValue({
      ...CLEANED,
      products: [{ name: 'Артишок', tag: null }]
    })

    await ingest(source)

    expect(tagMatches()).toEqual([{ label: 'Артишок', confidence: 1 }])
    expect(getDb().prepare("SELECT kind, source FROM tags WHERE label='Артишок'").get()).toEqual({
      kind: 'ingredient',
      source: 'user'
    })
  })

  it('asks for synonyms for products it cannot match itself', async () => {
    vi.mocked(cleanRecipe).mockResolvedValue({
      ...CLEANED,
      products: [{ name: 'Мясо птицы', tag: null }]
    })
    vi.mocked(findSynonyms).mockResolvedValue({ 'Мясо птицы': 'Курица' })

    await ingest(source)

    expect(findSynonyms).toHaveBeenCalledTimes(1)
    expect(tagMatches()).toEqual([{ label: 'Курица', confidence: 1 }])
  })

  it('saves an empty OCR read without calling the cleaner', async () => {
    const named = path.join(root, 'пусто.jpg')
    await fs.copyFile(source, named)
    vi.mocked(runOcr).mockResolvedValue({ text: '  \n', blocks: [] })

    const events = await ingest(named)

    expect(events.map((e) => e.status)).toEqual([
      'hashing',
      'copying',
      'thumbnail',
      'ocr',
      'tagging',
      'done'
    ])
    expect(cleanRecipe).not.toHaveBeenCalled()
    expect(recipeRows()[0]).toMatchObject({ title: 'пусто', text: '' })
    expect(tagMatches()).toEqual([])
  })

  it('reports a duplicate without storing it twice', async () => {
    await ingest(source)
    const events = await ingest(source)
    expect(events.at(-1)).toMatchObject({ status: 'duplicate', recipeId: recipeRows()[0].id })
    expect(recipeRows()).toHaveLength(1)
  })

  it('reports a duplicate when another ingest stores the same photo first', async () => {
    const photo = await webpPhoto()
    let winner: IngestProgress[] = []
    readCopyDuringOcr(async () => {
      winner = await ingest(photo)
    })

    const events = await ingest(photo)

    expect(recipeRows()).toHaveLength(1)
    const [{ id }] = recipeRows()
    expect(winner.at(-1)).toEqual({ source: photo, status: 'done', recipeId: id })
    expect(events.at(-1)).toEqual({ source: photo, status: 'duplicate', recipeId: id })
    // The winner's picture and thumbnail, both WebP.
    await expect(vaultFiles()).resolves.toEqual([`${id}.webp`, `${id}.webp`])
  })

  it('removes its files and reports an error when the recipe cannot be stored', async () => {
    const photo = await webpPhoto()
    readCopyDuringOcr()
    getDb().exec(
      "CREATE TRIGGER refuse BEFORE INSERT ON recipes BEGIN SELECT RAISE(ABORT, 'refused'); END"
    )

    const events = await ingest(photo)

    expect(events.at(-1)).toEqual({ source: photo, status: 'error', error: 'refused' })
    expect(recipeRows()).toEqual([])
    await expect(vaultFiles()).resolves.toEqual([])
  })

  it('rejects unsupported types', async () => {
    const events = await ingest(path.join(root, 'notes.txt'))
    expect(events).toEqual([expect.objectContaining({ status: 'error' })])
  })

  it('reports an unreadable source', async () => {
    const events = await ingest(path.join(root, 'absent.png'))
    expect(events.at(-1)?.status).toBe('error')
  })

  it('reports a failed copy', async () => {
    const events = await ingest(source, path.join(root, 'no-such-vault'))
    expect(events.at(-1)?.status).toBe('error')
    expect(recipeRows()).toHaveLength(0)
  })

  it('removes the copy when the thumbnail fails', async () => {
    const broken = path.join(root, 'broken.png')
    await fs.writeFile(broken, 'not an image')

    const events = await ingest(broken)

    expect(events.at(-1)?.error).toContain('Thumbnail failed')
    await expect(fs.readdir(path.join(vaultPath, 'pictures'))).resolves.toEqual([])
  })

  it('fails the photo and removes its files when OCR fails', async () => {
    vi.mocked(runOcr).mockRejectedValue(new Error('AI service unavailable'))

    const events = await ingest(source)

    expect(events.at(-1)).toEqual({
      source,
      status: 'error',
      error: 'AI service unavailable'
    })
    expect(recipeRows()).toEqual([])
    await expect(vaultFiles()).resolves.toEqual([])
  })

  it('fails the photo and removes its files when cleaning fails', async () => {
    vi.mocked(cleanRecipe).mockRejectedValue(
      new Error('Cleaning failed: Gemini is not configured: set GEMINI_API_KEY in .env')
    )

    const events = await ingest(source)

    expect(events.at(-1)).toEqual({
      source,
      status: 'error',
      error: 'Cleaning failed: Gemini is not configured: set GEMINI_API_KEY in .env'
    })
    expect(recipeRows()).toEqual([])
    await expect(vaultFiles()).resolves.toEqual([])
  })

  it('fails the photo when cleaning returns no text', async () => {
    vi.mocked(cleanRecipe).mockResolvedValue({ ...CLEANED, text: '  ' })

    const events = await ingest(source)

    expect(events.at(-1)).toEqual({
      source,
      status: 'error',
      error: 'Cleaning returned no recipe text'
    })
    expect(recipeRows()).toEqual([])
    await expect(vaultFiles()).resolves.toEqual([])
  })

  it('fails the photo and removes its files when the synonym check fails', async () => {
    vi.mocked(cleanRecipe).mockResolvedValue({
      ...CLEANED,
      products: [{ name: 'Мясо птицы', tag: null }]
    })
    vi.mocked(findSynonyms).mockRejectedValue(
      new Error('Cleaning failed: Gemini daily limit reached')
    )

    const events = await ingest(source)

    expect(events.at(-1)).toMatchObject({
      status: 'error',
      error: 'Cleaning failed: Gemini daily limit reached'
    })
    expect(recipeRows()).toEqual([])
    await expect(vaultFiles()).resolves.toEqual([])
  })
})
