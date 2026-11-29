import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { decodeHtml } from '../fetch'

export const loadFixture = (name: string): string =>
  decodeHtml(readFileSync(join(__dirname, 'fixtures', `${name}.html`)), null)
