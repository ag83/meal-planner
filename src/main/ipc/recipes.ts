import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron'
import type { Dirent } from 'fs'
import fs from 'fs/promises'
import path from 'path'

import { getDb } from '../db/connection'
import { IMAGE_EXTS, ingestFile, type ProgressCallback } from '../ingest/pipeline'
import { vaultManager } from '../vault/manager'
import { electronFetcher } from '../web/electronFetcher'
import { saveWebRecipe } from '../web/save'
import { isHttpUrl } from '../web/url'

const parseList = (json: string | null): string[] | null =>
  json === null ? null : (JSON.parse(json) as string[])

const progressSender = (sender: WebContents): ProgressCallback => {
  const win = BrowserWindow.fromWebContents(sender)
  return (p) => win?.webContents.send('ingest:progress', p)
}

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// Windows can list cloud and deduplicated files as links, so a link is judged by its target.
const isFileLink = (entry: Dirent, full: string): Promise<boolean> =>
  entry.isSymbolicLink()
    ? fs.stat(full).then(
        (target) => target.isFile(),
        () => false
      )
    : Promise.resolve(false)

// Folder links are not followed, so a link back up the tree cannot loop. The vault is skipped
// because picking it, or a folder above it, would otherwise re-add its own pictures and
// thumbnails.
const listImages = async (
  dir: string,
  vaultRoot: string | null,
  isTop = false
): Promise<string[]> => {
  if (vaultRoot && isInside(dir, vaultRoot)) return []
  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (isTop) throw err
    return []
  }
  const found: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...(await listImages(full, vaultRoot)))
    } else if (
      IMAGE_EXTS.has(path.extname(entry.name).slice(1).toLowerCase()) &&
      (entry.isFile() || (await isFileLink(entry, full)))
    ) {
      found.push(full)
    }
  }
  return found
}

