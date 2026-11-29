import { Readability } from '@mozilla/readability'

import { fromJsonLd, fromMicrodata, type StructuredRecipe } from './structured'
import { cleanText, elementText, parseDocument } from './text'
import { isHttpUrl } from './url'

export interface ExtractedRecipe {
  title: string | null
  imageUrl: string | null
  text: string
  ingredients: string[] | null
  steps: string[] | null
  canonicalUrl: string | null
}

type Address = string | null | undefined

interface Article {
  content: Element | null
  tooComplex: boolean
}

const TITLE_SEPARATORS = [' | ', ' — ', ' – ', ' - ']
const READABILITY_OPTIONS = {
  serializer: (node: Node) => node as Element,
  // Recipe sites link each ingredient to its own page, and the default reads such a list as menu.
  linkDensityModifier: 0.1
}
// Readability's cost grows much faster than the page, and it runs on the main process. Saved recipe
// pages reach about 5000 elements and 15000 nodes, 32 levels deep.
const MAX_ELEMENTS = 30_000
const MAX_NODES = 100_000
const MAX_DEPTH = 100

const hasBody = (recipe: StructuredRecipe): boolean =>
  recipe.ingredients.length > 0 || recipe.steps.length > 0

// Microdata is consulted only when JSON-LD is absent or carries no recipe body.
const structuredRecipes = (doc: Document): StructuredRecipe[] => {
  const jsonLd = fromJsonLd(doc)
  if (jsonLd && hasBody(jsonLd)) return [jsonLd]
  return [jsonLd, fromMicrodata(doc)].filter((recipe) => recipe !== null)
}

const section = (heading: string, lines: string[]): string[] =>
  lines.length ? [[heading, ...lines].join('\n')] : []

const structuredText = ({ ingredients, steps }: StructuredRecipe): string =>
  [
    ...section(
      'Ингредиенты',
      ingredients.map((ingredient) => `• ${ingredient}`)
    ),
    ...section(
      'Приготовление',
      steps.map((step, index) => `${index + 1}. ${step}`)
    )
  ].join('\n\n')

const isTooComplex = (doc: Document): boolean => {
  const pending: { parent: ParentNode; depth: number }[] = [{ parent: doc, depth: 0 }]
  let elements = 0
  let nodes = 0
  while (pending.length) {
    const { parent, depth } = pending.pop()!
    elements += parent.children.length
    nodes += parent.childNodes.length
    if (elements > MAX_ELEMENTS || nodes > MAX_NODES || depth > MAX_DEPTH) return true
    for (const child of Array.from(parent.children)) {
      pending.push({ parent: child, depth: depth + 1 })
    }
  }
  return false
}

// HTML lets a page leave out <html> and <body>. linkedom does not add them, and Readability fails on
// content that has no <body> around it.
const parseUnderHtml = (html: string): Document => {
  const doc = parseDocument(html)
  return doc.documentElement?.localName === 'html' ? doc : parseDocument(`<html>${html}</html>`)
}

const gatherIntoBody = (doc: Document): void => {
  const root = doc.documentElement
  const body =
    Array.from(root.children).find((child) => child.localName === 'body') ??
    root.appendChild(doc.createElement('body'))
  // Nodes met before the body go to its start, later ones to its end.
  let before = body.firstChild
  for (const node of Array.from(root.childNodes)) {
    if (node === body) before = null
    else if ((node as Element).localName !== 'head') body.insertBefore(node, before)
  }
}

const readArticle = (html: string): Article => {
  // A failure here must not cost a structured recipe that only lacks an image.
  try {
    // A parse of its own because Readability rewrites the document it reads.
    const doc = parseUnderHtml(html)
    // Russian sites fence sidebars and related recipes off from Yandex with <noindex>.
    for (const fenced of Array.from(doc.querySelectorAll('noindex'))) fenced.remove()
    if (isTooComplex(doc)) return { content: null, tooComplex: true }
    gatherIntoBody(doc)
    const content = new Readability<Element>(doc, READABILITY_OPTIONS).parse()?.content ?? null
    return { content, tooComplex: false }
  } catch (error) {
    console.warn('[web] Readability failed:', error)
    return { content: null, tooComplex: false }
  }
}

const attribute = (doc: Document, selector: string, name: string): Address =>
  doc.querySelector(selector)?.getAttribute(name)

const joinLines = (text: string): string | null => text.replaceAll('\n', ' ') || null

const singleLine = (text: Address): string | null => joinLines(cleanText(text ?? ''))

const withoutSiteSuffix = (title: string): string => {
  const cut = Math.max(...TITLE_SEPARATORS.map((separator) => title.lastIndexOf(separator)))
  return cut > 0 ? title.slice(0, cut) : title
}

const headingText = (heading: Element | null): string | null =>
  heading && joinLines(elementText(heading))

const documentTitle = (doc: Document): string | null => {
  const title = singleLine(doc.querySelector('title')?.textContent)
  return title && withoutSiteSuffix(title)
}

const pageTitle = (doc: Document): string | null =>
  singleLine(attribute(doc, 'meta[property="og:title"]', 'content')) ??
  headingText(doc.querySelector('h1')) ??
  documentTitle(doc)

const resolveAddress = (address: Address, pageUrl: string): string | null => {
  const trimmed = address?.trim()
  return trimmed && URL.canParse(trimmed, pageUrl) ? new URL(trimmed, pageUrl).href : null
}

const firstImage = (addresses: Address[], pageUrl: string): string | null => {
  for (const address of addresses) {
    const url = resolveAddress(address, pageUrl)
    // A later candidate, og:image last, is worth more than an address that cannot be downloaded.
    if (url && isHttpUrl(url)) return url
  }
  return null
}

const contentImages = (content: Element | null): Address[] =>
  Array.from(content?.querySelectorAll('img[src]') ?? [], (image) => image.getAttribute('src'))

export const extractRecipe = (html: string, pageUrl: string): ExtractedRecipe => {
  const doc = parseDocument(html)
  const recipes = structuredRecipes(doc)
  const body = recipes.find(hasBody)
  const listedImage = firstImage(
    [
      ...recipes.map((recipe) => recipe.image),
      attribute(doc, 'meta[property="og:image"]', 'content')
    ],
    pageUrl
  )

  const { content, tooComplex } =
    body && listedImage ? { content: null, tooComplex: false } : readArticle(html)
  const text = body ? structuredText(body) : content && elementText(content)
  if (!text) {
    throw new Error(
      tooComplex ? 'This page is too complex to read' : 'No recipe text found on this page'
    )
  }

  return {
    title: recipes.map((recipe) => recipe.name).find(Boolean) ?? pageTitle(doc),
    imageUrl: listedImage ?? firstImage(contentImages(content), pageUrl),
    text,
    ingredients: body?.ingredients.length ? body.ingredients : null,
    steps: body?.steps.length ? body.steps : null,
    canonicalUrl: resolveAddress(attribute(doc, 'link[rel="canonical"]', 'href'), pageUrl)
  }
}
