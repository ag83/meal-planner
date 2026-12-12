import { type ChildProcess, spawn as spawnProcess } from 'child_process'
import { randomBytes } from 'crypto'
import { app } from 'electron'
import fs from 'fs'
import path from 'path'

export interface SpawnSpec {
  command: string
  args: string[]
  cwd: string
}

export interface AiServiceDeps {
  resolveSpawn: () => SpawnSpec
  spawn: (spec: SpawnSpec, env: NodeJS.ProcessEnv) => ChildProcess
  fetch: typeof fetch
  log: (line: string) => void
  startupTimeoutMs?: number
  stopGraceMs?: number
  maxFailedStarts?: number
}

export class AiServiceUnavailableError extends Error {
  constructor() {
    super('AI service unavailable')
    this.name = 'AiServiceUnavailableError'
  }
}

export class AiServiceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AiServiceError'
  }
}

export interface AiService {
  start(): Promise<void>
  post<T>(route: string, body: unknown, timeoutMs: number): Promise<T>
  stop(): Promise<void>
}

interface Running {
  port: number
  token: string
}

const READY_LINE = /^MEAL_AI_READY (\d+)$/

// Calls `onLine` per complete line; a chunk can end mid-line, including mid ready line.
const splitLines = (onLine: (line: string) => void): ((chunk: Buffer) => void) => {
  let buffer = ''
  return (chunk) => {
    buffer += chunk.toString('utf-8')
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      onLine(buffer.slice(0, end).replace(/\r$/, ''))
      buffer = buffer.slice(end + 1)
    }
  }
}

export const createAiService = (deps: AiServiceDeps): AiService => {
  const startupTimeoutMs = deps.startupTimeoutMs ?? 60_000
  const stopGraceMs = deps.stopGraceMs ?? 3_000
  const maxFailedStarts = deps.maxFailedStarts ?? 3

  let failedStarts = 0
  let child: ChildProcess | null = null
  let running: Running | null = null
  let starting: Promise<Running> | null = null
  const inFlight = new Set<AbortController>()

  const launch = (): Promise<Running> =>
    new Promise((resolve, reject) => {
      const spec = deps.resolveSpawn()
      const token = randomBytes(32).toString('hex')
      const proc = deps.spawn(spec, { ...process.env, MEAL_AI_TOKEN: token })
      child = proc
      let settled = false
      const settle = (error: Error | null, port = 0): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve({ port, token })
      }
      const timer = setTimeout(() => {
        settle(new Error(`not ready after ${startupTimeoutMs} ms`))
        proc.kill()
      }, startupTimeoutMs)

      proc.stdout?.on(
        'data',
        splitLines((line) => {
          const ready = READY_LINE.exec(line)
          if (ready && !settled) settle(null, Number(ready[1]))
          else deps.log(line)
        })
      )
      proc.stderr?.on('data', splitLines(deps.log))
      // Closing stdin of a child that has just died raises EPIPE; its exit is handled below.
      proc.stdin?.on('error', (error) => deps.log(`stdin: ${error.message}`))
      proc.on('error', (error) => settle(error))
      proc.on('exit', (code) => {
        settle(new Error(`exited with code ${code} before it was ready`))
        if (child === proc) {
          child = null
          running = null
        }
      })
    })

  const ensureRunning = (): Promise<Running> => {
    if (running) return Promise.resolve(running)
    if (failedStarts >= maxFailedStarts) return Promise.reject(new AiServiceUnavailableError())
    starting ??= (async () => {
      try {
        running = await launch()
        failedStarts = 0
        return running
      } catch (error) {
        failedStarts += 1
        deps.log(`start failed (${failedStarts}/${maxFailedStarts}): ${(error as Error).message}`)
        throw new AiServiceUnavailableError()
      } finally {
        starting = null
      }
    })()
    return starting
  }

  const post = async <T>(route: string, body: unknown, timeoutMs: number): Promise<T> => {
    const { port, token } = await ensureRunning()
    // One controller serves both the timeout and stop(), which aborts calls in flight.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    inFlight.add(controller)
    let response: Response
    try {
      response = await deps.fetch(`http://127.0.0.1:${port}${route}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
    } catch {
      throw new AiServiceUnavailableError()
    } finally {
      clearTimeout(timer)
      inFlight.delete(controller)
    }
    const payload = (await response.json().catch(() => ({}))) as { error?: unknown }
    if (!response.ok) {
      throw new AiServiceError(
        typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`
      )
    }
    return payload as T
  }

  const stop = async (): Promise<void> => {
    for (const controller of inFlight) controller.abort()
    const proc = child
    running = null
    if (!proc || proc.exitCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        proc.kill()
        resolve()
      }, stopGraceMs)
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      // Closing stdin is the service's signal to exit (see ai-service/src/meal_ai/__main__.py).
      proc.stdin?.end()
    })
  }

  return {
    start: async () => {
      await ensureRunning()
    },
    post,
    stop
  }
}

export const devSpawnSpec = (appPath: string, platform: NodeJS.Platform): SpawnSpec => {
  const cwd = path.join(appPath, 'ai-service')
  const python =
    platform === 'win32'
      ? path.join(cwd, '.venv', 'Scripts', 'python.exe')
      : path.join(cwd, '.venv', 'bin', 'python')
  return { command: python, args: ['-m', 'meal_ai'], cwd }
}

const resolveSpawn = (): SpawnSpec => {
  if (app.isPackaged) throw new Error('AI service is not bundled in this build')
  const spec = devSpawnSpec(app.getAppPath(), process.platform)
  if (!fs.existsSync(spec.command)) {
    throw new Error(
      `no Python environment at ${spec.command}; run "python -m uv sync" in ai-service/`
    )
  }
  return spec
}

export const aiService = createAiService({
  resolveSpawn,
  spawn: (spec, env) =>
    spawnProcess(spec.command, spec.args, { cwd: spec.cwd, env, windowsHide: true, stdio: 'pipe' }),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.info('[ai-service]', line)
})
