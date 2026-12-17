import Database from 'better-sqlite3'
import fs from 'fs'
import yaml from 'js-yaml'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { runMigrations } from '../../db/migrations'
import { machineTagText } from '../../tags/apply'
import { extractTags } from '../../tags/matcher'
import type { SeedEntry } from '../../tags/seed'
import { seedFromEntries } from '../../tags/seed'
import { titleFromOcr } from '../title'

// The Python service's text for the fixture photos (recorded by `npm run ocr:record`) must keep
// every tag the TypeScript OCR gave them (baseline.json, recorded before the move).
const FIXTURES = path.join(process.cwd(), 'ai-service/tests/fixtures')
const baseline = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'baseline.json'), 'utf-8')
) as Record<string, { tags: string[] }>

const tagLabels = (text: string, page: string): string[] => {
  const db = new Database(':memory:')
  runMigrations(db)
  const seed = fs.readFileSync(path.join(process.cwd(), 'resources/seed-tags.yaml'), 'utf-8')
  seedFromEntries(db, yaml.load(seed) as SeedEntry[])
  const labelOf = db.prepare<[number], { label: string }>('SELECT label FROM tags WHERE id = ?')
  const title = titleFromOcr(text, `${page}.png`)
  return extractTags(db, machineTagText(title, text)).map(
    ({ tagId }) => (labelOf.get(tagId) as { label: string }).label
  )
}

describe('OCR tag parity', () => {
  it.each(Object.keys(baseline))('%s keeps its baseline tags', (page) => {
    const text = fs.readFileSync(path.join(FIXTURES, 'output', `${page}.txt`), 'utf-8').trimEnd()
    expect(tagLabels(text, page)).toEqual(expect.arrayContaining(baseline[page].tags))
  })
})
