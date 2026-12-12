import type { ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

import type { AiServiceDeps, SpawnSpec } from '../service'
import {
  AiServiceError,
  AiServiceUnavailableError,
  createAiService,
  devSpawnSpec
} from '../service'

class FakeStdin extends EventEmitter {
  end = vi.fn()
}

class FakeChild extends EventEmitter {
  stdin = new FakeStdin()
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  exitCode: number | null = null
  kill = vi.fn(() => {
    this.exit(null)
    return true
  })

  say(text: string): void {
    this.stdout.emit('data', Buffer.from(text))
  }

  exit(code: number | null): void {
    if (this.exitCode !== null) return
    this.exitCode = code ?? 1
    this.emit('exit', code)
  }
}

const SPEC: SpawnSpec = { command: 'python', args: ['-m', 'meal_ai'], cwd: '/svc' }

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })

const setup = (overrides: Partial<AiServiceDeps> = {}) => {
  const children: FakeChild[] = []
  const envs: NodeJS.ProcessEnv[] = []
  const spawn = vi.fn((_spec: SpawnSpec, env: NodeJS.ProcessEnv) => {
    const child = new FakeChild()
    children.push(child)
    envs.push(env)
    return child as unknown as ChildProcess
  })
  const fetch = vi.fn(async () => ok({ text: 'суп' }))
  const service = createAiService({
    resolveSpawn: () => SPEC,
    spawn,
    fetch: fetch as unknown as typeof globalThis.fetch,
    log: () => undefined,
    ...overrides
  })
  return { service, spawn, fetch, children, envs }
}

// Lets the service attach its listeners to a child spawned by a call just made.
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
})

