// Stand-ins for the two objects of an Electron `net.request` exchange.
import { EventEmitter } from 'events'
import { vi } from 'vitest'

export class FakeRequest extends EventEmitter {
  setHeader = vi.fn()
  end = vi.fn()
  abort = vi.fn()
  followRedirect = vi.fn()
}

export class FakeIncoming extends EventEmitter {
  pause = vi.fn()
  resume = vi.fn()

  constructor(
    readonly statusCode = 200,
    readonly headers: Record<string, string | string[]> = {}
  ) {
    super()
  }
}
