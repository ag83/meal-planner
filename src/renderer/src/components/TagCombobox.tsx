import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { TagKind, TagSuggestion } from '../../../shared/types'
import { tags as tagsIpc } from '../lib/ipc'
import { Badge, tagKindTone } from './ui/badge'
import { Input } from './ui/input'

// ── Debounce ────────────────────────────────────────────────────────────────

const useDebounce = <T,>(value: T, ms: number): T => {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

// ── Kind badge ───────────────────────────────────────────────────────────────

const KIND_LABEL: Record<TagKind, string> = {
  ingredient: 'ингредиент',
  dish_type: 'блюдо',
  cuisine: 'кухня',
  user: 'моё'
}

// ── Component ────────────────────────────────────────────────────────────────

interface Props {
  selectedIds: Set<number>
  onSelect: (tag: TagSuggestion) => void
  placeholder?: string
}

export const TagCombobox = ({
  selectedIds,
  onSelect,
  placeholder = 'Поиск тегов…'
}: Props): React.JSX.Element => {
  const [query, setQuery] = useState('')
  const [suggestions, setSuggestions] = useState<TagSuggestion[]>([])
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const debouncedQuery = useDebounce(query, 100)

  useEffect(() => {
    const q = debouncedQuery.trim()
    if (!q) {
      setSuggestions([])
      setOpen(false)
      return
    }
    tagsIpc
      .suggest(q)
      .then((results) => {
        const filtered = results.filter((r) => !selectedIds.has(r.id))
        setSuggestions(filtered)
        setOpen(filtered.length > 0)
      })
      .catch(() => {
        // Stale suggestions would offer tags the current query never matched.
        setSuggestions([])
        setOpen(false)
      })
  }, [debouncedQuery, selectedIds])

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const handleSelect = useCallback(
    (tag: TagSuggestion): void => {
      onSelect(tag)
      setQuery('')
      setSuggestions([])
      setOpen(false)
      inputRef.current?.focus()
    },
    [onSelect]
  )

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <Input
        ref={inputRef}
        size="sm"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          if (e.target.value.trim()) setOpen(true)
        }}
        onFocus={() => {
          if (suggestions.length > 0) setOpen(true)
        }}
        placeholder={placeholder}
      />

      {open && suggestions.length > 0 && (
        <ul className="absolute left-0 right-0 top-full z-50 mt-1 max-h-60 overflow-y-auto bg-surface shadow-floating">
          {suggestions.map((tag) => (
            <li
              key={tag.id}
              onMouseDown={(e) => {
                e.preventDefault() // prevent input blur before click fires
                handleSelect(tag)
              }}
              className="flex cursor-pointer items-center gap-2 px-3 py-2 text-small hover:bg-surface-subtle"
            >
              <span className="flex-1 font-semibold text-ink">{tag.label}</span>
              <Badge tone={tagKindTone[tag.kind]} className="h-5 shrink-0 px-1.5 text-xs">
                {KIND_LABEL[tag.kind]}
              </Badge>
              {tag.recipeCount > 0 && (
                <span className="shrink-0 text-xs tabular-nums text-hint">{tag.recipeCount}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