describe('createAiService', () => {
  it('request before ready resolves after the ready line', async () => {
    const { service, children } = setup()
    const result = service.post('/ocr', { path: 'p' }, 1000)
    await tick()
    children[0].say('MEAL_AI_READY 5123\n')
    await expect(result).resolves.toEqual({ text: 'суп' })
  })

  it('ready line split across chunks is recognised', async () => {
    const { service, children, fetch } = setup()
    const result = service.post('/ocr', {}, 1000)
    await tick()
    children[0].say('loading models\nMEAL_AI_RE')
    children[0].say('ADY 6001\r\n')
    await result
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('http://127.0.0.1:6001/ocr')
  })

  it('sends bearer token and json body to the ready port', async () => {
    const { service, children, fetch, envs } = setup()
    const result = service.post('/ocr', { path: 'C:/v/p.png' }, 1000)
    await tick()
    children[0].say('MEAL_AI_READY 7000\n')
    await result
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:7000/ocr')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ path: 'C:/v/p.png' })
    const token = envs[0].MEAL_AI_TOKEN as string
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`)
  })

  it('token differs between starts', async () => {
    const { service, children, envs } = setup()
    const first = service.start()
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await first
    children[0].exit(0)
    const second = service.start()
    await tick()
    children[1].say('MEAL_AI_READY 2\n')
    await second
    expect(envs[0].MEAL_AI_TOKEN).not.toBe(envs[1].MEAL_AI_TOKEN)
  })

  it('spawn error rejects with unavailable', async () => {
    const { service, children } = setup()
    const result = service.post('/ocr', {}, 1000)
    await tick()
    children[0].emit('error', new Error('spawn python ENOENT'))
    await expect(result).rejects.toBeInstanceOf(AiServiceUnavailableError)
    await expect(result).rejects.toThrow('AI service unavailable')
  })

  it('exit before ready rejects with unavailable', async () => {
    const { service, children } = setup()
    const result = service.start()
    await tick()
    children[0].exit(1)
    await expect(result).rejects.toBeInstanceOf(AiServiceUnavailableError)
  })

  it('startup timeout kills the child and rejects', async () => {
    vi.useFakeTimers()
    const { service, children } = setup({ startupTimeoutMs: 5000 })
    const result = service.start()
    const assertion = expect(result).rejects.toBeInstanceOf(AiServiceUnavailableError)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion
    expect(children[0].kill).toHaveBeenCalled()
  })

  it('gives up after 3 failed starts and stops spawning', async () => {
    const { service, spawn, children } = setup()
    for (let i = 0; i < 3; i++) {
      const attempt = service.start()
      await tick()
      children[i].exit(1)
      await expect(attempt).rejects.toBeInstanceOf(AiServiceUnavailableError)
    }
    await expect(service.post('/ocr', {}, 1000)).rejects.toBeInstanceOf(AiServiceUnavailableError)
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  it('successful start resets the failure count', async () => {
    const { service, spawn, children } = setup()
    for (let i = 0; i < 2; i++) {
      const attempt = service.start()
      await tick()
      children[i].exit(1)
      await attempt.catch(() => undefined)
    }
    const good = service.start()
    await tick()
    children[2].say('MEAL_AI_READY 9\n')
    await good
    children[2].exit(1)
    for (let i = 3; i < 5; i++) {
      const attempt = service.start()
      await tick()
      children[i].exit(1)
      await attempt.catch(() => undefined)
    }
    const fifth = service.start()
    await tick()
    expect(spawn).toHaveBeenCalledTimes(6)
    children[5].say('MEAL_AI_READY 10\n')
    await expect(fifth).resolves.toBeUndefined()
  })

  it('exit after ready restarts on the next call', async () => {
    const { service, spawn, children } = setup()
    const first = service.start()
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await first
    children[0].exit(1)
    const next = service.post('/ocr', {}, 1000)
    await tick()
    expect(spawn).toHaveBeenCalledTimes(2)
    children[1].say('MEAL_AI_READY 2\n')
    await expect(next).resolves.toEqual({ text: 'суп' })
  })

  it('non-2xx rejects with AiServiceError carrying body.error', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'cannot read image: bad' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
    )
    const { service, children } = setup({ fetch: fetch as unknown as typeof globalThis.fetch })
    const result = service.post('/ocr', {}, 1000)
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await expect(result).rejects.toBeInstanceOf(AiServiceError)
    await expect(result).rejects.toThrow('cannot read image: bad')
  })

  it('fetch failure rejects with unavailable', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    const { service, children } = setup({ fetch: fetch as unknown as typeof globalThis.fetch })
    const result = service.post('/ocr', {}, 1000)
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await expect(result).rejects.toBeInstanceOf(AiServiceUnavailableError)
  })

  it('stop rejects a pending request and kills after grace', async () => {
    const fetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    const { service, children } = setup({
      fetch: fetch as unknown as typeof globalThis.fetch,
      stopGraceMs: 50
    })
    const result = service.post('/ocr', {}, 60_000)
    const assertion = expect(result).rejects.toBeInstanceOf(AiServiceUnavailableError)
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await tick()
    await service.stop()
    await assertion
    expect(children[0].stdin.end).toHaveBeenCalled()
    expect(children[0].kill).toHaveBeenCalled()
  })

  it('stop does not kill a child that exits within grace', async () => {
    const { service, children } = setup({ stopGraceMs: 1000 })
    const started = service.start()
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await started
    children[0].stdin.end.mockImplementation(() => children[0].exit(0))
    await service.stop()
    expect(children[0].kill).not.toHaveBeenCalled()
  })

  // The child can die between the exitCode check and the write; Node then reports EPIPE on the
  // pipe, which would be an uncaught exception in main without a listener.
  it('stop survives a broken stdin pipe', async () => {
    const { service, children } = setup({ stopGraceMs: 10 })
    const started = service.start()
    await tick()
    children[0].say('MEAL_AI_READY 1\n')
    await started
    children[0].stdin.end.mockImplementation(() => {
      children[0].stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    })
    await expect(service.stop()).resolves.toBeUndefined()
  })

  it('resolveSpawn throwing counts as a failed start', async () => {
    const { service, spawn } = setup({
      resolveSpawn: () => {
        throw new Error('AI service is not bundled in this build')
      }
    })
    for (let i = 0; i < 3; i++) {
      await expect(service.start()).rejects.toBeInstanceOf(AiServiceUnavailableError)
    }
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('devSpawnSpec', () => {
  it('picks Scripts/python.exe on win32 and bin/python elsewhere', () => {
    const win = devSpawnSpec('/repo', 'win32')
    expect(win.command.replace(/\\/g, '/')).toBe('/repo/ai-service/.venv/Scripts/python.exe')
    expect(win.args).toEqual(['-m', 'meal_ai'])
    expect(win.cwd.replace(/\\/g, '/')).toBe('/repo/ai-service')
    expect(devSpawnSpec('/repo', 'darwin').command.replace(/\\/g, '/')).toBe(
      '/repo/ai-service/.venv/bin/python'
    )
  })
})
