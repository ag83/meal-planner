import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'

import type { RecipeFull, RecipeTag, TagSuggestion } from '../../../shared/types'
import { TagCombobox } from '../components/TagCombobox'
import { errorMessage } from '../lib/errors'
import { recipes } from '../lib/ipc'

// ── Tag chip ─────────────────────────────────────────────────────────────────

const TagChip = ({
  tag,
  onRemove
}: {
  tag: RecipeTag
  onRemove: () => void
}): React.JSX.Element => {
  return (
    <span
      title={tag.source === 'ocr' ? 'Auto-extracted' : 'Added by you'}
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
        tag.source === 'user'
          ? 'bg-stone-800 text-white'
          : 'border border-stone-200 bg-stone-100 text-stone-600'
      }`}
    >
      <span className="min-w-0 break-words">{tag.label}</span>
      <button
        onClick={onRemove}
        className="ml-0.5 opacity-60 hover:opacity-100"
        aria-label={`Remove ${tag.label}`}
      >
        ×
      </button>
    </span>
  )
}

// ── Layouts ──────────────────────────────────────────────────────────────────

interface LayoutProps {
  recipe: RecipeFull
  summary: React.ReactNode
}

// A photo is the recipe itself, so it gets the room; the OCR text only supports it.
const PhotoRecipe = ({ recipe, summary }: LayoutProps): React.JSX.Element => {
  return (
    <>
      <div
        data-testid="recipe-main"
        className="flex w-3/5 flex-shrink-0 items-center justify-center overflow-hidden bg-stone-900"
      >
        <img
          src={`recipe-thumb://full/${recipe.id}`}
          alt={recipe.title ?? ''}
          draggable={false}
          className="max-h-full max-w-full object-contain"
        />
      </div>

      <aside className="min-w-0 flex-1 overflow-y-auto border-l border-stone-200 bg-white">
        <div className="space-y-5 break-words p-5">
          {summary}
          {recipe.text && (
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-stone-600">
              {recipe.text}
            </p>
          )}
        </div>
      </aside>
    </>
  )
}

const SectionTitle = ({ children }: { children: string }): React.JSX.Element => (
  <h2 className="mb-2 text-lg font-semibold">{children}</h2>
)

