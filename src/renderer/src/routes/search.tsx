import { useVirtualizer } from '@tanstack/react-virtual'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import type { RecipeSummary } from '../../../shared/types'
import { TagCombobox } from '../components/TagCombobox'
import { Badge, tagKindTone } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { NativeSelect } from '../components/ui/native-select'
import { recipes, vault } from '../lib/ipc'
import { useRecipesStore } from '../stores/useRecipesStore'
import { useTagFilterStore } from '../stores/useTagFilterStore'

// ── Recipe card ─────────────────────────────────────────────────────────────

const RecipeCard = ({ item }: { item: RecipeSummary }): React.JSX.Element => {
  return (
    <Link
      to={`/recipe/${item.id}`}
      className="group relative min-w-0 flex-1 overflow-hidden bg-surface text-ink shadow-raised outline-none focus-visible:shadow-focus"
    >
      {item.ext ? (
        <img
          src={`recipe-thumb://thumb/${item.id}`}
          alt={item.title ?? ''}
          draggable={false}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
        />
      ) : (
        <div className="flex h-full items-center justify-center p-3">
          <span className="line-clamp-5 break-words text-center text-body font-semibold">
            {item.title ?? 'Untitled recipe'}
          </span>
        </div>
      )}
      {item.tagCount > 0 && (
        <div className="absolute inset-x-0 bottom-0 bg-pepper/80 px-2 py-1">
          <span className="text-[13px] font-semibold tabular-nums text-white">
            {item.tagCount} {item.tagCount === 1 ? 'tag' : 'tags'}
          </span>
        </div>
      )}
    </Link>
  )
}

// ── Sort ────────────────────────────────────────────────────────────────────

type SortKey = 'newest' | 'oldest' | 'title'

const sortItems = (items: RecipeSummary[], key: SortKey): RecipeSummary[] => {
  return [...items].sort((a, b) => {
    if (key === 'newest') return b.createdAt - a.createdAt
    if (key === 'oldest') return a.createdAt - b.createdAt
    return (a.title ?? '').localeCompare(b.title ?? '', 'ru')
  })
}

// ── Search ──────────────────────────────────────────────────────────────────

const ITEM_H = 200
const GAP = 8

