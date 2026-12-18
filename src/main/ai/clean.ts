import type { OcrBlock } from '../ocr/client'
import { aiService, AiServiceError } from './service'

export interface CleanProduct {
  name: string
  // The existing tag label the model matched, or null for a product it believes is new.
  tag: string | null
}

export interface CleanResult {
  title: string
  text: string
  products: CleanProduct[]
}

// The service retries for up to 300 s and one more call may take 60 s, so this must outlast both.
export const CLEAN_TIMEOUT_MS = 420_000

const wrap = async <T>(request: Promise<T>): Promise<T> => {
  try {
    return await request
  } catch (error) {
    if (error instanceof AiServiceError) throw new Error(`Cleaning failed: ${error.message}`)
    throw error
  }
}

export const cleanRecipe = (input: {
  text: string
  blocks?: OcrBlock[]
  ingredientTags: string[]
}): Promise<CleanResult> =>
  wrap(
    aiService.post<CleanResult>(
      '/clean',
      { text: input.text, blocks: input.blocks ?? null, ingredient_tags: input.ingredientTags },
      CLEAN_TIMEOUT_MS
    )
  )

export const findSynonyms = async (
  names: string[],
  ingredientTags: string[]
): Promise<Record<string, string | null>> => {
  const reply = await wrap(
    aiService.post<{ matches: Record<string, string | null> }>(
      '/synonyms',
      { names, ingredient_tags: ingredientTags },
      CLEAN_TIMEOUT_MS
    )
  )
  return reply.matches
}