export const registerRecipeHandlers = (): void => {
  ipcMain.handle('recipes:list', () => {
    if (!vaultManager.getCurrent()) return []
    const db = getDb()
    return db
      .prepare(
        `
        SELECT r.id, r.type, r.ext, r.title,
               r.width, r.height,
               r.created_at AS createdAt,
               COUNT(rt.tag_id) AS tagCount
        FROM recipes r
        LEFT JOIN recipe_tags rt ON rt.recipe_id = r.id
        WHERE r.missing = 0
        GROUP BY r.id
        ORDER BY r.created_at DESC
      `
      )
      .all()
  })

  ipcMain.handle('recipes:filterByTags', (_event, tagIds: unknown, mode: unknown) => {
    if (!Array.isArray(tagIds) || tagIds.some((id) => typeof id !== 'number')) {
      throw new Error('Invalid tagIds argument')
    }
    if (mode !== 'and' && mode !== 'or') throw new Error('Invalid mode')
    if (!vaultManager.getCurrent()) return []

    const db = getDb()
    const ids = tagIds as number[]
    if (ids.length === 0) return []

    const ph = ids.map(() => '?').join(',')

    if (mode === 'and') {
      return db
        .prepare(
          `SELECT r.id, r.type, r.ext, r.title, r.width, r.height, r.created_at AS createdAt,
                  (SELECT COUNT(*) FROM recipe_tags WHERE recipe_id = r.id) AS tagCount
           FROM recipes r
           WHERE r.missing = 0
             AND r.id IN (
               SELECT recipe_id FROM recipe_tags
               WHERE tag_id IN (${ph})
               GROUP BY recipe_id
               HAVING COUNT(DISTINCT tag_id) = ?
             )
           ORDER BY r.created_at DESC`
        )
        .all([...ids, ids.length])
    } else {
      return db
        .prepare(
          `SELECT DISTINCT r.id, r.type, r.ext, r.title, r.width, r.height,
                  r.created_at AS createdAt,
                  (SELECT COUNT(*) FROM recipe_tags WHERE recipe_id = r.id) AS tagCount
           FROM recipes r
           JOIN recipe_tags rt ON rt.recipe_id = r.id
           WHERE r.missing = 0 AND rt.tag_id IN (${ph})
           ORDER BY r.created_at DESC`
        )
        .all(ids)
    }
  })

  ipcMain.handle('recipes:get', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    if (!vaultManager.getCurrent()) return null
    const db = getDb()
    const recipe = db
      .prepare<[string], { ingredients: string | null; steps: string | null }>(
        `SELECT id, type, ext, title, source_url AS sourceUrl, text, ingredients, steps,
                width, height, created_at AS createdAt, updated_at AS updatedAt
         FROM recipes WHERE id = ?`
      )
      .get(id)
    if (!recipe) return null
    const tags = db
      .prepare(
        `SELECT rt.tag_id AS tagId, t.label, t.kind, rt.source, rt.confidence
         FROM recipe_tags rt
         JOIN tags t ON t.id = rt.tag_id
         WHERE rt.recipe_id = ?
         ORDER BY rt.source DESC, t.label ASC`
      )
      .all(id)
    return {
      ...recipe,
      ingredients: parseList(recipe.ingredients),
      steps: parseList(recipe.steps),
      tags
    }
  })

  ipcMain.handle('recipes:setTag', (_event, id: unknown, tagId: unknown, on: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    if (typeof tagId !== 'number') throw new Error('Invalid tagId')
    if (typeof on !== 'boolean') throw new Error('Invalid on')
    const db = getDb()
    if (on) {
      db.transaction(() => {
        db.prepare('DELETE FROM recipe_tag_suppressions WHERE recipe_id = ? AND tag_id = ?').run(
          id,
          tagId
        )
        db.prepare(
          "INSERT OR REPLACE INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES (?,?,1.0,'user')"
        ).run(id, tagId)
      })()
    } else {
      const existing = db
        .prepare<
          [string, number],
          { source: string }
        >('SELECT source FROM recipe_tags WHERE recipe_id = ? AND tag_id = ?')
        .get(id, tagId)
      db.transaction(() => {
        if (existing?.source === 'ocr') {
          db.prepare(
            'INSERT OR IGNORE INTO recipe_tag_suppressions (recipe_id,tag_id) VALUES (?,?)'
          ).run(id, tagId)
        }
        db.prepare('DELETE FROM recipe_tags WHERE recipe_id = ? AND tag_id = ?').run(id, tagId)
      })()
    }
  })

  ipcMain.handle('recipes:delete', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    const vault = vaultManager.getCurrent()
    if (!vault) throw new Error('No vault open')
    const db = getDb()
    const recipe = db
      .prepare<[string], { ext: string | null }>('SELECT ext FROM recipes WHERE id = ?')
      .get(id)
    if (!recipe) return
    const files = [path.join(vault.path, 'thumbs', `${id}.webp`)]
    if (recipe.ext) files.push(path.join(vault.path, 'pictures', `${id}.${recipe.ext}`))
    // A leftover file is harmless; a row whose picture is gone would show as a broken recipe.
    db.prepare('DELETE FROM recipes WHERE id = ?').run(id)
    await Promise.all(files.map((file) => fs.unlink(file).catch(() => undefined)))
  })

  ipcMain.handle('recipes:pickFiles', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const { canceled, filePaths } = await dialog.showOpenDialog(win!, {
      title: 'Add Recipes',
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
      properties: ['openFile', 'multiSelections']
    })
    return canceled ? [] : filePaths
  })

  ipcMain.handle('recipes:pickFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const { canceled, filePaths } = await dialog.showOpenDialog(win!, {
      title: 'Add Folder',
      properties: ['openDirectory']
    })
    if (canceled) return null
    const vault = vaultManager.getCurrent()
    return (await listImages(filePaths[0], vault?.path ?? null, true)).sort()
  })

  ipcMain.handle('recipes:ingest', async (event, paths: unknown) => {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
      throw new Error('Invalid paths argument')
    }

    const vault = vaultManager.getCurrent()
    if (!vault) throw new Error('No vault open')

    const db = getDb()
    const sendProgress = progressSender(event.sender)

    for (const filePath of paths as string[]) {
      await ingestFile(db, vault.path, filePath, sendProgress)
    }
  })

  ipcMain.handle('recipes:addFromUrl', async (event, url: unknown) => {
    if (typeof url !== 'string') throw new Error('Invalid url')
    const vault = vaultManager.getCurrent()
    if (!vault) throw new Error('No vault open')

    await saveWebRecipe(getDb(), vault.path, url, electronFetcher, progressSender(event.sender))
  })

  ipcMain.handle('recipes:openSource', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid id')
    if (!vaultManager.getCurrent()) throw new Error('No vault open')

    const recipe = getDb()
      .prepare<
        [string],
        { sourceUrl: string }
      >("SELECT source_url AS sourceUrl FROM recipes WHERE id = ? AND type = 'web'")
      .get(id)
    // The link opens outside the app, so the scheme is checked again whatever the vault holds.
    if (!recipe || !isHttpUrl(recipe.sourceUrl)) throw new Error('Recipe has no source link')
    await shell.openExternal(recipe.sourceUrl)
  })
}
