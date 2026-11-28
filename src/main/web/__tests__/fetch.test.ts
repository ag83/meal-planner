import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Fetcher } from '../fetch'
import { decodeHtml, downloadImage, fetchPage } from '../fetch'

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const MB = 1024 * 1024
const PAGE_URL = 'https://example.com/recipe'
const IMAGE_URL = 'https://example.com/dish.jpg'
const CP1251_WORD = [0xca, 0xe0, 0xe1, 0xe0, 0xf7, 0xea, 0xe8]

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')]

const cp1251Page = (head: string) =>
  new Uint8Array([...ascii(`<html><head>${head}</head><body>`), ...CP1251_WORD])

const respond = (body: BodyInit | null, contentType: string, init: ResponseInit = {}): Response =>
  new Response(body, { ...init, headers: { 'content-type': contentType, ...init.headers } })

const stubFetcher = (response: Response) => vi.fn<Fetcher>().mockResolvedValue(response)

const endlessBody = () => {
  const cancel = vi.fn()
  let pulls = 0
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      pulls += 1
      controller.enqueue(new Uint8Array(MB))
    },
    cancel
  })
  return { stream, cancel, pulled: () => pulls }
}

const failingBody = (error: Error): ReadableStream<Uint8Array> =>
  new ReadableStream({ pull: (controller) => controller.error(error) })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('decodeHtml', () => {
  it('uses the header charset', () => {
    const html = decodeHtml(new Uint8Array(CP1251_WORD), 'text/html; charset=windows-1251')

    expect(html).toBe('Кабачки')
  })

  it('prefers the header charset over the meta charset', () => {
    const bytes = cp1251Page('<meta charset="utf-8">')

    expect(decodeHtml(bytes, 'text/html; charset="windows-1251"')).toContain('Кабачки')
  })

  it('falls back to <meta charset>', () => {
    const bytes = cp1251Page('<meta charset="windows-1251">')

    expect(decodeHtml(bytes, 'text/html')).toContain('Кабачки')
  })

  it('falls back to http-equiv content-type meta', () => {
    const bytes = cp1251Page(
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=windows-1251">'
    )

    expect(decodeHtml(bytes, null)).toContain('Кабачки')
  })

  it('defaults to utf-8', () => {
    expect(decodeHtml(new TextEncoder().encode('<p>Кабачки</p>'), null)).toBe('<p>Кабачки</p>')
  })

  it('treats an unknown charset label as utf-8', () => {
    const bytes = new TextEncoder().encode('Кабачки')

    expect(decodeHtml(bytes, 'text/html; charset=no-such-charset')).toBe('Кабачки')
  })
})

