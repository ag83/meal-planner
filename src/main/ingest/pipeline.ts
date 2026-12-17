import type Database from 'better-sqlite3'
import fs from 'fs/promises'
import path from 'path'

import type { IngestProgress } from '../../shared/types'
import { isUniqueViolation } from '../db/errors'
import { runOcr } from '../ocr/client'
import { titleFromOcr } from '../ocr/title'
import { removeFiles } from '../services/files'
import { hashFile } from '../services/hasher'
import { generateId } from '../services/id'
import { makeThumbnail } from '../services/thumbnailer'
import { applyMachineTags, machineTagText } from '../tags/apply'
import { extractTags } from '../tags/matcher'

export type { IngestProgress }
export type ProgressCallback = (p: IngestProgress) => void

export const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp'])

export const ingestFile = async (
  db: Database.Database,
  vaultPath: string,
  srcPath: string,
  onProgress: ProgressCallback
): Promise<void> => {
  const ext = path.extname(srcPath).slice(1).toLowerCase()
  if (!IMAGE_EXTS.has(ext)) {
    onProgress({ source: srcPath, status: 'error', error: `Unsupported type: .${ext}` })
    return
  }

  onProgress({ source: srcPath, status: 'hashing' })
  let sha256: string
  try {
    sha256 = await hashFile(srcPath)
  } catch (err) {
    onProgress({ source: srcPath, status: 'error', error: String(err) })
    return
  }

  const findByHash = db.prepare<[string], { id: string }>('SELECT id FROM recipes WHERE sha256 = ?')
  const dup = findByHash.get(sha256)
  if (dup) {
    onProgress({ source: srcPath, status: 'duplicate', recipeId: dup.id })
    return
  }

  const id = generateId()
  const picturesDir = path.join(vaultPath, 'pictures')
  const thumbsDir = path.join(vaultPath, 'thumbs')
  const destPath = path.join(picturesDir, `${id}.${ext}`)

  onProgress({ source: srcPath, status: 'copying' })
  try {
    await fs.copyFile(srcPath, destPath)
  } catch (err) {
    onProgress({ source: srcPath, status: 'error', error: String(err) })
    return
  }

  onProgress({ source: srcPath, status: 'thumbnail' })
  let width = 0,
    height = 0,
    bytes = 0
  try {
    const meta = await makeThumbnail(destPath, thumbsDir, id)
    width = meta.width
    height = meta.height
    bytes = meta.bytes
  } catch (err) {
    onProgress({ source: srcPath, status: 'error', error: `Thumbnail failed: ${err}` })
    await fs.unlink(destPath).catch(() => undefined)
    return
  }

  onProgress({ source: srcPath, status: 'ocr' })
  let text: string
  try {
    text = (await runOcr(destPath)).text
  } catch (err) {
    // A recipe saved without the text it should have had could never be read again, so the
    // photo fails instead and can be added again once OCR works.
    await removeFiles([destPath, path.join(thumbsDir, `${id}.webp`)])
    onProgress({
      source: srcPath,
      status: 'error',
      error: err instanceof Error ? err.message : String(err)
    })
    return
  }

  onProgress({ source: srcPath, status: 'tagging' })
  try {
    const title = titleFromOcr(text, path.basename(srcPath))
    const matches = extractTags(db, machineTagText(title, text))
    const now = Date.now()
    db.transaction(() => {
      db.prepare(
        `
        INSERT INTO recipes (id, type, sha256, ext, width, height, bytes, title, text, created_at, updated_at)
        VALUES (@id, 'ocr', @sha256, @ext, @width, @height, @bytes, @title, @text, @now, @now)
      `
      ).run({ id, sha256, ext, width, height, bytes, title, text, now })
      applyMachineTags(db, id, matches)
    })()
  } catch (err) {
    await removeFiles([destPath, path.join(thumbsDir, `${id}.webp`)])
    // The same photo can be stored by someone else while this copy is being read.
    const winner = isUniqueViolation(err) ? findByHash.get(sha256) : undefined
    if (winner) {
      onProgress({ source: srcPath, status: 'duplicate', recipeId: winner.id })
    } else {
      const error = err instanceof Error ? err.message : String(err)
      onProgress({ source: srcPath, status: 'error', error })
    }
    return
  }

  // Outside the try: a failing listener must not remove the files of a stored recipe.
  onProgress({ source: srcPath, status: 'done', recipeId: id })
}
