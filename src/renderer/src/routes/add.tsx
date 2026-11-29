import React, { useState } from 'react'
import { Link } from 'react-router-dom'

import type { IngestStatus } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { recipes } from '../lib/ipc'
import { type ProgressItem, useIngestStore } from '../stores/useIngestStore'

// ── Progress ────────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<IngestStatus, string> = {
  hashing: 'Hashing…',
  copying: 'Copying…',
  thumbnail: 'Thumbnail…',
  ocr: 'OCR…',
  tagging: 'Tagging…',
  fetching: 'Fetching…',
  extracting: 'Reading…',
  image: 'Image…',
  done: 'Done',
  duplicate: 'Duplicate',
  error: 'Error'
}

const STATUS_COLOR: Record<IngestStatus, string> = {
  hashing: 'text-stone-400',
  copying: 'text-stone-400',
  thumbnail: 'text-stone-400',
  ocr: 'text-amber-500',
  tagging: 'text-amber-500',
  fetching: 'text-stone-400',
  extracting: 'text-amber-500',
  image: 'text-stone-400',
  done: 'text-emerald-600',
  duplicate: 'text-sky-500',
  error: 'text-red-500'
}

const ProgressRow = ({ item }: { item: ProgressItem }): React.JSX.Element => {
  return (
    <li className="px-4 py-2">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-stone-700" title={item.source}>
          {item.label}
        </span>
        <span className={`shrink-0 text-xs font-medium ${STATUS_COLOR[item.status]}`}>
          {STATUS_LABEL[item.status]}
        </span>
        {item.recipeId && (item.status === 'done' || item.status === 'duplicate') && (
          <Link
            to={`/recipe/${item.recipeId}`}
            className="shrink-0 text-xs text-stone-500 underline underline-offset-2 hover:text-stone-800"
          >
            Open
          </Link>
        )}
      </div>
      {item.status === 'error' && item.error && (
        <p className="mt-0.5 break-words text-xs text-red-500">{item.error}</p>
      )}
    </li>
  )
}

const ProgressList = (): React.JSX.Element | null => {
  const { items, running, dismiss } = useIngestStore()
  if (!running && items.length === 0) return null

  const count = (status: IngestStatus): number => items.filter((i) => i.status === status).length
  const dupCount = count('duplicate')
  const errCount = count('error')
  const summary = `${count('done')} added${dupCount ? `, ${dupCount} dup` : ''}${errCount ? `, ${errCount} err` : ''}`

  return (
    <section>
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-stone-400">
        Progress
      </h2>
      <div className="rounded-xl border border-stone-200 bg-white">
        <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2">
          <span className="text-xs font-medium text-stone-600">
            {running ? 'Adding recipes…' : summary}
          </span>
          {!running && (
            <button
              onClick={dismiss}
              aria-label="Dismiss"
              className="text-xs text-stone-400 hover:text-stone-600"
            >
              ✕
            </button>
          )}
        </div>
        <ul className="divide-y divide-stone-100">
          {items.map((item) => (
            <ProgressRow key={item.source} item={item} />
          ))}
        </ul>
      </div>
    </section>
  )
}

// ── Add ─────────────────────────────────────────────────────────────────────

const AddScreen = (): React.JSX.Element => {
  const addFiles = useIngestStore((s) => s.addFiles)
  const addUrl = useIngestStore((s) => s.addUrl)
  const [url, setUrl] = useState('')
  const [pickError, setPickError] = useState<string | null>(null)
  const [pickNotice, setPickNotice] = useState<string | null>(null)

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    const trimmed = url.trim()
    if (!trimmed) return
    setUrl('')
    void addUrl(trimmed)
  }

  const handlePick = async (
    pick: () => Promise<string[] | null>,
    nothingFound?: string
  ): Promise<void> => {
    setPickError(null)
    setPickNotice(null)
    try {
      const picked = await pick()
      if (picked === null) return
      if (picked.length === 0 && nothingFound) {
        setPickNotice(nothingFound)
        return
      }
      await addFiles(picked)
    } catch (err) {
      setPickError(errorMessage(err))
    }
  }

  const secondaryButton =
    'rounded-lg border border-stone-200 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-100'

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 p-6">
        <form onSubmit={handleSubmit}>
          <label
            htmlFor="recipe-url"
            className="mb-3 block text-xs font-semibold uppercase tracking-wide text-stone-400"
          >
            Add from URL
          </label>
          <div className="flex gap-2">
            {/* Not type="url": the browser would reject an address typed without its scheme. */}
            <input
              id="recipe-url"
              type="text"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm text-stone-700 placeholder-stone-400 focus:outline-none focus:ring-2 focus:ring-stone-300"
            />
            <button
              type="submit"
              disabled={!url.trim()}
              className="rounded-lg bg-stone-800 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50"
            >
              Add
            </button>
          </div>
        </form>

        <div>
          <div className="flex gap-2">
            <button onClick={() => handlePick(recipes.pickFiles)} className={secondaryButton}>
              Add files
            </button>
            <button
              onClick={() =>
                handlePick(recipes.pickFolder, 'No JPG, PNG or WebP images in that folder.')
              }
              className={secondaryButton}
            >
              Add folder
            </button>
          </div>
          {pickNotice && (
            <p
              role="status"
              className="mt-3 rounded-md bg-stone-100 px-4 py-2 text-sm text-stone-600"
            >
              {pickNotice}
            </p>
          )}
          {pickError && (
            <p role="alert" className="mt-3 rounded-md bg-red-50 px-4 py-2 text-sm text-red-700">
              {pickError}
            </p>
          )}
        </div>

        <ProgressList />
      </div>
    </div>
  )
}

export default AddScreen
