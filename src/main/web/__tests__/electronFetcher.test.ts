import { beforeEach, describe, expect, it, vi } from 'vitest'

import { electronModule } from '../../__tests__/electronMock'
import { FakeIncoming, FakeRequest } from '../../__tests__/fakeNet'
import { electronFetcher } from '../electronFetcher'
import { fetchPage } from '../fetch'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

const PAGE_URL = 'https://example.com/recipe'
const MOVED_URL = 'https://www.example.com/moved/'
const REJECTION = 'Only http and https links are supported'

let request: FakeRequest

beforeEach(() => {
  request = new FakeRequest()
  electronModule.net.request.mockReset().mockReturnValue(request)
})

const respond = (status = 200, headers: Record<string, string | string[]> = {}): FakeIncoming => {
  const incoming = new FakeIncoming(status, headers)
  request.emit('response', incoming)
  return incoming
}

const sendBody = (incoming: FakeIncoming, text: string): void => {
  incoming.emit('data', Buffer.from(text))
  incoming.emit('end')
}

const redirect = (url: string): void => {
  request.emit('redirect', 301, 'GET', url, {})
}

const startReading = async (signal?: AbortSignal) => {
  const pending = electronFetcher(PAGE_URL, { signal })
  const incoming = respond()
  const reader = (await pending).body!.getReader()
  incoming.emit('data', Buffer.from('first'))
  await expect(reader.read()).resolves.toMatchObject({ done: false })
  return { incoming, reader }
}

