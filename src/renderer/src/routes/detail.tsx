import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'

import type { RecipeFull, RecipeTag, TagSuggestion } from '../../../shared/types'
import { TagCombobox } from '../components/TagCombobox'
import { Alert } from '../components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle
} from '../components/ui/alert-dialog'
import { Badge, tagKindTone } from '../components/ui/badge'
import { Button } from '../components/ui/button'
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
    <Badge
      tone={tagKindTone[tag.kind]}
      title={tag.source === 'ocr' ? 'Auto-extracted' : 'Added by you'}
      className={tag.source === 'user' ? 'shadow-edge-strong' : undefined}
    >
      <span className="min-w-0 truncate">{tag.label}</span>
      <button
        type="button"
        onClick={onRemove}
        className="ml-0.5 cursor-pointer outline-none hover:opacity-70 focus-visible:shadow-focus"
        aria-label={`Remove ${tag.label}`}
      >
        ×
      </button>
    </Badge>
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
        className="flex w-3/5 flex-shrink-0 items-center justify-center overflow-hidden bg-pepper"
      >
        <img
          src={`recipe-thumb://full/${recipe.id}`}
          alt={recipe.title ?? ''}
          draggable={false}
          className="max-h-full max-w-full object-contain"
        />
      </div>

      <aside className="min-w-0 flex-1 overflow-y-auto bg-surface shadow-edge">
        <div className="space-y-5 break-words p-5">
          {summary}
          {recipe.text && (
            <p className="whitespace-pre-wrap text-body-lg text-muted">{recipe.text}</p>
          )}
        </div>
      </aside>
    </>
  )
}

const SectionTitle = ({ children }: { children: string }): React.JSX.Element => (
  <h2 className="mb-2 text-h4">{children}</h2>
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
      <div data-testid="recipe-main" className="min-w-0 flex-1 overflow-y-auto bg-surface">
        <article className="mx-auto max-w-prose space-y-6 break-words p-6 text-body-lg text-ink">
          {summary}
          <WebBody recipe={recipe} />
        </article>
      </div>

      <aside className="w-72 flex-shrink-0 space-y-4 overflow-y-auto bg-bg p-5 shadow-edge">
        {recipe.ext && (
          <img
            src={`recipe-thumb://thumb/${recipe.id}`}
            alt={recipe.title ?? ''}
            draggable={false}
            className="w-full"
          />
        )}
        <Button variant="link" size="sm" onClick={onOpenSource} className="px-0">
          Open original
        </Button>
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
      <div className="flex h-full items-center justify-center bg-bg">
        <span className="text-small text-hint">Loading…</span>
      </div>
    )
  }

  if (!recipe) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-bg px-5">
        {error ? (
          <Alert role="alert" className="max-w-full break-words">
            {error}
          </Alert>
        ) : (
          <p className="text-muted">Recipe not found.</p>
        )}
        <Button variant="link" size="sm" onClick={() => navigate('/search')}>
          Back to search
        </Button>
      </div>
    )
  }

  const summary = (
    <div className="space-y-3">
      <h1 className="text-h2 text-ink">{recipe.title ?? 'Untitled recipe'}</h1>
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
    <div className="flex h-full flex-col bg-bg">
      {/* Header */}
      <header className="flex h-14 flex-shrink-0 items-center justify-between bg-surface px-5 shadow-divider">
        <Button variant="ghost" size="sm" onClick={() => navigate('/search')}>
          ← Back
        </Button>
        <Button variant="destructive" size="sm" onClick={() => setDeleteConfirm(true)}>
          Delete
        </Button>
      </header>

      {error && (
        <Alert role="alert" className="flex-shrink-0 break-words">
          {error}
        </Alert>
      )}

      {/* Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {recipe.type === 'web' ? (
          <WebRecipe recipe={recipe} summary={summary} onOpenSource={handleOpenSource} />
        ) : (
          <PhotoRecipe recipe={recipe} summary={summary} />
        )}
      </div>

      <AlertDialog
        open={deleteConfirm}
        onOpenChange={(open) => {
          if (!deleting) setDeleteConfirm(open)
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Delete this recipe?</AlertDialogTitle>
          <AlertDialogDescription>
            {recipe.ext
              ? 'The recipe, its image and its tags will be permanently removed.'
              : 'The recipe and its tags will be permanently removed.'}
          </AlertDialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault()
                void handleDelete()
              }}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const Detail = (): React.JSX.Element => {
  const { id = '' } = useParams<{ id: string }>()
  // Remounting per recipe drops the previous one's data, dialog, error and late answers.
  return <RecipeScreen key={id} id={id} />
}

export default Detail
