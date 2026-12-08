import fs from 'fs/promises'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeTempDir, paths } from '../../__tests__/electronMock'
import { closeDb, getDb } from '../../db/connection'
import { vaultManager } from '../../vault/manager'
import { applyMachineTags, machineTagText } from '../apply'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

let root: string
let chicken: number
let liver: number
let apricot: number

const tagId = (label: string): number =>
  (getDb().prepare('SELECT id FROM tags WHERE label=?').get(label) as { id: number }).id

const insertRecipe = (id: string): void => {
  getDb()
    .prepare(
      "INSERT INTO recipes (id,type,ext,sha256,created_at,updated_at) VALUES (?,'ocr',?,?,1,1)"
    )
    .run(id, 'jpg', id)
}

const insertTag = (recipeId: string, tag: number, source: 'ocr' | 'user'): void => {
  getDb()
    .prepare('INSERT INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES (?,?,1.0,?)')
    .run(recipeId, tag, source)
}

const recipeTags = (recipeId: string): unknown[] =>
  getDb()
    .prepare(
      'SELECT tag_id AS tagId, confidence, source FROM recipe_tags WHERE recipe_id=? ORDER BY tag_id'
    )
    .all(recipeId)

beforeEach(async () => {
  root = await makeTempDir()
  paths.userData = root
  await vaultManager.open(path.join(root, 'vault'))
  chicken = tagId('Курица')
  liver = tagId('Печень')
  apricot = tagId('Курага')
  insertRecipe('r1')
})

afterEach(async () => {
  closeDb()
  await fs.rm(root, { recursive: true, force: true })
})

describe('machineTagText', () => {
  it.each([
    ['Щи', 'капуста', 'Щи\nкапуста'],
    [null, 'капуста', 'капуста'],
    ['Щи', null, 'Щи'],
    ['Щи', '', 'Щи'],
    [null, null, '']
  ])('joins title %j and text %j', (title, text, joined) => {
    expect(machineTagText(title, text)).toBe(joined)
  })
})

describe('applyMachineTags', () => {
  it('replaces previous machine tags', () => {
    insertRecipe('r2')
    insertTag('r1', chicken, 'ocr')
    insertTag('r2', chicken, 'ocr')

    applyMachineTags(getDb(), 'r1', [{ tagId: liver, confidence: 0.5 }])

    expect(recipeTags('r1')).toEqual([{ tagId: liver, confidence: 0.5, source: 'ocr' }])
    expect(recipeTags('r2')).toEqual([{ tagId: chicken, confidence: 1, source: 'ocr' }])
  })

  it('skips suppressed tags', () => {
    getDb()
      .prepare('INSERT INTO recipe_tag_suppressions (recipe_id,tag_id) VALUES (?,?)')
      .run('r1', chicken)

    applyMachineTags(getDb(), 'r1', [
      { tagId: chicken, confidence: 1 },
      { tagId: liver, confidence: 1 }
    ])

    expect(recipeTags('r1')).toEqual([{ tagId: liver, confidence: 1, source: 'ocr' }])
  })

  it('keeps user tags', () => {
    insertTag('r1', chicken, 'user')
    insertTag('r1', apricot, 'user')

    applyMachineTags(getDb(), 'r1', [{ tagId: chicken, confidence: 0.25 }])

    expect(recipeTags('r1')).toHaveLength(2)
    expect(recipeTags('r1')).toEqual(
      expect.arrayContaining([
        { tagId: chicken, confidence: 1, source: 'user' },
        { tagId: apricot, confidence: 1, source: 'user' }
      ])
    )
  })
})
