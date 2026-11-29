import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IngestProgress } from '../../../shared/types'
import { makeTempDir, paths } from '../../__tests__/electronMock'
import { closeDb, getDb } from '../../db/connection'
import { prepareImage } from '../../ocr/paddle/image'
import { runOcr } from '../../ocr/worker'
import { vaultManager } from '../../vault/manager'
import { ingestFile } from '../pipeline'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)
vi.mock('../../ocr/worker', () => ({ runOcr: vi.fn() }))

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

// Opens the stored copy the way the OCR worker does, with sharp's cache on as in the app: Windows
// then refuses to delete a file libvips still holds. `meanwhile` runs before OCR returns.
const readCopyDuringOcr = (meanwhile: () => Promise<void> = async () => undefined): void => {
  sharp.cache(true)
  vi.mocked(runOcr).mockImplementationOnce(async (picture) => {
    await prepareImage(picture)
    await meanwhile()
    return { text: 'курица', confidence: 77 }
  })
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
  vi.mocked(runOcr).mockReset().mockResolvedValue({ text: 'курица', confidence: 77 })
})

afterEach(async () => {
  sharp.cache(false)
  closeDb()
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('ingestFile', () => {
  it('copies, thumbnails, tags and stores the recipe', async () => {
    const events = await ingest(source)

    expect(events.map((e) => e.status)).toEqual([
      'hashing',
      'copying',
      'thumbnail',
      'ocr',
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
      title: 'курица',
      text: 'курица',
      ingredients: null,
      steps: null
    })
    const thumb = await sharp(path.join(vaultPath, 'thumbs', `${row.id}.webp`)).metadata()
    expect(thumb.width).toBe(512)
    await expect(
      fs.access(path.join(vaultPath, 'pictures', `${row.id}.jpg`))
    ).resolves.toBeUndefined()
    expect(getDb().prepare('SELECT source FROM recipe_tags').all()).toContainEqual({
      source: 'ocr'
    })
  })

  it('weighs tags over the title and the text together', async () => {
    vi.mocked(runOcr).mockResolvedValue({ text: 'Курица\nс печенью', confidence: 77 })

    await ingest(source)

    expect(recipeRows()[0]).toMatchObject({ title: 'Курица', text: 'Курица\nс печенью' })
    expect(tagMatches()).toEqual([
      { label: 'Курица', confidence: 1 },
      { label: 'Печень', confidence: 0.5 }
    ])
  })

  it('tags the file name that stands in for a missing title', async () => {
    const named = path.join(root, 'курица.jpg')
    await fs.copyFile(source, named)
    vi.mocked(runOcr).mockResolvedValue({ text: '', confidence: 0 })

    await ingest(named)

    expect(recipeRows()[0]).toMatchObject({ title: 'курица', text: '' })
    expect(tagMatches()).toEqual([{ label: 'Курица', confidence: 1 }])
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

  it('still saves the recipe when OCR fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(runOcr).mockRejectedValue(new Error('ocr down'))

    const events = await ingest(source)

    expect(events.at(-1)?.status).toBe('done')
    expect(recipeRows()[0]).toMatchObject({ title: 'photo', text: '' })
  })
})
