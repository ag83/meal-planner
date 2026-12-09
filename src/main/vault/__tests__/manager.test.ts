import Database from 'better-sqlite3'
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

const RECORDED = [
  { id: 'AbCdEf012345', ext: 'jpg' },
  { id: 'zz_yy-xx0987', ext: 'png' }
]

// Names a photo library holds; none of them is recorded in the old database.
const FOREIGN = [
  ['pictures', 'IMG_20240101.jpg'],
  ['pictures', 'QwErTy123456.jpg'],
  ['pictures', 'nested', 'deep.jpg'],
  ['thumbs', 'IMG_20240101.webp'],
  ['my-notes', 'keep.txt'],
  ['keep.txt']
]

const LEGACY_SCHEMA = `
  CREATE TABLE recipes (
    id         TEXT    PRIMARY KEY,
    ext        TEXT    NOT NULL,
    sha256     TEXT    NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`

type Row = { id: string; ext: string }

const insertRows = (db: Database.Database, rows: Row[]): void => {
  const insert = db.prepare(
    'INSERT INTO recipes (id, ext, sha256, created_at, updated_at) VALUES (?, ?, ?, 1, 1)'
  )
  rows.forEach((row, i) => insert.run(row.id, row.ext, `sha${i}`))
}

const writeLegacyDb = (dbPath: string, rows: Row[]): Database.Database => {
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec(LEGACY_SCHEMA)
  insertRows(db, rows)
  return db
}

const writeRecordedFiles = async (rows: Row[]): Promise<void> => {
  for (const { id, ext } of rows) {
    await fs.writeFile(at('pictures', `${id}.${ext}`), 'old picture')
    await fs.writeFile(at('thumbs', `${id}.webp`), 'old thumb')
  }
}

const writeFolders = async (vaultJson: object): Promise<void> => {
  await fs.mkdir(at('pictures', 'nested'), { recursive: true })
  await fs.mkdir(at('thumbs'), { recursive: true })
  await fs.mkdir(at('my-notes'))
  await fs.writeFile(at('vault.json'), JSON.stringify(vaultJson))
  for (const file of FOREIGN) await fs.writeFile(at(...file), 'old data')
}

const writeLegacyVault = async (vaultJson: object, rows: Row[] = RECORDED): Promise<void> => {
  await writeFolders(vaultJson)
  writeLegacyDb(at('meal-planner.db'), rows).close()
  await writeRecordedFiles(rows)
}

// The dummy database is not valid SQLite, so opening succeeds only if it was removed.
const writeOldVault = async (vaultJson: object): Promise<void> => {
  await writeFolders(vaultJson)
  for (const name of DB_FILES) await fs.writeFile(at(name), 'old data')
  await fs.writeFile(at('pictures', 'old.jpg'), 'old data')
  await fs.writeFile(at('thumbs', 'old.webp'), 'old data')
}

const expectOldDataIntact = async (): Promise<void> => {
  await expect(fs.readFile(at('meal-planner.db'), 'utf-8')).resolves.toBe('old data')
  await expect(exists('pictures', 'old.jpg')).resolves.toBe(true)
  await expect(exists('thumbs', 'old.webp')).resolves.toBe(true)
}

const expectForeignFilesIntact = async (): Promise<void> => {
  for (const file of FOREIGN)
    await expect(fs.readFile(at(...file), 'utf-8')).resolves.toBe('old data')
}

const expectRecordedFiles = async (present: boolean): Promise<void> => {
  for (const { id, ext } of RECORDED) {
    await expect(exists('pictures', `${id}.${ext}`)).resolves.toBe(present)
    await expect(exists('thumbs', `${id}.webp`)).resolves.toBe(present)
  }
}

