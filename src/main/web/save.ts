import type Database from 'better-sqlite3'
import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'

import type { IngestProgress, IngestStatus } from '../../shared/types'
import { isUniqueViolation } from '../db/errors'
import type { ProgressCallback } from '../ingest/pipeline'
import { removeFiles } from '../services/files'
import { generateId } from '../services/id'
import { type ImageMeta, makeThumbnail } from '../services/thumbnailer'
import { applyMachineTags, machineTagText } from '../tags/apply'
import { extractTags } from '../tags/matcher'
import { extractRecipe } from './extract'
import { downloadImage, type Fetcher, fetchPage } from './fetch'
import { normalizeUrl, parseHttpUrl, withScheme } from './url'

// Formats stored as downloaded, by sharp name; anything else is re-encoded as JPEG.
const KEPT_FORMATS = new Map([
  ['jpeg', 'jpg'],
  ['png', 'png'],
  ['webp', 'webp']
])

// A downloaded image comes from an untrusted page: a few kilobytes can declare a picture that
// takes gigabytes to decode. Photos the user picks from disk keep sharp's own limit.
const DOWNLOADED_IMAGE = { limitInputPixels: 50_000_000 }

type StoredImage = ImageMeta & { ext: string | null }

const NO_IMAGE: StoredImage = { ext: null, width: 0, height: 0, bytes: 0 }

const withoutWww = (host: string): string => host.replace(/^www\./, '')

// The canonical link comes from the page: one pointing at another site or at the front page would
// file the recipe under an address that is not its own.
const acceptedCanonical = (canonicalUrl: string | null, finalUrl: string): string | null => {
  if (!canonicalUrl) return null
  try {
    const canonical = parseHttpUrl(canonicalUrl)
    if (withoutWww(canonical.host) !== withoutWww(new URL(finalUrl).host)) return null
    const normalized = normalizeUrl(canonical.href)
    return new URL(normalized).pathname === '/' ? null : normalized
  } catch {
    return null
  }
}

// Chromium's network codes (net::ERR_NAME_NOT_RESOLVED and the like) mean nothing to a reader.
const readableError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error)
  return message.startsWith('net::ERR_')
    ? 'Could not reach the site. Check the address and your connection.'
    : message
}

const findBySourceUrl = (db: Database.Database, ...urls: string[]): string | undefined => {
  const select = db.prepare<[string], { id: string }>('SELECT id FROM recipes WHERE source_url = ?')
  for (const url of urls) {
    const row = select.get(url)
    if (row) return row.id
  }
  return undefined
}

// Each path is added to `written` before its file is, so the caller can remove a partial result.
const storeImage = async (
  vaultPath: string,
  id: string,
  downloaded: Buffer,
  written: string[]
): Promise<StoredImage> => {
  const { format = '' } = await sharp(downloaded, DOWNLOADED_IMAGE).metadata()
  const keptExt = KEPT_FORMATS.get(format)
  const ext = keptExt ?? 'jpg'
  // JPEG has no alpha: without a background, transparent parts of a GIF turn black.
  const data = keptExt
    ? downloaded
    : await sharp(downloaded, DOWNLOADED_IMAGE).flatten({ background: '#ffffff' }).jpeg().toBuffer()
  const picture = path.join(vaultPath, 'pictures', `${id}.${ext}`)
  const thumbsDir = path.join(vaultPath, 'thumbs')
  written.push(picture, path.join(thumbsDir, `${id}.webp`))
  await fs.writeFile(picture, data)
  return { ext, ...(await makeThumbnail(picture, thumbsDir, id, DOWNLOADED_IMAGE)) }
}

export const saveWebRecipe = async (
  db: Database.Database,
  vaultPath: string,
  rawUrl: string,
  fetcher: Fetcher,
  onProgress: ProgressCallback
): Promise<void> => {
  const report = (
    status: IngestStatus,
    details: Pick<IngestProgress, 'recipeId' | 'error'> = {}
  ): void => onProgress({ source: rawUrl, status, ...details })

  const id = generateId()
  const written: string[] = []
  let sourceUrl: string | undefined

  try {
    const saved = findBySourceUrl(db, normalizeUrl(rawUrl))
    if (saved) return report('duplicate', { recipeId: saved })

    report('fetching')
    const { html, finalUrl } = await fetchPage(withScheme(rawUrl), fetcher)

    report('extracting')
    const { title, text, ingredients, steps, imageUrl, canonicalUrl } = extractRecipe(
      html,
      finalUrl
    )
    const pageUrl = normalizeUrl(finalUrl)
    sourceUrl = acceptedCanonical(canonicalUrl, finalUrl) ?? pageUrl
    const known = findBySourceUrl(db, pageUrl, sourceUrl)
    if (known) return report('duplicate', { recipeId: known })

    let image = NO_IMAGE
    if (imageUrl) {
      report('image')
      try {
        const downloaded = await downloadImage(imageUrl, fetcher)
        image = await storeImage(vaultPath, id, downloaded, written)
      } catch (error) {
        // A recipe without its picture is still worth keeping.
        console.warn(`[web] Image failed for ${id}:`, error)
        await removeFiles(written)
      }
    }

    report('tagging')
    const matches = extractTags(db, machineTagText(title, text))
    const row = {
      id,
      sourceUrl,
      ...image,
      title,
      text,
      ingredients: ingredients && JSON.stringify(ingredients),
      steps: steps && JSON.stringify(steps),
      now: Date.now()
    }
    db.transaction(() => {
      db.prepare(
        `
        INSERT INTO recipes (id, type, source_url, ext, width, height, bytes, title, text,
                             ingredients, steps, created_at, updated_at)
        VALUES (@id, 'web', @sourceUrl, @ext, @width, @height, @bytes, @title, @text,
                @ingredients, @steps, @now, @now)
      `
      ).run(row)
      applyMachineTags(db, id, matches)
    })()
  } catch (error) {
    await removeFiles(written)
    // Another save of the same page can win the race while this one downloads.
    const winner =
      sourceUrl && isUniqueViolation(error) ? findBySourceUrl(db, sourceUrl) : undefined
    if (winner) return report('duplicate', { recipeId: winner })
    return report('error', { error: readableError(error) })
  }

  // Outside the try: a failing listener must not remove the files of a stored recipe.
  report('done', { recipeId: id })
}
