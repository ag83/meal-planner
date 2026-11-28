import fs from 'fs/promises'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeTempDir, paths } from '../../__tests__/electronMock'
import { closeDb, getDb, initDb } from '../../db/connection'
import { vaultManager } from '../manager'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

let root: string

beforeEach(async () => {
  root = await makeTempDir()
  paths.userData = root
})

afterEach(async () => {
  closeDb()
  await fs.rm(root, { recursive: true, force: true })
})

const at = (...parts: string[]): string => path.join(root, 'v', ...parts)

const readVaultJson = async (): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.readFile(at('vault.json'), 'utf-8'))

const exists = (...parts: string[]): Promise<boolean> =>
  fs.access(at(...parts)).then(
    () => true,
    () => false
  )

const DB_FILES = ['meal-planner.db', 'meal-planner.db-wal', 'meal-planner.db-shm']

// The dummy database is not valid SQLite, so opening succeeds only if it was removed.
const writeOldVault = async (vaultJson: object): Promise<void> => {
  await fs.mkdir(at('pictures', 'nested'), { recursive: true })
  await fs.mkdir(at('thumbs'), { recursive: true })
  await fs.mkdir(at('my-notes'))
  await fs.writeFile(at('vault.json'), JSON.stringify(vaultJson))
  const files = [
    ...DB_FILES.map((name) => [name]),
    ['pictures', 'old.jpg'],
    ['pictures', 'nested', 'deep.jpg'],
    ['thumbs', 'old.webp'],
    ['my-notes', 'keep.txt'],
    ['keep.txt']
  ]
  for (const file of files) await fs.writeFile(at(...file), 'old data')
}

const expectOldDataIntact = async (): Promise<void> => {
  await expect(fs.readFile(at('meal-planner.db'), 'utf-8')).resolves.toBe('old data')
  await expect(exists('pictures', 'old.jpg')).resolves.toBe(true)
  await expect(exists('thumbs', 'old.webp')).resolves.toBe(true)
}

describe('vaultManager', () => {
  it('initializes a new vault, seeds tags and remembers it', async () => {
    const vaultPath = path.join(root, 'v')
    const info = await vaultManager.open(vaultPath)

    expect(info).toMatchObject({ isNew: true, schemaVersion: 7, appVersion: '9.9.9' })
    await expect(fs.readdir(vaultPath)).resolves.toEqual(
      expect.arrayContaining(['vault.json', 'pictures', 'thumbs', 'meal-planner.db'])
    )
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tags').get()).not.toEqual({ n: 0 })
    await expect(vaultManager.loadFromConfig()).resolves.toMatchObject({
      path: vaultPath,
      isNew: false
    })
  })

  it('resets a schema-6 vault', async () => {
    await writeOldVault({ schemaVersion: 6, createdAt: 123, appVersion: '0.0.1' })

    const info = await vaultManager.open(at())

    expect(info).toMatchObject({
      schemaVersion: 7,
      createdAt: 123,
      appVersion: '9.9.9',
      isNew: false
    })
    await expect(readVaultJson()).resolves.toEqual({
      schemaVersion: 7,
      createdAt: 123,
      appVersion: '9.9.9'
    })
    await expect(fs.readdir(at('pictures'))).resolves.toEqual([])
    await expect(fs.readdir(at('thumbs'))).resolves.toEqual([])
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM recipes').get()).toEqual({ n: 0 })
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tags').get()).not.toEqual({ n: 0 })
    closeDb()
    await expect(exists('meal-planner.db-wal')).resolves.toBe(false)
  })

  it('leaves everything else in the vault folder alone when resetting', async () => {
    await writeOldVault({ schemaVersion: 6 })

    await vaultManager.open(at())

    await expect(fs.readFile(at('keep.txt'), 'utf-8')).resolves.toBe('old data')
    await expect(fs.readFile(at('my-notes', 'keep.txt'), 'utf-8')).resolves.toBe('old data')
  })

  it('releases an open database handle before deleting its files', async () => {
    await vaultManager.open(at())
    const stale = getDb()
    await fs.writeFile(at('vault.json'), JSON.stringify({ schemaVersion: 6 }))

    await vaultManager.open(at())

    expect(stale.open).toBe(false)
    expect(getDb().open).toBe(true)
  })

  it('repeats a reset that was interrupted, because vault.json is rewritten last', async () => {
    await writeOldVault({ schemaVersion: 6 })
    const realRm = fs.rm
    const rm = vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (String(target).endsWith('old.webp')) throw new Error('file is locked')
      return realRm(target, options)
    })

    await expect(vaultManager.open(at())).rejects.toThrow('file is locked')
    rm.mockRestore()
    for (const name of DB_FILES) await expect(exists(name)).resolves.toBe(false)
    await expect(readVaultJson()).resolves.toEqual({ schemaVersion: 6 })

    await expect(vaultManager.open(at())).resolves.toMatchObject({ schemaVersion: 7 })
    await expect(fs.readdir(at('thumbs'))).resolves.toEqual([])
  })

  it('leaves a schema-7 vault untouched', async () => {
    await vaultManager.open(at())
    getDb()
      .prepare(
        "INSERT INTO recipes (id,type,sha256,ext,created_at,updated_at) VALUES ('r1','ocr','s','jpg',1,1)"
      )
      .run()
    await fs.writeFile(at('pictures', 'r1.jpg'), 'picture')
    await fs.writeFile(at('thumbs', 'r1.webp'), 'thumb')
    closeDb()

    await vaultManager.open(at())

    expect(getDb().prepare('SELECT id, missing FROM recipes').all()).toEqual([
      { id: 'r1', missing: 0 }
    ])
    await expect(exists('pictures', 'r1.jpg')).resolves.toBe(true)
    await expect(exists('thumbs', 'r1.webp')).resolves.toBe(true)
  })

  it('refuses a vault from a newer schema without touching it', async () => {
    await writeOldVault({ schemaVersion: 99 })

    await expect(vaultManager.open(at())).rejects.toThrow('newer version')

    await expectOldDataIntact()
  })

  it.each([[{}], [{ schemaVersion: null }], [{ schemaVersion: '6' }]])(
    'deletes nothing when vault.json is %j',
    async (vaultJson) => {
      await writeOldVault(vaultJson)

      // The dummy database cannot be opened; only the survival of the files matters.
      await expect(vaultManager.open(at())).rejects.toThrow()

      await expectOldDataIntact()
    }
  )

  it('surfaces a corrupt vault.json', async () => {
    await fs.writeFile(path.join(root, 'vault.json'), '{nope')
    await expect(vaultManager.open(root)).rejects.toThrow()
  })

  it('loads nothing without config, or when the vault folder is gone', async () => {
    await expect(vaultManager.loadFromConfig()).resolves.toBeNull()
    await fs.writeFile(
      path.join(root, 'config.json'),
      JSON.stringify({ vaultPath: path.join(root, 'missing') })
    )
    await expect(vaultManager.loadFromConfig()).resolves.toBeNull()
  })
})

describe('db connection', () => {
  it('throws before initialization', () => {
    closeDb()
    expect(() => getDb()).toThrow('not initialized')
  })

  it('reuses the handle for one path and reopens for another', async () => {
    const other = path.join(root, 'other')
    await fs.mkdir(other)
    const first = initDb(root)
    expect(initDb(root)).toBe(first)
    expect(initDb(other)).not.toBe(first)
    expect(first.open).toBe(false)
  })
})
