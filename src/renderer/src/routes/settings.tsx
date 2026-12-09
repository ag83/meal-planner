import { ChevronDown, ChevronUp, X } from 'lucide-react'
import React, { useCallback, useEffect, useState } from 'react'

import type { TagAlias, TagKind, TagWithAliases } from '../../../shared/types'
import { Alert } from '../components/ui/alert'
import { Badge, tagKindTone } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { NativeSelect } from '../components/ui/native-select'
import { errorMessage } from '../lib/errors'
import { tags, vault } from '../lib/ipc'
import { useIngestStore } from '../stores/useIngestStore'
import { useTagFilterStore } from '../stores/useTagFilterStore'

// ── Kind labels ───────────────────────────────────────────────────────────────

const KIND_LABEL: Record<TagKind, string> = {
  ingredient: 'Ingredient',
  dish_type: 'Dish type',
  cuisine: 'Cuisine',
  user: 'Custom'
}

const KIND_ORDER: TagKind[] = ['ingredient', 'dish_type', 'cuisine', 'user']

const SECTION_TITLE = 'text-overline font-bold uppercase tracking-[0.08em] text-muted'

const iconProps = {
  size: 16,
  strokeLinecap: 'square',
  strokeLinejoin: 'miter',
  'aria-hidden': true
} as const

// ── Alias row ─────────────────────────────────────────────────────────────────

const AliasItem = ({
  alias,
  onRemove
}: {
  alias: TagAlias
  onRemove: (id: number) => void
}): React.JSX.Element => {
  return (
    <li className="flex items-center justify-between">
      <span
        className={`font-mono text-[13px] ${alias.disabled ? 'text-hint line-through' : 'text-muted'}`}
      >
        {alias.lemma}
        {alias.isPrimary && <span className="ml-1 text-hint">(primary)</span>}
        {alias.source === 'user' && !alias.isPrimary && (
          <span className="ml-1 text-aubergine-600">(custom)</span>
        )}
      </span>
      {!alias.isPrimary && !alias.disabled && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onRemove(alias.id)}
          className="ml-2 px-2"
          title="Remove alias"
          aria-label="Remove alias"
        >
          <X {...iconProps} />
        </Button>
      )}
    </li>
  )
}

// ── Tag row ───────────────────────────────────────────────────────────────────

