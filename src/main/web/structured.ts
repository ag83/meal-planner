import { cleanText, elementText } from './text'

export interface StructuredRecipe {
  name: string | null
  image: string | null
  ingredients: string[]
  steps: string[]
}

type JsonObject = Record<string, unknown>

const RECIPE_ITEM_TYPE = /schema\.org\/Recipe$/i
const STEP_ITEM_TYPE = /HowToStep$/i
const STEP_LABEL = /^(шаг|step)\s*(?:[№#]\s*)?\d+\s*[.:)]?$/i
const LIST_ITEM_TAG = /^(li|p)$/
const IMAGE_ATTRIBUTES = ['src', 'content', 'href']
const TEXT_NODE = 3

const splitLines = (text: string): string[] => text.split('\n').filter(Boolean)

const stringLines = (value: unknown): string[] =>
  typeof value === 'string' ? splitLines(cleanText(value)) : []

const stringLine = (value: unknown): string => stringLines(value).join(' ')

// The recipe view numbers steps itself, so a page's own "step N" headings are noise.
const withoutStepLabels = (lines: string[]): string[] =>
  lines.filter((line) => !STEP_LABEL.test(line))

const stepString = (value: unknown): string => withoutStepLabels(stringLines(value)).join(' ')

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const tryParse = (source: string): unknown => {
  try {
    return JSON.parse(source)
  } catch {
    return undefined
  }
}

// Sites paste recipe text into JSON-LD with raw line breaks and tabs, which JSON forbids inside
// strings. Outside strings a space is as good as any other whitespace, so all of them are replaced.
const parseJson = (source: string): unknown =>
  tryParse(source) ?? tryParse(source.replace(/[\u0000-\u001f]/g, ' ')) ?? null

const findRecipe = (json: unknown): JsonObject | null => {
  if (Array.isArray(json)) {
    for (const item of json) {
      const found = findRecipe(item)
      if (found) return found
    }
    return null
  }
  if (!isObject(json)) return null
  if ([json['@type']].flat().includes('Recipe')) return json
  return findRecipe(json['@graph']) ?? findRecipe(json.mainEntity)
}

const jsonImage = (value: unknown): string | null => {
  for (const entry of [value].flat()) {
    const address = isObject(entry) ? (entry.url ?? entry.contentUrl) : entry
    // Not cleanText: HTML text rules would read a "&region=" query parameter as an entity.
    if (typeof address === 'string' && address.trim()) {
      return address.trim().replaceAll('&amp;', '&')
    }
  }
  return null
}

const jsonIngredients = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(stringLine).filter(Boolean) : stringLines(value)

const jsonSteps = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(jsonSteps)
  if (!isObject(value)) return withoutStepLabels(stringLines(value))
  if (value.itemListElement) return jsonSteps(value.itemListElement)
  const step = stepString(value.text) || stepString(value.name)
  return step ? [step] : []
}

export const fromJsonLd = (doc: Document): StructuredRecipe | null => {
  const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))
  for (const script of scripts) {
    const recipe = findRecipe(parseJson(script.textContent ?? ''))
    if (recipe) {
      return {
        name: stringLine(recipe.name) || null,
        image: jsonImage(recipe.image),
        ingredients: jsonIngredients(recipe.recipeIngredient),
        steps: jsonSteps(recipe.recipeInstructions)
      }
    }
  }
  return null
}

const itemType = (element: Element): string => element.getAttribute('itemtype')?.trim() ?? ''

const isStep = (element: Element): boolean => STEP_ITEM_TYPE.test(itemType(element))

const isInNestedScope = (
  element: Element,
  root: Element,
  ignores: (scope: Element) => boolean
): boolean => {
  for (let up = element.parentElement; up && up !== root; up = up.parentElement) {
    if (up.hasAttribute('itemscope') && !ignores(up)) return true
  }
  return false
}

const properties = (
  root: Element,
  name: string,
  ignores: (scope: Element) => boolean = () => false
): Element[] =>
  Array.from(root.querySelectorAll(`[itemprop~="${name}"]`)).filter(
    (element) => !isInNestedScope(element, root, ignores)
  )

const propertyLines = (element: Element): string[] => {
  const content = element.getAttribute('content')
  return content === null ? splitLines(elementText(element)) : stringLines(content)
}

const propertyLine = (element: Element): string => propertyLines(element).join(' ')

const attributeAddress = (element: Element): string | undefined =>
  IMAGE_ATTRIBUTES.map((name) => element.getAttribute(name)?.trim()).find(Boolean)

// An ImageObject scope carries its address in a url or contentUrl property of its own.
const imageAddress = (element: Element): string | undefined => {
  if (!element.hasAttribute('itemscope')) return attributeAddress(element)
  return Array.from(element.querySelectorAll('[itemprop~="url"], [itemprop~="contentUrl"]'))
    .map(attributeAddress)
    .find(Boolean)
}

const instructionLines = (element: Element): string[] => withoutStepLabels(propertyLines(element))

const instructionLine = (element: Element): string => instructionLines(element).join(' ')

const stepLine = (step: Element): string => {
  const texts = Array.from(step.querySelectorAll('[itemprop~="text"]'))
  return (texts.length ? texts : [step]).map(instructionLine).filter(Boolean).join(' ')
}

// Anything beside the items would be lost by reading the items alone.
const isPlainList = (element: Element): boolean =>
  element.children.length > 0 &&
  Array.from(element.children).every((child) => LIST_ITEM_TAG.test(child.localName)) &&
  !Array.from(element.childNodes).some(
    (node) => node.nodeType === TEXT_NODE && node.textContent?.trim()
  )

const instructionSteps = (element: Element): string[] => {
  const steps = [element, ...Array.from(element.querySelectorAll('[itemtype]'))].filter(isStep)
  if (steps.length) return steps.map(stepLine)
  if (isPlainList(element)) return Array.from(element.children).map(instructionLine)
  return instructionLines(element)
}

export const fromMicrodata = (doc: Document): StructuredRecipe | null => {
  const root = Array.from(doc.querySelectorAll('[itemtype]')).find((element) =>
    RECIPE_ITEM_TYPE.test(itemType(element))
  )
  if (!root) return null
  const ingredients = properties(root, 'recipeIngredient')
  return {
    name: properties(root, 'name').map(propertyLine).find(Boolean) ?? null,
    image: properties(root, 'image').map(imageAddress).find(Boolean) ?? null,
    ingredients: (ingredients.length ? ingredients : properties(root, 'ingredients'))
      .map(propertyLine)
      .filter(Boolean),
    steps: properties(root, 'recipeInstructions', isStep).flatMap(instructionSteps).filter(Boolean)
  }
}
