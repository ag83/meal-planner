import React, { useState } from 'react'
import { Link } from 'react-router-dom'

import type { IngestStatus } from '../../../shared/types'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { errorMessage } from '../lib/errors'
import { recipes } from '../lib/ipc'
import { type ProgressItem, useIngestStore } from '../stores/useIngestStore'

// ── Progress ────────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<IngestStatus, string> = {
  hashing: 'Hashing…',
  copying: 'Copying…',
  thumbnail: 'Thumbnail…',
  ocr: 'OCR…',
  cleaning: 'Cleaning…',
  tagging: 'Tagging…',
  fetching: 'Fetching…',
  extracting: 'Reading…',
  image: 'Image…',
  done: 'Done',
  duplicate: 'Duplicate',
  error: 'Error'
}

const STATUS_COLOR: Record<IngestStatus, string> = {
  hashing: 'text-hint',
  copying: 'text-hint',
  thumbnail: 'text-hint',
  ocr: 'text-saffron-800',
  cleaning: 'text-saffron-800',
  tagging: 'text-saffron-800',
  fetching: 'text-hint',
  extracting: 'text-saffron-800',
  image: 'text-hint',
  done: 'text-basil-800',
  duplicate: 'text-aubergine-600',
  error: 'text-beetroot-600'
}

const SECTION_TITLE = 'text-overline font-bold uppercase tracking-[0.08em] text-muted'

const ProgressRow = ({ item }: { item: ProgressItem }): React.JSX.Element => {
  return (
    <li className="px-4 py-2 shadow-divider">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-small text-ink" title={item.source}>
          {item.label}
        </span>
        <span className={`shrink-0 text-[13px] font-semibold ${STATUS_COLOR[item.status]}`}>
          {STATUS_LABEL[item.status]}
        </span>
        {item.recipeId && (item.status === 'done' || item.status === 'duplicate') && (
          <Button asChild variant="link" size="sm" className="shrink-0 px-0">
            <Link to={`/recipe/${item.recipeId}`}>Open</Link>
          </Button>
        )}
      </div>
      {item.status === 'error' && item.error && (
        <p className="mt-0.5 break-words text-[13px] text-beetroot-600">{item.error}</p>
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
      <h2 className={`mb-3 ${SECTION_TITLE}`}>Progress</h2>
      <Card>
        <div className="flex items-center justify-between px-4 py-2 shadow-divider">
          <span className="text-small font-semibold text-ink">
            {running ? 'Adding recipes…' : summary}
          </span>
          {!running && (
            <Button variant="ghost" size="sm" onClick={dismiss} aria-label="Dismiss">
              ✕
            </Button>
          )}
        </div>
        <ul>
          {items.map((item) => (
            <ProgressRow key={item.source} item={item} />
          ))}
        </ul>
      </Card>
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

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 p-6">
        <form onSubmit={handleSubmit}>
          <Label htmlFor="recipe-url" className={`mb-3 block ${SECTION_TITLE}`}>
            Add from URL
          </Label>
          <div className="flex gap-2">
            {/* Not type="url": the browser would reject an address typed without its scheme. */}
            <Input
              id="recipe-url"
              type="text"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              className="flex-1"
            />
            <Button type="submit" disabled={!url.trim()}>
              Add
            </Button>
          </div>
        </form>

        <div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => handlePick(recipes.pickFiles)}>
              Add files
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                handlePick(recipes.pickFolder, 'No JPG, PNG or WebP images in that folder.')
              }
            >
              Add folder
            </Button>
          </div>
          {pickNotice && (
            <Alert variant="info" role="status" className="mt-3">
              {pickNotice}
            </Alert>
          )}
          {pickError && (
            <Alert role="alert" className="mt-3">
              {pickError}
            </Alert>
          )}
        </div>

        <ProgressList />
      </div>
    </div>
  )
}

export default AddScreen