const TagRow = ({
  tag,
  onUpdated,
  onDeleted
}: {
  tag: TagWithAliases
  onUpdated: (updated: TagWithAliases) => void
  onDeleted: (id: number) => void
}): React.JSX.Element => {
  const [expanded, setExpanded] = useState(false)
  const [addingAlias, setAddingAlias] = useState(false)
  const [aliasInput, setAliasInput] = useState('')
  const [aliasError, setAliasError] = useState('')
  const [editingLabel, setEditingLabel] = useState(false)
  const [labelInput, setLabelInput] = useState(tag.label)

  const handleToggleDisable = useCallback(async () => {
    await tags.update(tag.id, { disabled: !tag.disabled })
    onUpdated({ ...tag, disabled: !tag.disabled })
  }, [tag, onUpdated])

  const handleDelete = useCallback(async () => {
    await tags.delete(tag.id)
    onDeleted(tag.id)
  }, [tag.id, onDeleted])

  const handleLabelSave = useCallback(async () => {
    if (!labelInput.trim() || labelInput.trim() === tag.label) {
      setLabelInput(tag.label)
      setEditingLabel(false)
      return
    }
    await tags.update(tag.id, { label: labelInput.trim() })
    onUpdated({ ...tag, label: labelInput.trim() })
    setEditingLabel(false)
  }, [tag, labelInput, onUpdated])

  const handleAddAlias = useCallback(async () => {
    const surface = aliasInput.trim()
    if (!surface) return
    setAliasError('')
    try {
      await tags.addAlias(tag.id, surface)
      const updated = await tags.list()
      const found = updated.find((t) => t.id === tag.id)
      if (found) onUpdated(found)
      setAliasInput('')
      setAddingAlias(false)
    } catch (err) {
      setAliasError((err as Error).message)
    }
  }, [tag.id, aliasInput, onUpdated])

  const handleRemoveAlias = useCallback(
    async (aliasId: number) => {
      await tags.removeAlias(aliasId)
      onUpdated({ ...tag, aliases: tag.aliases.filter((a) => a.id !== aliasId) })
    },
    [tag, onUpdated]
  )

  return (
    <div className={`shadow-divider last:shadow-none ${tag.disabled ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-subtle">
        {/* Label */}
        {editingLabel ? (
          <Input
            size="sm"
            autoFocus
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            onBlur={handleLabelSave}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleLabelSave()
              if (e.key === 'Escape') {
                setLabelInput(tag.label)
                setEditingLabel(false)
              }
            }}
            className="flex-1"
          />
        ) : (
          <span
            className="flex-1 cursor-pointer text-small font-semibold text-ink hover:text-muted"
            onDoubleClick={() => setEditingLabel(true)}
            title="Double-click to edit"
          >
            {tag.label}
          </span>
        )}

        {/* Kind badge */}
        <Badge tone={tagKindTone[tag.kind as TagKind]} className="h-5 px-2 text-xs">
          {KIND_LABEL[tag.kind as TagKind]}
        </Badge>

        {/* Recipe count */}
        <span className="w-8 text-right text-xs tabular-nums text-hint">{tag.recipeCount}</span>

        {/* Expand toggle */}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setExpanded((v) => !v)}
          className="px-2"
          title="Show aliases"
          aria-label="Show aliases"
          aria-expanded={expanded}
        >
          {expanded ? <ChevronUp {...iconProps} /> : <ChevronDown {...iconProps} />}
        </Button>

        {/* Disable / enable */}
        <Button
          variant="ghost"
          size="sm"
          onClick={handleToggleDisable}
          className={tag.disabled ? 'text-basil-800' : undefined}
          title={tag.disabled ? 'Enable' : 'Disable'}
        >
          {tag.disabled ? 'Enable' : 'Disable'}
        </Button>

        {/* Delete (user tags only) */}
        {tag.source === 'user' && (
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            className="text-beetroot-600 hover:text-beetroot-800"
            title="Delete tag"
          >
            Delete
          </Button>
        )}
      </div>

      {/* Aliases panel */}
      {expanded && (
        <div className="bg-bg px-6 py-2 shadow-divider">
          <ul className="mb-2 space-y-0.5">
            {tag.aliases.map((a) => (
              <AliasItem key={a.id} alias={a} onRemove={handleRemoveAlias} />
            ))}
          </ul>

          {addingAlias ? (
            <div className="flex items-center gap-2">
              <Input
                size="sm"
                autoFocus
                value={aliasInput}
                onChange={(e) => {
                  setAliasInput(e.target.value)
                  setAliasError('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddAlias()
                  if (e.key === 'Escape') {
                    setAddingAlias(false)
                    setAliasInput('')
                    setAliasError('')
                  }
                }}
                placeholder="e.g. томат"
                className="flex-1"
              />
              <Button size="sm" onClick={handleAddAlias}>
                Add
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setAddingAlias(false)
                  setAliasInput('')
                  setAliasError('')
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button variant="link" size="sm" onClick={() => setAddingAlias(true)} className="px-0">
              + Add alias
            </Button>
          )}

          {aliasError && (
            <p className="mt-1 text-[13px] font-semibold text-beetroot-600">{aliasError}</p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Add tag form ──────────────────────────────────────────────────────────────

const AddTagForm = ({
  onCreated
}: {
  onCreated: (tag: TagWithAliases) => void
}): React.JSX.Element => {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<TagKind>('ingredient')
  const [aliasInput, setAliasInput] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSubmit = useCallback(async () => {
    if (!label.trim()) {
      setError('Label is required')
      return
    }
    setSaving(true)
    setError('')
    try {
      const aliases = aliasInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const id = await tags.create({ label: label.trim(), kind, aliases })
      const allTags = await tags.list()
      const created = allTags.find((t) => t.id === id)
      if (created) onCreated(created)
      setLabel('')
      setAliasInput('')
      setOpen(false)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }, [label, kind, aliasInput, onCreated])

  if (!open) {
    return (
      <Button variant="link" onClick={() => setOpen(true)} className="mt-3 px-0">
        + Add new tag
      </Button>
    )
  }

  return (
    <Card className="mt-3 p-4">
      <p className={`mb-3 ${SECTION_TITLE}`}>New tag</p>
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input
            autoFocus
            aria-invalid={error ? true : undefined}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value)
              setError('')
            }}
            placeholder="Label (e.g. Авокадо)"
            className="flex-1"
          />
          <NativeSelect
            aria-label="Kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as TagKind)}
            className="w-auto"
          >
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Input
          value={aliasInput}
          onChange={(e) => setAliasInput(e.target.value)}
          placeholder="Aliases (comma-separated, e.g. авокадо, avocado)"
        />
        {error && <p className="text-[13px] font-semibold text-beetroot-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setOpen(false)
              setLabel('')
              setAliasInput('')
              setError('')
            }}
          >
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </div>
    </Card>
  )
}

// ── Settings ──────────────────────────────────────────────────────────────────

const SettingsScreen = (): React.JSX.Element => {
  // Switching closes the database an add is writing to, and sends queued batches to the new vault.
  const adding = useIngestStore((s) => s.running)

  const [vaultPath, setVaultPath] = useState<string | null>(null)
  const [vaultError, setVaultError] = useState<string | null>(null)
  const [tagList, setTagList] = useState<TagWithAliases[]>([])
  const [tagsLoading, setTagsLoading] = useState(true)
  const [retagging, setRetagging] = useState(false)
  const [retagResult, setRetagResult] = useState<number | null>(null)
  const [kindFilter, setKindFilter] = useState<TagKind | 'all'>('all')

  useEffect(() => {
    vault.getCurrent().then((v) => setVaultPath(v?.path ?? null))
    tags.list().then((t) => {
      setTagList(t)
      setTagsLoading(false)
    })
  }, [])

  const handleSwitchVault = useCallback(async () => {
    setVaultError(null)
    try {
      const info = await vault.pick()
      if (!info) return
      setVaultPath(info.path)
      // Progress rows link to recipes, and the filter holds tag ids, of the vault just closed.
      useIngestStore.getState().dismiss()
      useTagFilterStore.getState().clear()
      setTagsLoading(true)
      setTagList(await tags.list())
      setTagsLoading(false)
    } catch (err) {
      setVaultError(errorMessage(err))
    }
  }, [])

  const handleRetagAll = useCallback(async () => {
    setRetagging(true)
    setRetagResult(null)
    try {
      const { updated } = await tags.retagAll()
      setRetagResult(updated)
      // reload tag counts
      const refreshed = await tags.list()
      setTagList(refreshed)
    } finally {
      setRetagging(false)
    }
  }, [])

  const handleTagUpdated = useCallback((updated: TagWithAliases) => {
    setTagList((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
  }, [])

  const handleTagDeleted = useCallback((id: number) => {
    setTagList((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const handleTagCreated = useCallback((tag: TagWithAliases) => {
    setTagList((prev) =>
      [...prev, tag].sort(
        (a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, 'ru')
      )
    )
  }, [])

  const visibleTags = kindFilter === 'all' ? tagList : tagList.filter((t) => t.kind === kindFilter)

  const groupedTags = KIND_ORDER.reduce<Record<TagKind, TagWithAliases[]>>(
    (acc, k) => {
      acc[k] = visibleTags.filter((t) => t.kind === k)
      return acc
    },
    { ingredient: [], dish_type: [], cuisine: [], user: [] }
  )

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 p-6">
        {/* ── Vault ── */}
        <section>
          <h2 className={`mb-3 ${SECTION_TITLE}`}>Vault</h2>
          <Card className="p-4">
            {vaultPath ? (
              <p className="mb-3 break-all font-mono text-[13px] text-muted">{vaultPath}</p>
            ) : (
              <p className="mb-3 text-small text-hint">No vault loaded</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => vault.openFolder()}>
                Open folder
              </Button>
              <Button variant="secondary" disabled={adding} onClick={handleSwitchVault}>
                Switch vault…
              </Button>
              {adding && (
                <span className="text-small font-normal text-hint">
                  Wait until recipes finish adding.
                </span>
              )}
            </div>
            {vaultError && (
              <Alert role="alert" className="mt-3">
                {vaultError}
              </Alert>
            )}
          </Card>
        </section>

        {/* ── Maintenance ── */}
        <section>
          <h2 className={`mb-3 ${SECTION_TITLE}`}>Maintenance</h2>
          <Card className="p-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-small font-semibold text-ink">Re-tag all recipes</p>
                <p className="mt-0.5 text-[13px] font-normal text-muted">
                  Re-runs the tag matcher over stored recipe text using the current library. No
                  re-OCR.
                </p>
              </div>
              <Button variant="secondary" onClick={handleRetagAll} disabled={retagging}>
                {retagging ? 'Running…' : 'Re-tag all'}
              </Button>
            </div>
            {retagResult !== null && (
              <Alert variant="info" role="status" className="mt-3">
                Done — {retagResult} recipe{retagResult !== 1 ? 's' : ''} updated.
              </Alert>
            )}
          </Card>
        </section>

        {/* ── Tag library ── */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className={SECTION_TITLE}>
              Tag library
              {!tagsLoading && (
                <span className="ml-2 font-normal normal-case tracking-normal text-hint">
                  ({tagList.length} tags)
                </span>
              )}
            </h2>
            {/* Kind filter */}
            <div className="flex shadow-edge-strong">
              {(['all', ...KIND_ORDER] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kindFilter === k}
                  onClick={() => setKindFilter(k)}
                  className={`h-8 cursor-pointer px-3 text-small font-semibold outline-none transition-colors focus-visible:shadow-focus ${
                    kindFilter === k
                      ? 'bg-selected text-white'
                      : 'bg-surface text-ink hover:bg-surface-subtle'
                  }`}
                >
                  {k === 'all' ? 'All' : KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </div>

          {tagsLoading ? (
            <div className="flex h-24 items-center justify-center text-small text-hint">
              Loading…
            </div>
          ) : (
            <div className="space-y-4">
              {KIND_ORDER.map((k) => {
                if (kindFilter !== 'all' && kindFilter !== k) return null
                const group = groupedTags[k]
                if (group.length === 0) return null
                return (
                  <Card key={k} className="overflow-hidden">
                    <div className="flex items-center gap-2 bg-surface-subtle px-3 py-1.5 shadow-divider">
                      <Badge tone={tagKindTone[k]} className="h-5 px-2 text-xs">
                        {KIND_LABEL[k]}
                      </Badge>
                      <span className="text-xs tabular-nums text-hint">{group.length}</span>
                    </div>
                    {group.map((tag) => (
                      <TagRow
                        key={tag.id}
                        tag={tag}
                        onUpdated={handleTagUpdated}
                        onDeleted={handleTagDeleted}
                      />
                    ))}
                  </Card>
                )
              })}

              <AddTagForm onCreated={handleTagCreated} />
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

export default SettingsScreen