const WebBody = ({ recipe }: { recipe: RecipeFull }): React.JSX.Element | null => {
  const { ingredients, steps, text } = recipe

  if (!ingredients && !steps) {
    return text ? <p className="whitespace-pre-wrap">{text}</p> : null
  }

  return (
    <>
      {ingredients && (
        <section>
          <SectionTitle>Ингредиенты</SectionTitle>
          <ul className="list-disc space-y-1 pl-6">
            {ingredients.map((ingredient, index) => (
              <li key={index}>{ingredient}</li>
            ))}
          </ul>
        </section>
      )}
      {steps && (
        <section>
          <SectionTitle>Приготовление</SectionTitle>
          <ol className="list-decimal space-y-3 pl-6">
            {steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}
    </>
  )
}

const WebRecipe = ({
  recipe,
  summary,
  onOpenSource
}: LayoutProps & { onOpenSource: () => void }): React.JSX.Element => {
  return (
    <>
      <div data-testid="recipe-main" className="min-w-0 flex-1 overflow-y-auto bg-white">
        <article className="mx-auto max-w-prose space-y-6 break-words p-6 text-base leading-relaxed text-stone-800">
          {summary}
          <WebBody recipe={recipe} />
        </article>
      </div>

      <aside className="w-72 flex-shrink-0 space-y-4 overflow-y-auto border-l border-stone-200 p-5">
        {recipe.ext && (
          <img
            src={`recipe-thumb://thumb/${recipe.id}`}
            alt={recipe.title ?? ''}
            draggable={false}
            className="w-full rounded-xl"
          />
        )}
        <button
          onClick={onOpenSource}
          className="text-sm text-stone-600 underline underline-offset-2 hover:text-stone-800"
        >
          Open original
        </button>
      </aside>
    </>
  )
}

// ── Detail ───────────────────────────────────────────────────────────────────

const RecipeScreen = ({ id }: { id: string }): React.JSX.Element => {
  const navigate = useNavigate()

  const [recipe, setRecipe] = useState<RecipeFull | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    recipes
      .get(id)
      .then(setRecipe)
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false))
  }, [id])

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [])

  const handleRemoveTag = useCallback(
    (tag: RecipeTag) =>
      attempt(async () => {
        await recipes.setTag(id, tag.tagId, false)
        setRecipe((prev) =>
          prev ? { ...prev, tags: prev.tags.filter((t) => t.tagId !== tag.tagId) } : prev
        )
      }),
    [id, attempt]
  )

  const handleAddTag = useCallback(
    (suggestion: TagSuggestion) =>
      attempt(async () => {
        await recipes.setTag(id, suggestion.id, true)
        const updated = await recipes.get(id)
        if (updated) setRecipe(updated)
      }),
    [id, attempt]
  )

  const handleOpenSource = useCallback(() => attempt(() => recipes.openSource(id)), [id, attempt])

  const handleDelete = useCallback(async () => {
    if (deleting) return
    setDeleting(true)
    await attempt(async () => {
      await recipes.delete(id)
      navigate('/search')
    })
    setDeleting(false)
    setDeleteConfirm(false)
  }, [id, deleting, attempt, navigate])

  const tagIds = useMemo(() => new Set(recipe?.tags.map((t) => t.tagId) ?? []), [recipe?.tags])

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-stone-50">
        <span className="text-sm text-stone-400">Loading…</span>
      </div>
    )
  }

  if (!recipe) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-stone-50 px-5">
        {error ? (
          <p role="alert" className="max-w-full break-words text-red-700">
            {error}
          </p>
        ) : (
          <p className="text-stone-500">Recipe not found.</p>
        )}
        <button
          onClick={() => navigate('/search')}
          className="text-sm text-stone-400 underline underline-offset-2 hover:text-stone-600"
        >
          Back to search
        </button>
      </div>
    )
  }

  const summary = (
    <div className="space-y-3">
      <h1 className="text-2xl font-semibold leading-tight text-stone-800">
        {recipe.title ?? 'Untitled recipe'}
      </h1>
      {recipe.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {recipe.tags.map((tag) => (
            <TagChip key={tag.tagId} tag={tag} onRemove={() => handleRemoveTag(tag)} />
          ))}
        </div>
      )}
      <TagCombobox selectedIds={tagIds} onSelect={handleAddTag} placeholder="Add tag…" />
    </div>
  )

  return (
    <div className="flex h-full flex-col bg-stone-50">
      {/* Header */}
      <header className="flex h-14 flex-shrink-0 items-center justify-between border-b border-stone-200 bg-white px-5">
        <button
          onClick={() => navigate('/search')}
          className="flex items-center gap-1.5 text-sm text-stone-500 hover:text-stone-800"
        >
          ← Back
        </button>
        <button
          onClick={() => setDeleteConfirm(true)}
          className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-50"
        >
          Delete
        </button>
      </header>

      {error && (
        <p
          role="alert"
          className="flex-shrink-0 break-words bg-red-50 px-5 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      {/* Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {recipe.type === 'web' ? (
          <WebRecipe recipe={recipe} summary={summary} onOpenSource={handleOpenSource} />
        ) : (
          <PhotoRecipe recipe={recipe} summary={summary} />
        )}
      </div>

      {/* Delete confirm modal */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 backdrop-blur-sm">
          <div className="w-80 rounded-2xl bg-white p-6 shadow-xl">
            <p className="font-semibold text-stone-800">Delete this recipe?</p>
            <p className="mt-1 text-sm text-stone-500">
              {recipe?.ext
                ? 'The recipe, its image and its tags will be permanently removed.'
                : 'The recipe and its tags will be permanently removed.'}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setDeleteConfirm(false)}
                className="rounded-lg px-4 py-2 text-sm text-stone-600 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-lg bg-red-500 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const Detail = (): React.JSX.Element => {
  const { id = '' } = useParams<{ id: string }>()
  // Remounting per recipe drops the previous one's data, dialog, error and late answers.
  return <RecipeScreen key={id} id={id} />
}

export default Detail
