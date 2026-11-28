import type Database from 'better-sqlite3'

import type { TagMatch } from './matcher'

// Every recipe is tagged from this, so ingest and "Retag all" cannot drift apart.
export const machineTagText = (title: string | null, text: string | null): string =>
  [title, text].filter(Boolean).join('\n')

// Caller owns the transaction, so the delete and the inserts commit together.
export const applyMachineTags = (
  db: Database.Database,
  recipeId: string,
  matches: TagMatch[]
): void => {
  db.prepare("DELETE FROM recipe_tags WHERE recipe_id=? AND source='ocr'").run(recipeId)

  const isSuppressed = db.prepare<[string, number], { n: number }>(
    'SELECT 1 AS n FROM recipe_tag_suppressions WHERE recipe_id=? AND tag_id=?'
  )
  // OR IGNORE keeps an existing user row for the same tag.
  const insert = db.prepare(
    "INSERT OR IGNORE INTO recipe_tags (recipe_id,tag_id,confidence,source) VALUES (?,?,?,'ocr')"
  )

  for (const { tagId, confidence } of matches) {
    if (!isSuppressed.get(recipeId, tagId)) insert.run(recipeId, tagId, confidence)
  }
}