describe('fetchPage', () => {
  it('returns the decoded page and the final url of the response', async () => {
    const response = respond(cp1251Page('<meta charset="windows-1251">'), 'Text/HTML')
    Object.defineProperty(response, 'url', { value: 'https://example.com/moved' })

    const page = await fetchPage(PAGE_URL, stubFetcher(response))

    expect(page.finalUrl).toBe('https://example.com/moved')
    expect(page.html).toContain('Кабачки')
  })

  it('falls back to the requested url when the response has none', async () => {
    const fetcher = stubFetcher(respond('<html></html>', 'application/xhtml+xml'))

    await expect(fetchPage(PAGE_URL, fetcher)).resolves.toEqual({
      html: '<html></html>',
      finalUrl: PAGE_URL
    })
  })

  it('requests the page with the browser user agent and a 20 s timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetcher = stubFetcher(respond('<html></html>', 'text/html'))

    await fetchPage(PAGE_URL, fetcher)

    expect(timeout).toHaveBeenCalledWith(20_000)
    expect(fetcher).toHaveBeenCalledWith(PAGE_URL, {
      signal: timeout.mock.results[0].value,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' }
    })
  })

  it.each([
    ['file:///C:/secret.txt', 'Only http and https links are supported'],
    ['ftp://example.com/a', 'Only http and https links are supported'],
    ['recipe', 'This is not a valid web address']
  ])('rejects %s without calling the fetcher', async (url, error) => {
    const fetcher = vi.fn<Fetcher>()

    await expect(fetchPage(url, fetcher)).rejects.toThrow(error)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('throws on non-2xx', async () => {
    const fetcher = stubFetcher(respond('missing', 'text/html', { status: 404 }))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('Page returned HTTP 404')
  })

  it('throws on non-html content-type', async () => {
    const fetcher = stubFetcher(respond('%PDF', 'application/pdf'))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('This link is not a web page')
  })

  it('throws when the response has no content-type', async () => {
    const fetcher = stubFetcher(new Response(new Uint8Array([60])))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('This link is not a web page')
  })

  it('throws when content-length exceeds 5 MB', async () => {
    const fetcher = stubFetcher(
      respond('small', 'text/html', { headers: { 'content-length': String(5 * MB + 1) } })
    )

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('Page is too large')
  })

  it('accepts a body of exactly 5 MB', async () => {
    const fetcher = stubFetcher(respond(new Uint8Array(5 * MB), 'text/html'))

    const page = await fetchPage(PAGE_URL, fetcher)

    expect(page.html).toHaveLength(5 * MB)
  })

  it('throws when body exceeds 5 MB without content-length', async () => {
    const body = endlessBody()
    const fetcher = stubFetcher(respond(body.stream, 'text/html'))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('Page is too large')
    expect(body.cancel).toHaveBeenCalled()
    expect(body.pulled()).toBeLessThanOrEqual(7)
  })

  it.each(['AbortError', 'TimeoutError'])(
    "maps an abort to 'Page took too long to load' (%s)",
    async (name) => {
      const fetcher = vi.fn<Fetcher>().mockRejectedValue(new DOMException('aborted', name))

      await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('Page took too long to load')
    }
  )

  it('maps a timeout while reading the body', async () => {
    const body = failingBody(new DOMException('aborted', 'AbortError'))
    const fetcher = stubFetcher(respond(body, 'text/html'))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('Page took too long to load')
  })

  it('does not accept a body that was cut short by the timeout', async () => {
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        deadline.abort(new DOMException('timed out', 'TimeoutError'))
        controller.close()
      }
    })

    await expect(fetchPage(PAGE_URL, stubFetcher(respond(body, 'text/html')))).rejects.toThrow(
      'Page took too long to load'
    )
  })

  it('passes other network errors through', async () => {
    const fetcher = vi.fn<Fetcher>().mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'))

    await expect(fetchPage(PAGE_URL, fetcher)).rejects.toThrow('net::ERR_INTERNET_DISCONNECTED')
  })
})

describe('downloadImage', () => {
  it('returns the bytes of an image/* response', async () => {
    const fetcher = stubFetcher(respond(new Uint8Array([1, 2, 3]), 'image/jpeg'))

    await expect(downloadImage(IMAGE_URL, fetcher)).resolves.toEqual(Buffer.from([1, 2, 3]))
  })

  it('requests the image with the browser user agent and a 20 s timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetcher = stubFetcher(respond(new Uint8Array([1]), 'image/png'))

    await downloadImage(IMAGE_URL, fetcher)

    expect(timeout).toHaveBeenCalledWith(20_000)
    expect(fetcher).toHaveBeenCalledWith(IMAGE_URL, {
      signal: timeout.mock.results[0].value,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT }
    })
  })

  it('downloadImage rejects a file: URL without calling the fetcher', async () => {
    const fetcher = vi.fn<Fetcher>()

    await expect(downloadImage('file:///C:/secret.png', fetcher)).rejects.toThrow(
      'Only http and https links are supported'
    )
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('throws on non-2xx', async () => {
    const fetcher = stubFetcher(respond('missing', 'image/jpeg', { status: 404 }))

    await expect(downloadImage(IMAGE_URL, fetcher)).rejects.toThrow('Image returned HTTP 404')
  })

  it('rejects a text/html response', async () => {
    const fetcher = stubFetcher(respond('<html></html>', 'text/html'))

    await expect(downloadImage(IMAGE_URL, fetcher)).rejects.toThrow('Link is not an image')
  })

  it('rejects when content-length exceeds 15 MB', async () => {
    const fetcher = stubFetcher(
      respond('small', 'image/jpeg', { headers: { 'content-length': String(15 * MB + 1) } })
    )

    await expect(downloadImage(IMAGE_URL, fetcher)).rejects.toThrow('Image is too large')
  })

  it('rejects bodies over 15 MB', async () => {
    const body = endlessBody()
    const fetcher = stubFetcher(respond(body.stream, 'image/jpeg'))

    await expect(downloadImage(IMAGE_URL, fetcher)).rejects.toThrow('Image is too large')
    expect(body.cancel).toHaveBeenCalled()
    expect(body.pulled()).toBeLessThanOrEqual(17)
  })

  it.each(['AbortError', 'TimeoutError'])('maps %s to a readable message', async (name) => {
    const body = failingBody(new DOMException('aborted', name))
    const fetcher = stubFetcher(respond(body, 'image/jpeg'))

    await expect(downloadImage(IMAGE_URL, fetcher)).rejects.toThrow('Image took too long to load')
  })
})
