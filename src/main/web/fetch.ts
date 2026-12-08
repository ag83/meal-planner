import { parseHttpUrl } from './url'

const TIMEOUT_MS = 20_000
const MAX_PAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const HTML_TYPES = ['text/html', 'application/xhtml+xml']
const META_SNIFF_BYTES = 4096
const HEADER_CHARSET = /charset\s*=\s*["']?\s*([\w:.-]+)/i
const META_CHARSET = /<meta\s[^>]*?charset\s*=\s*["']?\s*([\w:.-]+)/i

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export interface FetchedPage {
  html: string
  finalUrl: string
}

interface Download {
  url: string
  fetcher: Fetcher
  headers: Record<string, string>
  maxBytes: number
  tooLarge: string
  timedOut: string
  validate: (response: Response) => void
}

const mimeType = (response: Response): string =>
  (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')

const readCapped = async (
  response: Response,
  maxBytes: number,
  tooLarge: string
): Promise<Buffer> => {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error(tooLarge)
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      // A failed cancel must not replace the size error.
      reader.cancel().catch(() => undefined)
      throw new Error(tooLarge)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

const download = async ({
  url,
  fetcher,
  headers,
  maxBytes,
  tooLarge,
  timedOut,
  validate
}: Download): Promise<{ response: Response; body: Buffer }> => {
  // net.fetch also reads file: URLs, and image URLs come from untrusted pages.
  parseHttpUrl(url)
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  try {
    const response = await fetcher(url, {
      signal,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, ...headers }
    })
    validate(response)
    const body = await readCapped(response, maxBytes, tooLarge)
    // An aborted stream may end cleanly, leaving a truncated body.
    signal.throwIfAborted()
    return { response, body }
  } catch (error) {
    throw isTimeout(error) ? new Error(timedOut) : error
  }
}

const createDecoder = (label: string): InstanceType<typeof TextDecoder> => {
  try {
    return new TextDecoder(label)
  } catch {
    return new TextDecoder()
  }
}

export const decodeHtml = (bytes: Uint8Array, contentType: string | null): string => {
  const head = Buffer.from(bytes.subarray(0, META_SNIFF_BYTES)).toString('latin1')
  const label = contentType?.match(HEADER_CHARSET)?.[1] ?? head.match(META_CHARSET)?.[1] ?? 'utf-8'
  return createDecoder(label).decode(bytes)
}

export const fetchPage = async (url: string, fetcher: Fetcher): Promise<FetchedPage> => {
  const { response, body } = await download({
    url,
    fetcher,
    headers: { Accept: HTML_TYPES.join(',') },
    maxBytes: MAX_PAGE_BYTES,
    tooLarge: 'Page is too large',
    timedOut: 'Page took too long to load',
    validate: (response) => {
      if (!response.ok) throw new Error(`Page returned HTTP ${response.status}`)
      if (!HTML_TYPES.includes(mimeType(response))) throw new Error('This link is not a web page')
    }
  })
  return {
    html: decodeHtml(body, response.headers.get('content-type')),
    finalUrl: response.url || url
  }
}

export const downloadImage = async (url: string, fetcher: Fetcher): Promise<Buffer> => {
  const { body } = await download({
    url,
    fetcher,
    headers: {},
    maxBytes: MAX_IMAGE_BYTES,
    tooLarge: 'Image is too large',
    timedOut: 'Image took too long to load',
    validate: (response) => {
      if (!response.ok) throw new Error(`Image returned HTTP ${response.status}`)
      if (!mimeType(response).startsWith('image/')) throw new Error('Link is not an image')
    }
  })
  return body
}
