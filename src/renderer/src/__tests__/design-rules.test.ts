import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '..')

const ROUNDED_OR_BORDER = /(?<![\w-])(rounded|border|divide)(-[\w./[\]-]+)?(?![\w-])/g
const DEFAULT_PALETTE =
  /(?<![\w-])(?:bg|text|shadow|from|to|via|fill|stroke|accent|caret)-(?:stone|slate|gray|zinc|neutral|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black)(?:-\d{2,3})?(?![\w-])/g

const rendererSources = (): string[] =>
  (fs.readdirSync(SRC, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && !file.split(path.sep).includes('__tests__'))
    .map((file) => path.join(SRC, file))

const offences = (pattern: RegExp): string[] =>
  rendererSources().flatMap((file) =>
    [...fs.readFileSync(file, 'utf-8').matchAll(pattern)].map(
      (match) => `${path.relative(SRC, file)}: ${match[0]}`
    )
  )

describe('design rules', () => {
  it('scans the screens and components', () => {
    const files = rendererSources().map((file) =>
      path.relative(SRC, file).split(path.sep).join('/')
    )
    expect(files).toContain('routes/settings.tsx')
    expect(files).toContain('components/ui/button.tsx')
  })

  it('flags rounded, border and divide utilities', () => {
    const flagged = (text: string): string[] =>
      [...text.matchAll(ROUNDED_OR_BORDER)].map((m) => m[0])
    expect(flagged('flex rounded-lg border-b border divide-y rounded')).toEqual([
      'rounded-lg',
      'border-b',
      'border',
      'divide-y',
      'rounded'
    ])
    expect(flagged('shadow-edge bordered x-rounded text-rounded')).toEqual([])
  })

  it('uses no rounded corners, borders or dividers: edges are shadows', () => {
    expect(offences(ROUNDED_OR_BORDER)).toEqual([])
  })

  it('uses no colour outside the design tokens', () => {
    expect(offences(DEFAULT_PALETTE)).toEqual([])
  })
})
