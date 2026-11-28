import Database from 'better-sqlite3'
import path from 'path'

import { runMigrations } from './migrations'

let db: Database.Database | null = null
let currentVaultPath: string | null = null

export const getDb = (): Database.Database => {
  if (!db) throw new Error('Database not initialized. Call initDb first.')
  return db
}

export const initDb = (vaultPath: string): Database.Database => {
  if (db && currentVaultPath === vaultPath) return db
  const next = new Database(path.join(vaultPath, 'meal-planner.db'))
  try {
    next.pragma('journal_mode = WAL')
    next.pragma('foreign_keys = ON')
    runMigrations(next)
  } catch (err) {
    // The vault that is open now keeps working when the new one is refused.
    next.close()
    throw err
  }
  db?.close()
  db = next
  currentVaultPath = vaultPath
  return db
}

export const closeDbAt = (vaultPath: string): void => {
  if (currentVaultPath !== null && path.resolve(currentVaultPath) === path.resolve(vaultPath)) {
    closeDb()
  }
}

export const closeDb = (): void => {
  db?.close()
  db = null
  currentVaultPath = null
}