describe('electronFetcher', () => {
  it('sends one request with manual redirects and the given headers', async () => {
    const pending = electronFetcher(PAGE_URL, {
      headers: { 'User-Agent': 'agent', Accept: 'text/html' }
    })
    respond()
    await pending

    expect(electronModule.net.request).toHaveBeenCalledTimes(1)
    expect(electronModule.net.request).toHaveBeenCalledWith({
      url: PAGE_URL,
      redirect: 'manual',
      credentials: 'include'
    })
    expect(request.setHeader.mock.calls).toEqual([
      ['accept', 'text/html'],
      ['user-agent', 'agent']
    ])
    expect(request.end).toHaveBeenCalledOnce()
  })

  it('resolves with the status, headers, url and body of the response', async () => {
    const pending = electronFetcher(PAGE_URL)
    const incoming = respond(404, { 'content-type': 'text/html', vary: ['a', 'b'] })
    sendBody(incoming, 'Щи')
    const response = await pending

    expect(response).toBeInstanceOf(Response)
    expect(response.status).toBe(404)
    expect(response.ok).toBe(false)
    expect(response.url).toBe(PAGE_URL)
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(response.headers.get('vary')).toBe('a, b')
    await expect(response.text()).resolves.toBe('Щи')
  })

  it('hands the body over before the response has ended', async () => {
    const { incoming, reader } = await startReading()

    incoming.emit('data', Buffer.from('second'))
    const next = await reader.read()
    incoming.emit('end')

    expect(Buffer.from(next.value!).toString()).toBe('second')
    await expect(reader.read()).resolves.toMatchObject({ done: true })
  })

  it('holds the response back while nobody reads the body', async () => {
    const pending = electronFetcher(PAGE_URL)
    const incoming = respond()
    const reader = (await pending).body!.getReader()
    await vi.waitFor(() => expect(incoming.resume).toHaveBeenCalled())
    incoming.resume.mockClear()

    incoming.emit('data', Buffer.from('unread'))

    expect(incoming.pause).toHaveBeenCalledTimes(1)
    expect(incoming.resume).not.toHaveBeenCalled()
    await reader.read()
    await vi.waitFor(() => expect(incoming.resume).toHaveBeenCalled())
  })

  it('follows redirects at once and reports the last one as the url', async () => {
    const pending = electronFetcher(PAGE_URL)

    redirect('https://example.com/step')
    expect(request.followRedirect).toHaveBeenCalledTimes(1)
    redirect(MOVED_URL)
    expect(request.followRedirect).toHaveBeenCalledTimes(2)
    respond()

    expect((await pending).url).toBe(MOVED_URL)
  })

  it.each(['file:///C:/secret.txt', 'data:text/html,hi', 'ftp://example.com/a'])(
    'refuses a redirect to %s',
    async (target) => {
      const pending = electronFetcher(PAGE_URL)

      redirect(target)

      await expect(pending).rejects.toThrow(REJECTION)
      expect(request.followRedirect).not.toHaveBeenCalled()
      expect(request.abort).toHaveBeenCalled()
    }
  )

  it.each([204, 205, 304])('gives a %i response no body', async (status) => {
    const pending = electronFetcher(PAGE_URL)
    respond(status)
    const response = await pending

    expect(response.status).toBe(status)
    expect(response.body).toBeNull()
  })

  it('rejects a status that a Response cannot carry', async () => {
    const pending = electronFetcher(PAGE_URL)

    respond(999)

    await expect(pending).rejects.toThrow(RangeError)
    expect(request.abort).toHaveBeenCalled()
  })

  it('drops a header value that Headers refuses and keeps the rest', async () => {
    const pending = electronFetcher(PAGE_URL)
    respond(200, { 'x-powered-by': 'Щи', 'content-type': 'text/html' })
    const response = await pending

    expect([...response.headers]).toEqual([['content-type', 'text/html']])
  })

  it('does not send a request for a signal that has already aborted', async () => {
    await expect(electronFetcher(PAGE_URL, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(electronModule.net.request).not.toHaveBeenCalled()
  })

  it('aborts the request when the signal fires before the response', async () => {
    const controller = new AbortController()
    const pending = electronFetcher(PAGE_URL, { signal: controller.signal })

    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(request.abort).toHaveBeenCalledOnce()
    expect(() => respond()).not.toThrow()
  })

  it('rejects with TimeoutError when a timeout signal fires', async () => {
    const pending = electronFetcher(PAGE_URL, { signal: AbortSignal.timeout(1) })

    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(request.abort).toHaveBeenCalledOnce()
  })

  it('errors the body and aborts the request when the signal fires mid-body', async () => {
    const controller = new AbortController()
    const { incoming, reader } = await startReading(controller.signal)

    controller.abort()

    await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' })
    expect(request.abort).toHaveBeenCalledOnce()
    expect(() => sendBody(incoming, 'late')).not.toThrow()
  })

  it('leaves a finished request alone when the signal fires later', async () => {
    const controller = new AbortController()
    const pending = electronFetcher(PAGE_URL, { signal: controller.signal })
    sendBody(respond(), 'done')
    const response = await pending

    controller.abort()

    expect(request.abort).not.toHaveBeenCalled()
    await expect(response.text()).resolves.toBe('done')
  })

  it('rejects with a request error', async () => {
    const pending = electronFetcher(PAGE_URL)

    request.emit('error', new Error('net::ERR_NAME_NOT_RESOLVED'))

    await expect(pending).rejects.toThrow('net::ERR_NAME_NOT_RESOLVED')
    // Electron can report one failure more than once.
    expect(() => request.emit('error', new Error('again'))).not.toThrow()
  })

  it('rejects when the request cannot be created', async () => {
    electronModule.net.request.mockImplementation(() => {
      throw new Error('bad url')
    })

    await expect(electronFetcher(PAGE_URL)).rejects.toThrow('bad url')
  })

  it.each([
    ['a request error', () => request.emit('error', new Error('net::ERR_FAILED'))],
    [
      'a response error',
      (incoming: FakeIncoming) => incoming.emit('error', new Error('net::ERR_FAILED'))
    ],
    ['an aborted response', (incoming: FakeIncoming) => incoming.emit('aborted')]
  ])('errors the body on %s', async (_case, breakOff) => {
    const { incoming, reader } = await startReading()

    breakOff(incoming)

    await expect(reader.read()).rejects.toThrow(/net::ERR_FAILED|Request aborted/)
  })

  it('aborts the request when the body is cancelled', async () => {
    const { incoming, reader } = await startReading()

    await reader.cancel()

    expect(request.abort).toHaveBeenCalledOnce()
    expect(() => sendBody(incoming, 'late')).not.toThrow()
  })

  it('gives fetchPage the address a redirect ended on', async () => {
    const pending = fetchPage(PAGE_URL, electronFetcher)

    redirect(MOVED_URL)
    sendBody(respond(200, { 'content-type': 'text/html' }), '<p>Щи</p>')

    await expect(pending).resolves.toEqual({ html: '<p>Щи</p>', finalUrl: MOVED_URL })
  })
})
