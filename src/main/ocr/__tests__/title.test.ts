import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { titleFromOcr } from '../title'

// The AI service's text for the fixture photos, recorded by `npm run ocr:record`.
const OUTPUT = path.join(process.cwd(), 'ai-service/tests/fixtures/output')

const ocrText = (name: string): string => fs.readFileSync(path.join(OUTPUT, `${name}.txt`), 'utf-8')

describe('titleFromOcr', () => {
  it('takes the first line that reads like a title', () => {
    expect(titleFromOcr('12\n200 г муки\nСвинина с черносливом\nНарежьте мясо', 'a.jpg')).toBe(
      'Свинина с черносливом'
    )
  })

  it('skips lines with too few letters or that are too long', () => {
    expect(titleFromOcr('—\nаб\n' + 'о'.repeat(81) + '\nБорщ', 'a.jpg')).toBe('Борщ')
  })

  it('accepts a line of exactly 80 characters', () => {
    expect(titleFromOcr(`${'о'.repeat(80)}\nБорщ`, 'a.jpg')).toBe('о'.repeat(80))
  })

  it('accepts a line of exactly three letters', () => {
    expect(titleFromOcr('Уха\nБорщ', 'a.jpg')).toBe('Уха')
  })

  it('requires letters to make up at least 60% of the visible characters', () => {
    expect(titleFromOcr('абв ———\nБорщ', 'a.jpg')).toBe('Борщ')
    expect(titleFromOcr('абв ——\nБорщ', 'a.jpg')).toBe('абв ——')
  })

  it('counts Latin letters as well as Cyrillic ones', () => {
    expect(titleFromOcr('Tiramisu\nБорщ', 'a.jpg')).toBe('Tiramisu')
  })

  it('skips quantity lines', () => {
    expect(titleFromOcr('2 ст. л. сахара\n3 шт яйца\nОмлет', 'a.jpg')).toBe('Омлет')
  })

  it('skips lines that start with a fraction', () => {
    expect(titleFromOcr('½ стакана молока\n1/2 лимона\nОмлет', 'a.jpg')).toBe('Омлет')
  })

  it('trims the line and collapses its internal whitespace', () => {
    expect(titleFromOcr('  Суп \t с   фрикадельками \r\nБорщ', 'a.jpg')).toBe('Суп с фрикадельками')
  })

  it('falls back to the file name without extension', () => {
    expect(titleFromOcr('', 'IMG_2041.jpg')).toBe('IMG_2041')
    expect(titleFromOcr('12\n—', 'pork.two.png')).toBe('pork.two')
  })

  it.each([
    ['beef-three-column', 'Говядина в соусе И3 лука-порея'],
    ['mexican-soup-boxed', 'ПО-МЕКСИКАНСКИ'],
    ['pork-two-column', 'Свинина со свитой']
  ])('picks a sensible title for the %s fixture', (name, expected) => {
    expect(titleFromOcr(ocrText(name), 'IMG_2041.jpg')).toBe(expected)
  })
})
