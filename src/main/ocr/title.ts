import path from 'path'

const CYRILLIC_OR_LATIN_LETTER = /(?=\p{L})[\p{Script=Cyrillic}\p{Script=Latin}]/gu
// Ingredient and step lines open with an amount, which may be a vulgar fraction such as ½.
const STARTS_WITH_NUMBER = /^\p{N}/u
const MIN_LETTERS = 3
const MIN_LETTER_SHARE = 0.6
const MAX_LENGTH = 80

const readsLikeTitle = (line: string): boolean => {
  if (line.length > MAX_LENGTH || STARTS_WITH_NUMBER.test(line)) return false
  const letters = line.match(CYRILLIC_OR_LATIN_LETTER)?.length ?? 0
  const visible = line.replace(/\s/g, '').length
  return letters >= MIN_LETTERS && letters >= visible * MIN_LETTER_SHARE
}

export const titleFromOcr = (text: string, fileName: string): string => {
  const title = text
    .split('\n')
    .map((line) => line.trim())
    .find(readsLikeTitle)
  return title?.replace(/\s+/g, ' ') ?? path.parse(fileName).name
}
