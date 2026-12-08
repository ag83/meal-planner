import { create } from 'zustand'

import type { IngestProgress, IngestStatus } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { recipes } from '../lib/ipc'
import { useRecipesStore } from './useRecipesStore'

export type ProgressItem = IngestProgress & { label: string }

interface IngestState {
  items: ProgressItem[]
  running: boolean
  inFlight: number
  subscribed: boolean
  // Settles when the last photo batch handed in so far has finished.
  fileQueue: Promise<void>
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
  // The query stays: on sites such as russianfood only ?rid= tells two recipes apart.
  const address = source.replace(/^https?:\/\//i, '').split('#')[0]
  const queryAt = address.includes('?') ? address.indexOf('?') : address.length
  const hostAndPath = address.slice(0, queryAt).replace(/(?<!\/)\/+$/, '')
  return decoded(hostAndPath + address.slice(queryAt)) || source
}

export const useIngestStore = create<IngestState>((set, get) => {
  const upsert = (progress: IngestProgress): void =>
    set(({ items }) => {
      const item = { ...progress, label: labelFor(progress.source) }
      return items.some((x) => x.source === item.source)
        ? { items: items.map((x) => (x.source === item.source ? item : x)) }
        : { items: [...items, item] }
    })

  // Resolves either way: a rejected call becomes error rows.
  const attempt = async (sources: string[], call: () => Promise<void>): Promise<void> => {
    const earlier = new Set(get().items)
    try {
      await call()
    } catch (error) {
      const message = errorMessage(error)
      for (const source of sources) {
        const row = get().items.find((x) => x.source === source)
        // A row left over from an earlier add says nothing about how this one ended.
        if (!row || earlier.has(row) || !FINISHED.has(row.status)) {
          upsert({ source, status: 'error', error: message })
        }
      }
    }
  }

  // An add counts as running from the moment it is asked for, queued or not.
  const track = async (add: () => Promise<void>): Promise<void> => {
    // Never unsubscribed: progress has to be recorded while the Add screen is closed.
    if (!get().subscribed) {
      recipes.onProgress(upsert)
      set({ subscribed: true })
    }
    set(({ inFlight }) => ({ inFlight: inFlight + 1, running: true }))
    try {
      await add()
    } finally {
      set(({ inFlight }) => ({ inFlight: inFlight - 1, running: inFlight > 1 }))
    }
    await useRecipesStore.getState().load()
  }

  // Batches take turns: overlapping ones would work on the same photos at once and overwrite each
  // other's rows.
  const enqueue = (batch: () => Promise<void>): Promise<void> => {
    const turn = get().fileQueue.then(batch)
    set({ fileQueue: turn })
    return turn
  }

  return {
    items: [],
    running: false,
    inFlight: 0,
    subscribed: false,
    fileQueue: Promise.resolve(),
    addFiles: async (paths) => {
      if (paths.length === 0) return
      await track(() => enqueue(() => attempt(paths, () => recipes.ingest(paths))))
    },
    addUrl: (url) => track(() => attempt([url], () => recipes.addFromUrl(url))),
    dismiss: () => set({ items: [] })
  }
})
