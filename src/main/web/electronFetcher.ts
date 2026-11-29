import { type IncomingMessage, net } from 'electron'
import type { Readable } from 'stream'

import type { Fetcher } from './fetch'
import { isHttpUrl } from './url'

const NULL_BODY_STATUSES = new Set([204, 205, 304])

const toHeaders = (raw: IncomingMessage['headers']): Headers => {
  const headers = new Headers()
  for (const [name, values] of Object.entries(raw)) {
    for (const value of [values].flat()) {
      try {
        headers.append(name, value)
      } catch {
        // Servers send values that Headers refuses, such as Cyrillic; one must not lose the page.
      }
    }
  }
  return headers
}

// Built on net.request because the Response of net.fetch carries a wrong url (see "Limitations" in
// electron.d.ts), and duplicate recipes are found by the address a redirect ends on. GET only.
export const electronFetcher: Fetcher = (url, init) =>
  new Promise((resolve, reject) => {
    const signal = init?.signal
    signal?.throwIfAborted()
    // The same cookie handling as net.fetch: some sites redirect until their cookie comes back.
    const request = net.request({ url, redirect: 'manual', credentials: 'include' })
    let finalUrl = new URL(url).href
    let body: ReadableStreamDefaultController<Uint8Array> | undefined
    let settled = false

    const settle = (): void => {
      settled = true
      signal?.removeEventListener('abort', onAbort)
    }
    // Rejects before the response and breaks the body after it; the unused one is a no-op.
    const fail = (error: unknown): void => {
      if (settled) return
      settle()
      reject(error)
      body?.error(error)
      request.abort()
    }
    const onAbort = (): void => fail(signal?.reason)

    const streamBody = (incoming: IncomingMessage): ReadableStream<Uint8Array> => {
      // Electron's types leave out that IncomingMessage is a Node Readable.
      const source = incoming as unknown as Readable
      return new ReadableStream({
        start: (controller) => {
          body = controller
          incoming.on('data', (chunk) => {
            if (settled) return
            controller.enqueue(chunk)
            // An unread body, as on a rejected page, must not pile up in memory.
            if (controller.desiredSize! <= 0) source.pause()
          })
          incoming.on('end', () => {
            if (settled) return
            settle()
            controller.close()
          })
        },
        pull: () => {
          source.resume()
        },
        cancel: () => {
          settle()
          request.abort()
        }
      })
    }

    new Headers(init?.headers).forEach((value, name) => request.setHeader(name, value))
    request.on('redirect', (_status, _method, redirectUrl) => {
      if (!isHttpUrl(redirectUrl)) {
        fail(new Error('Only http and https links are supported'))
        return
      }
      finalUrl = redirectUrl
      // Electron cancels the request unless this is called before the listener returns.
      request.followRedirect()
    })
    request.on('error', fail)
    request.on('response', (incoming) => {
      incoming.on('error', fail)
      incoming.on('aborted', () => fail(new Error('Request aborted')))
      if (settled) return
      try {
        const empty = NULL_BODY_STATUSES.has(incoming.statusCode)
        const response = new Response(empty ? null : streamBody(incoming), {
          status: incoming.statusCode,
          headers: toHeaders(incoming.headers)
        })
        Object.defineProperty(response, 'url', { value: finalUrl })
        if (empty) settle()
        resolve(response)
      } catch (error) {
        // A throw out of this listener would be an uncaught exception in the main process.
        fail(error)
      }
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    request.end()
  })
