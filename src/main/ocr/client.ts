import { aiService, AiServiceError } from '../ai/service'

export interface OcrBlock {
  label: string
  text: string
  bbox: [number, number, number, number]
}

export interface OcrResult {
  text: string
  blocks: OcrBlock[]
}

// Covers a cold start of the models plus one large photo on a slow machine.
export const OCR_TIMEOUT_MS = 120_000

export const runOcr = async (imagePath: string): Promise<OcrResult> => {
  try {
    return await aiService.post<OcrResult>('/ocr', { path: imagePath }, OCR_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof AiServiceError) throw new Error(`OCR failed: ${error.message}`)
    throw error
  }
}
