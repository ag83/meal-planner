import { parseHTML } from 'linkedom'

const ELEMENT_NODE = 1
const TEXT_NODE = 3
const BLOCK_TAG =
  /^(address|article|aside|blockquote|br|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tr|ul)$/
const CELL_TAG = /^t[dh]$/
// Code, embedded documents and form controls hold text that is not part of the recipe.
const SKIPPED_TAG = /^(script|style|noscript|template|svg|iframe|button|select)$/

// HTML attribute names ignore case, but linkedom keeps them as written and React writes itemProp.
const lowerCaseItemAttributes = (document: Document): void => {
  for (const element of Array.from(document.querySelectorAll('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      const lower = attribute.name.toLowerCase()
      // Renamed in place because removing and re-adding walks the element's attribute list, which
      // is quadratic. Lookups then find the first of two casings, the one browsers keep.
      if (lower.startsWith('item')) (attribute as { name: string }).name = lower
    }
  }
}

export const parseDocument = (html: string): Document => {
  const { document } = parseHTML(html)
  lowerCaseItemAttributes(document)
  return document
}

const readText = (root: Node, keepNewlines: boolean): string => {
  // An explicit stack: untrusted pages can nest deeply enough to overflow a recursive walk.
  const pending: (Node | string)[] = Array.from(root.childNodes).reverse()
  let text = ''
  while (pending.length) {
    const next = pending.pop()!
    if (typeof next === 'string') {
      text += next
    } else if (next.nodeType === TEXT_NODE) {
      const content = next.textContent ?? ''
      text += keepNewlines ? content : content.replaceAll('\n', ' ')
    } else if (next.nodeType === ELEMENT_NODE) {
      const tag = (next as Element).localName
      if (SKIPPED_TAG.test(tag)) continue
      const gap = BLOCK_TAG.test(tag) ? '\n' : CELL_TAG.test(tag) ? ' ' : ''
      text += gap
      pending.push(gap)
      for (const child of Array.from(next.childNodes).reverse()) pending.push(child)
    }
  }
  return text
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}

// In markup a source newline is only wrapping; in text-only content it is the author's line break.
export const elementText = (element: Element): string =>
  readText(element, element.firstElementChild === null)

// Strings keep their newlines even beside tags. Parsed as a whole document because linkedom's
// innerHTML setter overflows on deep nesting.
export const cleanText = (s: string): string => readText(parseHTML(`<div>${s}`).document, true)
