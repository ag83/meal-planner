import { create } from 'zustand'

import type { IngestProgress, IngestStatus } from '../../../shared/types'
import { recipes } from '../lib/ipc'
import { useRecipesStore } from './useRecipesStore'

export type ProgressItem = IngestProgress & { label: string }

interface IngestState {
  items: ProgressItem[]
  running: boolean
  inFlight: number
  subscribed: boolean
  addFiles(paths: string[]): Promise<void>
  addUrl(url: string): Promise<void>
  dismiss(): void
}

const FINISHED: ReadonlySet<IngestStatus> = new Set(['done', 'duplicate', 'error'])

// Pickers return absolute paths; anything else is a url, with or without its scheme.
const ABSOLUTE_PATH = /^([a-z]:)?[\\/]/i

const decoded = (text: string): string => {
  try {
    return decodeURI(text)
  } catch {
    // Percent-encoded windows-1251 is not valid UTF-8.
    return text
  }
}

const labelFor = (source: string): string => {
  if (ABSOLUTE_PATH.test(source)) return source.split(/[/\\]/).pop() || source
  const hostAndPath = source
    .replace(/^https?:\/\//i, '')
    .split(/[?#]/)[0]
    .replace(/(?<!\/)\/+$/, '')
  return decoded(hostAndPath) || source
}

export const useIngestStore = create<IngestState>((set, get) => {
  const upsert = (progress: IngestProgress): void =>
    set(({ items }) => {
      const item = { ...progress, label: labelFor(progress.source) }
      return items.some((x) => x.source === item.source)
        ? { items: items.map((x) => (x.source === item.source ? item : x)) }
        : { items: [...items, item] }
    })

  const run = async (sources: string[], add: () => Promise<void>): Promise<void> => {
    // Never unsubscribed: progress has to be recorded while the Add screen is closed.
    if (!get().subscribed) {
      recipes.onProgress(upsert)
      set({ subscribed: true })
    }
    const earlier = new Set(get().items)
    set(({ inFlight }) => ({ inFlight: inFlight + 1, running: true }))
    try {
      await add()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      for (const source of sources) {
        const row = get().items.find((x) => x.source === source)
        // A row left over from an earlier add says nothing about how this one ended.
        if (!row || earlier.has(row) || !FINISHED.has(row.status)) {
          upsert({ source, status: 'error', error: message })
        }
      }
    } finally {
      set(({ inFlight }) => ({ inFlight: inFlight - 1, running: inFlight > 1 }))
    }
    await useRecipesStore.getState().load()
  }

  return {
    items: [],
    running: false,
    inFlight: 0,
    subscribed: false,
    addFiles: async (paths) => {
      if (paths.length > 0) await run(paths, () => recipes.ingest(paths))
    },
    addUrl: (url) => run([url], () => recipes.addFromUrl(url)),
    dismiss: () => set({ items: [] })
  }
})