const recipeCount = (): unknown => getDb().prepare('SELECT COUNT(*) AS n FROM recipes').get()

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
    await writeLegacyVault({ schemaVersion: 6, createdAt: 123, appVersion: '0.0.1' })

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
    expect(recipeCount()).toEqual({ n: 0 })
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tags').get()).not.toEqual({ n: 0 })
    closeDb()
    await expect(exists('meal-planner.db-wal')).resolves.toBe(false)
  })

  it('removes only the pictures and thumbnails the old database records', async () => {
    await writeLegacyVault({ schemaVersion: 6 })

    await vaultManager.open(at())

    await expectRecordedFiles(false)
    await expectForeignFilesIntact()
    await expect(fs.readdir(at('pictures', 'nested'))).resolves.toEqual(['deep.jpg'])
  })

  it('stamps a creation time when the old vault.json has none', async () => {
    await writeLegacyVault({ schemaVersion: 6 })
    const before = Date.now()

    const info = await vaultManager.open(at())

    expect(info.createdAt).toBeGreaterThanOrEqual(before)
    await expect(readVaultJson()).resolves.toMatchObject({ createdAt: info.createdAt })
  })

  it('honours rows that are still only in the write-ahead log', async () => {
    await writeFolders({ schemaVersion: 6 })
    await writeRecordedFiles(RECORDED)
    const source = path.join(root, 'source')
    await fs.mkdir(source)
    const writer = writeLegacyDb(path.join(source, 'meal-planner.db'), [])
    writer.pragma('wal_autocheckpoint = 0')
    insertRows(writer, RECORDED)
    for (const name of DB_FILES) await fs.copyFile(path.join(source, name), at(name))
    writer.close()
    const mainOnly = path.join(root, 'main-only')
    await fs.mkdir(mainOnly)
    await fs.copyFile(at('meal-planner.db'), path.join(mainOnly, 'meal-planner.db'))
    const withoutLog = new Database(path.join(mainOnly, 'meal-planner.db'))
    const inMainFile = withoutLog.prepare("SELECT name FROM sqlite_master WHERE name = 'recipes'")
    expect(inMainFile.all()).toEqual([])
    withoutLog.close()

    await vaultManager.open(at())

    await expectRecordedFiles(false)
    await expectForeignFilesIntact()
  })

  it.each([
    ['there is no database', async (): Promise<void> => {}],
    [
      'the database is not SQLite',
      (): Promise<void> => fs.writeFile(at('meal-planner.db'), 'old data')
    ],
    [
      'the database has no recipes table',
      async (): Promise<void> => {
        const db = new Database(at('meal-planner.db'))
        db.exec('CREATE TABLE other (id TEXT)')
        db.close()
      }
    ]
  ])('deletes nothing from pictures or thumbs when %s', async (_name, writeDb) => {
    await writeFolders({ schemaVersion: 6, createdAt: 5 })
    await writeRecordedFiles(RECORDED)
    await writeDb()

    await expect(vaultManager.open(at())).resolves.toMatchObject({ schemaVersion: 7 })

    await expectRecordedFiles(true)
    await expectForeignFilesIntact()
    expect(recipeCount()).toEqual({ n: 0 })
    await expect(readVaultJson()).resolves.toMatchObject({ schemaVersion: 7, createdAt: 5 })
  })

  it('ignores rows whose id or extension could name anything else', async () => {
    await writeFolders({ schemaVersion: 6 })
    writeLegacyDb(at('meal-planner.db'), [
      { id: '../x', ext: 'jpg' },
      { id: '..\\AbCdEf012', ext: 'jpg' },
      { id: 'AbCdEf012345', ext: 'gif' },
      { id: 'zz_yy-xx0987', ext: '../../keep.txt' },
      { id: 'Short', ext: 'jpg' }
    ]).close()
    await fs.writeFile(at('x.jpg'), 'outside')
    await fs.writeFile(at('x.webp'), 'outside')
    await fs.writeFile(at('pictures', 'AbCdEf012345.gif'), 'unrecorded type')
    await fs.writeFile(at('pictures', 'Short.jpg'), 'short id')
    await writeRecordedFiles(RECORDED)

    await vaultManager.open(at())

    await expect(exists('x.jpg')).resolves.toBe(true)
    await expect(exists('x.webp')).resolves.toBe(true)
    await expect(exists('pictures', 'AbCdEf012345.gif')).resolves.toBe(true)
    await expect(exists('pictures', 'Short.jpg')).resolves.toBe(true)
    await expectRecordedFiles(true)
    await expectForeignFilesIntact()
  })

  it('removes regular files only, never a folder or a link', async () => {
    await writeFolders({ schemaVersion: 6 })
    writeLegacyDb(at('meal-planner.db'), [{ id: 'DirName12345', ext: 'jpg' }]).close()
    await fs.mkdir(at('pictures', 'DirName12345.jpg'))
    await fs.writeFile(at('pictures', 'DirName12345.jpg', 'inside.jpg'), 'kept')
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'precious.jpg'), 'kept')
    await fs.symlink(outside, at('thumbs', 'DirName12345.webp'), 'junction')

    await vaultManager.open(at())

    await expect(exists('pictures', 'DirName12345.jpg', 'inside.jpg')).resolves.toBe(true)
    expect((await fs.lstat(at('thumbs', 'DirName12345.webp'))).isSymbolicLink()).toBe(true)
    await expect(fs.readFile(path.join(outside, 'precious.jpg'), 'utf-8')).resolves.toBe('kept')
  })

  it.each([
    ['pictures', 'thumbs'],
    ['thumbs', 'pictures']
  ])('deletes nothing through a linked %s folder', async (linked, real) => {
    await writeLegacyVault({ schemaVersion: 6 })
    const outside = path.join(root, 'outside')
    await fs.rename(at(linked), outside)
    await fs.symlink(outside, at(linked), 'junction')
    const before = await fs.readdir(outside)

    await expect(vaultManager.open(at())).resolves.toMatchObject({ schemaVersion: 7 })

    await expect(fs.readdir(outside)).resolves.toEqual(before)
    for (const { id, ext } of RECORDED) {
      await expect(exists(real, `${id}.${real === 'thumbs' ? 'webp' : ext}`)).resolves.toBe(false)
    }
  })

  it('releases an open database handle of the same vault before deleting its files', async () => {
    await vaultManager.open(at())
    const stale = getDb()
    await fs.writeFile(at('vault.json'), JSON.stringify({ schemaVersion: 6 }))

    await vaultManager.open(at())

    expect(stale.open).toBe(false)
    expect(getDb().open).toBe(true)
  })

  it('keeps another open vault usable when a reset fails', async () => {
    const other = path.join(root, 'other')
    await vaultManager.open(other)
    const otherDb = getDb()
    await writeLegacyVault({ schemaVersion: 6 })
    const unlink = vi.spyOn(fs, 'unlink').mockRejectedValue(new Error('file is locked'))

    await expect(vaultManager.open(at())).rejects.toThrow('file is locked')
    unlink.mockRestore()

    expect(getDb()).toBe(otherDb)
    expect(recipeCount()).toEqual({ n: 0 })
    expect(vaultManager.getCurrent()?.path).toBe(other)
  })

  it('stops the reset, keeping the database, when a recorded file cannot be inspected', async () => {
    await writeLegacyVault({ schemaVersion: 6 })
    const lstat = vi
      .spyOn(fs, 'lstat')
      .mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))

    await expect(vaultManager.open(at())).rejects.toThrow('EACCES')
    lstat.mockRestore()

    await expectRecordedFiles(true)
    await expect(exists('meal-planner.db')).resolves.toBe(true)
    await expect(readVaultJson()).resolves.toEqual({ schemaVersion: 6 })
  })

  it('repeats a reset that was interrupted, because the database and vault.json go last', async () => {
    await writeLegacyVault({ schemaVersion: 6 })
    const locked = `${RECORDED[1].id}.webp`
    const realUnlink = fs.unlink
    const unlink = vi.spyOn(fs, 'unlink').mockImplementation(async (target) => {
      if (String(target).endsWith(locked)) throw new Error('file is locked')
      return realUnlink(target)
    })

    await expect(vaultManager.open(at())).rejects.toThrow('file is locked')
    unlink.mockRestore()
    await expect(exists('thumbs', locked)).resolves.toBe(true)
    await expect(exists('meal-planner.db')).resolves.toBe(true)
    await expect(readVaultJson()).resolves.toEqual({ schemaVersion: 6 })

    await expect(vaultManager.open(at())).resolves.toMatchObject({ schemaVersion: 7 })
    await expectRecordedFiles(false)
    await expectForeignFilesIntact()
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

  it('keeps the current vault and its config when a database is too new', async () => {
    const other = path.join(root, 'other')
    await vaultManager.open(other)
    await vaultManager.open(at())
    closeDb()
    const raw = new Database(at('meal-planner.db'))
    raw.pragma('user_version = 9')
    raw.close()
    await vaultManager.open(other)

    await expect(vaultManager.open(at())).rejects.toThrow('newer version')

    expect(vaultManager.getCurrent()?.path).toBe(other)
    expect(recipeCount()).toEqual({ n: 0 })
    await expect(vaultManager.loadFromConfig()).resolves.toMatchObject({ path: other })
  })

  it('keeps the other settings in config.json when remembering a vault', async () => {
    await fs.writeFile(path.join(root, 'config.json'), JSON.stringify({ theme: 'dark' }))

    await vaultManager.open(at())

    await expect(
      fs.readFile(path.join(root, 'config.json'), 'utf-8').then(JSON.parse)
    ).resolves.toEqual({ theme: 'dark', vaultPath: at() })
  })

  it('still loads the remembered vault when config.json holds the removed theme key', async () => {
    await vaultManager.open(at())
    await fs.writeFile(
      path.join(root, 'config.json'),
      JSON.stringify({ vaultPath: at(), theme: 'dark' })
    )

    await expect(vaultManager.loadFromConfig()).resolves.toMatchObject({ path: at() })
  })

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

  it('keeps the open database when another one cannot be migrated', async () => {
    const newer = path.join(root, 'newer')
    await fs.mkdir(newer)
    const raw = new Database(path.join(newer, 'meal-planner.db'))
    raw.pragma('user_version = 9')
    raw.close()
    const first = initDb(root)

    expect(() => initDb(newer)).toThrow('newer version')

    expect(getDb()).toBe(first)
    expect(first.open).toBe(true)
    expect(initDb(root)).toBe(first)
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
