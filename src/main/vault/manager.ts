import Database from 'better-sqlite3'
import { app } from 'electron'
import fs from 'fs/promises'
import path from 'path'

import type { AppConfig, VaultInfo, VaultJson } from '../../shared/types'
import { closeDbAt, initDb } from '../db/connection'
import { seedFromFile } from '../tags/seed'
import { reconcile } from './reconcile'

const CURRENT_SCHEMA_VERSION = 7
// Separate from the current version on purpose: a later schema bump must not widen the wipe.
const OLDEST_KEPT_SCHEMA_VERSION = 7

// A vault.json without a numeric version is no proof of an old vault, so nothing is deleted.
const isLegacyVault = ({ schemaVersion }: VaultJson): boolean =>
  typeof schemaVersion === 'number' && schemaVersion < OLDEST_KEPT_SCHEMA_VERSION

const LEGACY_ID = /^[A-Za-z0-9_-]{12}$/
const LEGACY_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp'])

// The vault may sit in a folder whose pictures/ is the user's own photo library (the home
// folder on a case-insensitive file system), so only files the old database names are ours.
const readLegacyFiles = (dbPath: string): string[][] => {
  let db: Database.Database | null = null
  try {
    db = new Database(dbPath, { fileMustExist: true })
    const rows = db.prepare('SELECT id, ext FROM recipes').all() as { id: unknown; ext: unknown }[]
    return rows
      .filter(
        ({ id, ext }) =>
          typeof id === 'string' &&
          LEGACY_ID.test(id) &&
          typeof ext === 'string' &&
          LEGACY_EXTS.has(ext)
      )
      .flatMap(({ id, ext }) => [
        ['pictures', `${id}.${ext}`],
        ['thumbs', `${id}.webp`]
      ])
  } catch {
    return []
  } finally {
    db?.close()
  }
}

// A link, as the folder or as the file, leads to something that may not be the vault's to delete.
const removeLegacyFile = async (folder: string, name: string): Promise<void> => {
  const filePath = path.join(folder, name)
  try {
    if (!(await fs.lstat(folder)).isDirectory()) return
    if (!(await fs.lstat(filePath)).isFile()) return
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  await fs.unlink(filePath)
}

class VaultManager {
  private current: VaultInfo | null = null

  getCurrent(): VaultInfo | null {
    return this.current
  }

  async open(vaultPath: string): Promise<VaultInfo> {
    const vaultJsonPath = path.join(vaultPath, 'vault.json')

    let isNew = false
    let vaultJson: VaultJson

    try {
      const raw = await fs.readFile(vaultJsonPath, 'utf-8')
      vaultJson = JSON.parse(raw) as VaultJson

      if (vaultJson.schemaVersion > CURRENT_SCHEMA_VERSION) {
        throw new Error(
          `This vault was created with a newer version of Meal Planner (schema v${vaultJson.schemaVersion}). Please update the app.`
        )
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        vaultJson = await this.initializeVault(vaultPath)
        isNew = true
      } else {
        throw err
      }
    }

    // Ensure subdirs exist in case vault was created outside the app or partially initialized.
    await fs.mkdir(path.join(vaultPath, 'pictures'), { recursive: true })
    await fs.mkdir(path.join(vaultPath, 'thumbs'), { recursive: true })

    if (isLegacyVault(vaultJson)) {
      vaultJson = await this.recreateLegacyVault(vaultPath, vaultJson)
    }

    const db = initDb(vaultPath)
    await seedFromFile(db)
    await reconcile(db, vaultPath)

    // Only a vault that opened is remembered, so a refused one cannot break the next start.
    await this.persistConfig(vaultPath)

    this.current = {
      path: vaultPath,
      schemaVersion: vaultJson.schemaVersion,
      createdAt: vaultJson.createdAt,
      appVersion: vaultJson.appVersion,
      isNew
    }

    return this.current
  }

  async loadFromConfig(): Promise<VaultInfo | null> {
    const config = await this.readConfig()
    if (!config?.vaultPath) return null

    try {
      await fs.access(config.vaultPath)
      return await this.open(config.vaultPath)
    } catch {
      // Vault path gone (drive unplugged, folder deleted) — treat as no vault.
      return null
    }
  }

  private async initializeVault(vaultPath: string): Promise<VaultJson> {
    await fs.mkdir(vaultPath, { recursive: true })
    await fs.mkdir(path.join(vaultPath, 'pictures'), { recursive: true })
    await fs.mkdir(path.join(vaultPath, 'thumbs'), { recursive: true })

    return this.writeVaultJson(vaultPath, Date.now())
  }

  // Destructive by design: vaults this old hold nothing worth migrating. The database goes
  // after the files it lists and vault.json last, so an interrupted wipe is repeated in full.
  private async recreateLegacyVault(vaultPath: string, legacy: VaultJson): Promise<VaultJson> {
    closeDbAt(vaultPath)
    const dbPath = path.join(vaultPath, 'meal-planner.db')
    for (const [folder, name] of readLegacyFiles(dbPath)) {
      await removeLegacyFile(path.join(vaultPath, folder), name)
    }
    for (const suffix of ['', '-wal', '-shm']) {
      await fs.rm(`${dbPath}${suffix}`, { force: true })
    }
    return this.writeVaultJson(vaultPath, legacy.createdAt ?? Date.now())
  }

  private async writeVaultJson(vaultPath: string, createdAt: number): Promise<VaultJson> {
    const vaultJson: VaultJson = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      createdAt,
      appVersion: app.getVersion()
    }

    await fs.writeFile(path.join(vaultPath, 'vault.json'), JSON.stringify(vaultJson, null, 2))
    return vaultJson
  }

  private configPath(): string {
    return path.join(app.getPath('userData'), 'config.json')
  }

  private async readConfig(): Promise<AppConfig | null> {
    try {
      const raw = await fs.readFile(this.configPath(), 'utf-8')
      return JSON.parse(raw) as AppConfig
    } catch {
      return null
    }
  }

  private async persistConfig(vaultPath: string): Promise<void> {
    const config: AppConfig = { ...(await this.readConfig()), vaultPath }
    await fs.writeFile(this.configPath(), JSON.stringify(config, null, 2))
  }
}

export const vaultManager = new VaultManager()