const Search = (): React.JSX.Element => {
  const store = useRecipesStore()
  const tagFilter = useTagFilterStore()

  const [noVault, setNoVault] = useState(false)

  useEffect(() => {
    vault.getCurrent().then((v) => {
      if (v) store.load()
      else setNoVault(true)
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Tag-filtered results
  const [filteredItems, setFilteredItems] = useState<RecipeSummary[]>([])
  const [filterLoading, setFilterLoading] = useState(false)
  const shownFilter = useRef('')

  useEffect(() => {
    if (tagFilter.selectedTags.length === 0) {
      shownFilter.current = ''
      setFilteredItems([])
      // A search still in flight is stale by now, so it will not clear the flag itself.
      setFilterLoading(false)
      return
    }
    const ids = tagFilter.selectedTags.map((t) => t.id)
    const key = `${tagFilter.mode}:${ids.join(',')}`
    // A refetch for the same tags, after the gallery changed, replaces the results in place.
    if (key !== shownFilter.current) setFilterLoading(true)
    let stale = false
    recipes
      .filterByTags(ids, tagFilter.mode)
      .catch(() => [])
      .then((found) => {
        if (stale) return
        shownFilter.current = key
        setFilteredItems(found)
        setFilterLoading(false)
      })
    return () => {
      stale = true
    }
  }, [tagFilter.selectedTags, tagFilter.mode, store.items])

  const baseItems = tagFilter.selectedTags.length > 0 ? filteredItems : store.items
  const isLoading = store.loading || filterLoading
  const ready = store.loaded || noVault

  // Sort
  const [sort, setSort] = useState<SortKey>('newest')
  const sortedItems = useMemo(() => sortItems(baseItems, sort), [baseItems, sort])

  // Virtual grid — responsive column count via ResizeObserver
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(960)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const obs = new ResizeObserver(([entry]) => {
      setContainerWidth(entry.contentRect.width)
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const cols = Math.max(2, Math.floor((containerWidth + GAP) / (180 + GAP)))
  const rowCount = Math.ceil(sortedItems.length / cols)

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ITEM_H + GAP,
    overscan: 4
  })

  const selectedIds = useMemo(
    () => new Set(tagFilter.selectedTags.map((t) => t.id)),
    [tagFilter.selectedTags]
  )

  const totalCount = tagFilter.selectedTags.length > 0 ? filteredItems.length : store.items.length

  return (
    <div className="flex h-full flex-col">
      {/* Count and sort */}
      {store.items.length > 0 && (
        <div className="flex h-11 flex-shrink-0 items-center justify-between bg-surface px-5 shadow-divider">
          <span className="text-small text-hint">
            {totalCount > 0 && `${totalCount} recipe${totalCount !== 1 ? 's' : ''}`}
          </span>
          {store.items.length > 1 && (
            <NativeSelect
              size="sm"
              aria-label="Sort recipes"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="w-auto"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="title">Title A–Z</option>
            </NativeSelect>
          )}
        </div>
      )}

      {/* Tag filter bar */}
      <div className="flex-shrink-0 bg-surface px-5 py-2 shadow-divider">
        <div className="flex items-center gap-2">
          <TagCombobox selectedIds={selectedIds} onSelect={tagFilter.addTag} />

          {tagFilter.selectedTags.length >= 2 && (
            <div className="flex flex-shrink-0 items-center shadow-edge-strong">
              {(['and', 'or'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={tagFilter.mode === mode}
                  onClick={() => tagFilter.setMode(mode)}
                  className={`h-8 cursor-pointer px-3 text-small font-semibold outline-none transition-colors focus-visible:shadow-focus ${
                    tagFilter.mode === mode
                      ? 'bg-selected text-white'
                      : 'bg-surface text-ink hover:bg-surface-subtle'
                  }`}
                >
                  {mode.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Selected tag pills */}
        {tagFilter.selectedTags.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {tagFilter.selectedTags.map((tag) => (
              <Badge key={tag.id} tone={tagKindTone[tag.kind]}>
                {tag.label}
                <button
                  type="button"
                  onClick={() => tagFilter.removeTag(tag.id)}
                  className="ml-0.5 cursor-pointer outline-none hover:opacity-70 focus-visible:shadow-focus"
                  aria-label={`Remove ${tag.label}`}
                >
                  ×
                </button>
              </Badge>
            ))}
            <Button variant="link" size="sm" onClick={tagFilter.clear}>
              Clear all
            </Button>
          </div>
        )}
      </div>

      {/* Main area */}
      <div ref={containerRef} className="relative flex-1 overflow-hidden">
        {/* Scroll container */}
        <div ref={scrollRef} className="h-full overflow-y-auto px-5 py-4">
          {/* Empty state */}
          {ready && !isLoading && sortedItems.length === 0 && store.items.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-muted">No recipes yet.</p>
              <Button asChild variant="link">
                <Link to="/add">Add recipes</Link>
              </Button>
            </div>
          )}

          {/* No results for current filter */}
          {ready && !isLoading && sortedItems.length === 0 && store.items.length > 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-muted">No recipes match the selected tags</p>
              <Button variant="link" size="sm" onClick={tagFilter.clear}>
                Clear filter
              </Button>
            </div>
          )}

          {/* Loading skeleton */}
          {isLoading && (
            <div className="flex h-40 items-center justify-center">
              <span className="text-small text-hint">Loading…</span>
            </div>
          )}

          {/* Virtualized grid */}
          {!isLoading && sortedItems.length > 0 && (
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const start = virtualRow.index * cols
                return (
                  <div
                    key={virtualRow.key}
                    style={{
                      position: 'absolute',
                      top: virtualRow.start,
                      left: 0,
                      right: 0,
                      height: ITEM_H,
                      display: 'flex',
                      gap: GAP
                    }}
                  >
                    {Array.from({ length: cols }, (_, ci) => {
                      const item = sortedItems[start + ci]
                      if (!item) {
                        return <div key={ci} style={{ flex: 1 }} />
                      }
                      return <RecipeCard key={item.id} item={item} />
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default Search
