import Database from 'better-sqlite3'
import fs from 'fs/promises'
import yaml from 'js-yaml'
import path from 'path'
import { describe, it } from 'vitest'

import { runMigrations } from '../../db/migrations'
import { machineTagText } from '../../tags/apply'
import { extractTags } from '../../tags/matcher'
import type { SeedEntry } from '../../tags/seed'
import { seedFromEntries } from '../../tags/seed'
import { loadSessions, processImage, recognizeBlocks } from '../paddle/pipeline'
import { titleFromOcr } from '../title'

const FIXTURES = path.join(process.cwd(), 'src/main/ocr/__tests__/fixtures')
const IMAGES = path.join(process.cwd(), 'ai-service/tests/fixtures/images')
const BASELINE = path.join(process.cwd(), 'ai-service/tests/fixtures/baseline.json')
const MODELS_DIR = path.join(process.cwd(), 'resources/models')

const PAGES = ['beef-three-column', 'pork-two-column', 'mexican-soup-boxed']

describe('record OCR fixtures', () => {
  it('regenerates block fixtures from the committed source images', async () => {
    const sessions = await loadSessions(MODELS_DIR)

    for (const page of PAGES) {
      const blocks = await recognizeBlocks(sessions, path.join(IMAGES, `${page}.png`))
      await fs.writeFile(
        path.join(FIXTURES, `${page}.blocks.json`),
        `${JSON.stringify(blocks, null, 1)}\n`,
        'utf-8'
      )
      console.log(`recorded ${page}: ${blocks.length} blocks`)
    }
  })

  // The Python service must read these photos at least this well before the ONNX pipeline goes.
  it('records the OCR baseline', async () => {
    const sessions = await loadSessions(MODELS_DIR)
    const db = new Database(':memory:')
    runMigrations(db)
    const seed = await fs.readFile(path.join(process.cwd(), 'resources/seed-tags.yaml'), 'utf-8')
    seedFromEntries(db, yaml.load(seed) as SeedEntry[])
    const labelOf = db.prepare<[number], { label: string }>('SELECT label FROM tags WHERE id = ?')

    const baseline: Record<string, { text: string; tags: string[] }> = {}
    for (const page of PAGES) {
      const { text } = await processImage(sessions, path.join(IMAGES, `${page}.png`))
      const title = titleFromOcr(text, `${page}.png`)
      const tags = extractTags(db, machineTagText(title, text))
        .map(({ tagId }) => (labelOf.get(tagId) as { label: string }).label)
        .sort()
      baseline[page] = { text, tags }
    }
    await fs.writeFile(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`, 'utf-8')
  })
})
