import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../service', async () => {
  const actual = await vi.importActual<typeof import('../service')>('../service')
  return { ...actual, aiService: { start: vi.fn(), stop: vi.fn(), post: vi.fn() } }
})

import type { OcrBlock } from '../../ocr/client'
import { CLEAN_TIMEOUT_MS, cleanRecipe, findSynonyms } from '../clean'
import { aiService, AiServiceError, AiServiceUnavailableError } from '../service'

describe('cleanRecipe', () => {
  beforeEach(() => {
    vi.mocked(aiService.post).mockReset()
  })

  it('posts text, blocks and ingredient_tags to /clean with the cleaning timeout', async () => {
    const result = { title: 'Суп', text: '- вода', products: [{ name: 'Лук', tag: 'Лук' }] }
    vi.mocked(aiService.post).mockResolvedValue(result)
    const blocks: OcrBlock[] = [{ label: 'text', text: 'вода', bbox: [0, 0, 1, 1] }]

    await expect(
      cleanRecipe({
        text: 'сырой',
        blocks,
        ingredientTags: ['Лук']
      })
    ).resolves.toEqual(result)

    expect(aiService.post).toHaveBeenCalledWith(
      '/clean',
      {
        text: 'сырой',
        blocks: [{ label: 'text', text: 'вода', bbox: [0, 0, 1, 1] }],
        ingredient_tags: ['Лук']
      },
      CLEAN_TIMEOUT_MS
    )
  })

  it('omits blocks when there are none', async () => {
    vi.mocked(aiService.post).mockResolvedValue({ title: '', text: '', products: [] })

    await cleanRecipe({ text: 'a', ingredientTags: [] })

    expect(vi.mocked(aiService.post).mock.calls[0][1]).toEqual({
      text: 'a',
      blocks: null,
      ingredient_tags: []
    })
  })

  it('wraps a service error as Cleaning failed', async () => {
    vi.mocked(aiService.post).mockRejectedValue(new AiServiceError('Gemini daily limit reached'))

    await expect(cleanRecipe({ text: 'a', ingredientTags: [] })).rejects.toThrow(
      'Cleaning failed: Gemini daily limit reached'
    )
  })

  it('passes an unavailable service through unchanged', async () => {
    vi.mocked(aiService.post).mockRejectedValue(new AiServiceUnavailableError())

    await expect(cleanRecipe({ text: 'a', ingredientTags: [] })).rejects.toThrow(
      /^AI service unavailable$/
    )
  })

  it("cleaning timeout outlasts the service's rate-limit cap", () => {
    expect(CLEAN_TIMEOUT_MS).toBeGreaterThan(300_000 + 60_000)
  })
})

describe('findSynonyms', () => {
  beforeEach(() => {
    vi.mocked(aiService.post).mockReset()
  })

  it('posts names to /synonyms and returns the matches map', async () => {
    vi.mocked(aiService.post).mockResolvedValue({ matches: { Томаты: 'Помидор', Тыква: null } })

    await expect(findSynonyms(['Томаты', 'Тыква'], ['Помидор'])).resolves.toEqual({
      Томаты: 'Помидор',
      Тыква: null
    })
    expect(aiService.post).toHaveBeenCalledWith(
      '/synonyms',
      { names: ['Томаты', 'Тыква'], ingredient_tags: ['Помидор'] },
      CLEAN_TIMEOUT_MS
    )
  })

  it('wraps a service error as Cleaning failed', async () => {
    vi.mocked(aiService.post).mockRejectedValue(new AiServiceError('down'))

    await expect(findSynonyms(['a'], [])).rejects.toThrow('Cleaning failed: down')
  })
})
