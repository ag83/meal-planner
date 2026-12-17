import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../ai/service', async () => {
  const actual = await vi.importActual<typeof import('../../ai/service')>('../../ai/service')
  return { ...actual, aiService: { start: vi.fn(), stop: vi.fn(), post: vi.fn() } }
})

import { aiService, AiServiceError, AiServiceUnavailableError } from '../../ai/service'
import { OCR_TIMEOUT_MS, runOcr } from '../client'

describe('runOcr', () => {
  beforeEach(() => {
    vi.mocked(aiService.post).mockReset()
  })

  it('posts the picture path to /ocr with the OCR timeout', async () => {
    vi.mocked(aiService.post).mockResolvedValue({ text: 'суп', blocks: [] })

    await expect(runOcr('C:/vault/pictures/a.png')).resolves.toEqual({ text: 'суп', blocks: [] })
    expect(aiService.post).toHaveBeenCalledWith(
      '/ocr',
      { path: 'C:/vault/pictures/a.png' },
      OCR_TIMEOUT_MS
    )
    expect(OCR_TIMEOUT_MS).toBe(120_000)
  })

  it('reports a service error as an OCR failure', async () => {
    vi.mocked(aiService.post).mockRejectedValue(new AiServiceError('cannot read image: bad'))

    await expect(runOcr('p')).rejects.toThrow('OCR failed: cannot read image: bad')
  })

  it('passes an unavailable service through unchanged', async () => {
    vi.mocked(aiService.post).mockRejectedValue(new AiServiceUnavailableError())

    await expect(runOcr('p')).rejects.toThrow(/^AI service unavailable$/)
  })
})
