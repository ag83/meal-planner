import type Database from 'better-sqlite3'

import type { CleanProduct } from '../ai/clean'
import { normalizeTokens } from './normalize'
import { toSlug } from './slug'

export type FindSynonyms = (
  names: string[],
  ingredientTags: string[]
) => Promise<Record<string, string | null>>

export interface ProductPlan {
  tagIds: number[]
  aliases: { tagId: number; lemma: string }[]
  create: string[]
}

interface TagInfo {
  id: number
  label: string
  kind: string
  disabled: boolean
}

export const ingredientTagLabels = (db: Database.Database): string[] =>
  db
    .prepare<[], { label: string }>(
      "SELECT label FROM tags WHERE kind='ingredient' AND disabled=0 ORDER BY label"
    )
    .all()
    .map((row) => row.label)

// Labels are compared as written (case and ё aside), never by stems: печень (liver) and
// печенье (cookie) stem alike.
const labelKey = (label: string): string =>
  label.normalize('NFC').toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).join(' ')

const stemSetKey = (tokens: string[]): string => [...tokens].sort().join(' ')

const upperFirst = (label: string): string => label.charAt(0).toUpperCase() + label.slice(1)

// An enabled tag wins over a disabled one with the same key, so a disabled built-in never
// hides the enabled tag that replaced it.
const setPreferringEnabled = (map: Map<string, TagInfo>, key: string, tag: TagInfo): void => {
  const current = map.get(key)
  if (!current || (current.disabled && !tag.disabled)) map.set(key, tag)
}

export const resolveProducts = async (
  db: Database.Database,
  products: CleanProduct[],
  findSynonyms: FindSynonyms
): Promise<ProductPlan> => {
  const tags = db
    .prepare<[], { id: number; label: string; kind: string; disabled: number }>(
      'SELECT id, label, kind, disabled FROM tags'
    )
    .all()
    .map((t) => ({ id: t.id, label: t.label, kind: t.kind, disabled: t.disabled === 1 }))
  const tagById = new Map(tags.map((t) => [t.id, t]))

  const byLabel = new Map<string, TagInfo>()
  for (const tag of tags) setPreferringEnabled(byLabel, labelKey(tag.label), tag)

  // Only ingredient tags: a dish-type alias such as бульон (Суп) must not tag a product, as
  // photo recipes get no dish-type or cuisine tags. Exact-mode aliases are raw forms that
  // stemming would collapse onto a homonym, so they cannot be compared by stems; the single
  // words among them (печенье) also mark products that must skip the stem step.
  const byStems = new Map<string, TagInfo>()
  const homonymForms = new Set<string>()
  const aliasRows = db
    .prepare<
      [],
      { tag_id: number; lemma: string; match_mode: string }
    >('SELECT tag_id, lemma, match_mode FROM tag_aliases WHERE disabled=0')
    .all()
  for (const { tag_id, lemma, match_mode } of aliasRows) {
    if (match_mode === 'exact') homonymForms.add(labelKey(lemma))
    const tag = tagById.get(tag_id)
    if (tag?.kind === 'ingredient' && match_mode === 'stem') {
      setPreferringEnabled(byStems, stemSetKey(lemma.split(' ')), tag)
    }
  }

  const ownedLemmas = new Set(
    db
      .prepare<[], { lemma: string }>('SELECT lemma FROM tag_aliases')
      .all()
      .map((row) => row.lemma)
  )

  const tagIds = new Set<number>()
  const leftovers = new Map<string, string>() // stem-set key → first name seen
  const created = new Map<string, string>() // stem-set key → label

  const attach = (tag: TagInfo): void => {
    if (!tag.disabled) tagIds.add(tag.id)
  }

  for (const { name, tag: modelTag } of products) {
    const key = stemSetKey(normalizeTokens(name))
    if (!key) continue
    // A name like печенье must reach neither a model-chosen tag nor a stem alias of печень.
    const homonym = homonymForms.has(labelKey(name))
    const match =
      (modelTag && !homonym ? byLabel.get(labelKey(modelTag)) : undefined) ??
      byLabel.get(labelKey(name)) ??
      (homonym ? undefined : byStems.get(key))
    if (match) attach(match)
    else if (!leftovers.has(key)) leftovers.set(key, name.trim())
  }

  const aliases: ProductPlan['aliases'] = []
  if (leftovers.size > 0) {
    const names = [...leftovers.values()]
    const answers = await findSynonyms(names, ingredientTagLabels(db))
    for (const [key, name] of leftovers) {
      const answer = answers[name]
      const target = answer ? byLabel.get(labelKey(answer)) : undefined
      if (target && target.kind === 'ingredient' && !target.disabled) {
        attach(target)
        const lemma = normalizeTokens(name).join(' ')
        if (lemma && !ownedLemmas.has(lemma)) {
          ownedLemmas.add(lemma)
          aliases.push({ tagId: target.id, lemma })
        }
      } else {
        created.set(key, upperFirst(name))
      }
    }
  }

  return { tagIds: [...tagIds], aliases, create: [...created.values()] }
}

// The caller owns the transaction, so the tags, aliases and recipe_tags commit together.
export const applyProductPlan = (db: Database.Database, plan: ProductPlan): number[] => {
  const insertAlias = db.prepare(
    "INSERT OR IGNORE INTO tag_aliases (tag_id, lemma, is_primary, source) VALUES (?,?,?,'user')"
  )
  for (const { tagId, lemma } of plan.aliases) insertAlias.run(tagId, lemma, 0)

  const insertTag = db.prepare(
    "INSERT INTO tags (slug, label, kind, source, disabled, created_at) VALUES (?,?,'ingredient','user',0,?)"
  )
  const ids = new Set(plan.tagIds)
  for (const label of plan.create) {
    const id = insertTag.run(toSlug(label), label, Date.now()).lastInsertRowid as number
    const lemma = normalizeTokens(label).join(' ')
    if (lemma) insertAlias.run(id, lemma, 1)
    ids.add(id)
  }
  return [...ids]
}
