import type Database from 'better-sqlite3'

type Migration = (db: Database.Database) => void

// Each entry migrates from version N to N+1.
// Never edit existing entries — append new ones.
// Entry 0 was rewritten for vault schema v7 (user_version 1): vault/manager.ts deletes older DBs.
const MIGRATIONS: Migration[] = [
  // v0 → v1: the whole schema
  (db) => {
    db.exec(`
      CREATE TABLE recipes (
        id           TEXT    PRIMARY KEY,
        type         TEXT    NOT NULL CHECK(type IN ('ocr','web')),
        source_url   TEXT    UNIQUE,
        sha256       TEXT    UNIQUE,
        ext          TEXT,
        width        INTEGER,
        height       INTEGER,
        bytes        INTEGER,
        title        TEXT,
        text         TEXT,
        ingredients  TEXT,
        steps        TEXT,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        missing      INTEGER NOT NULL DEFAULT 0,
        CHECK (type <> 'web' OR source_url IS NOT NULL),
        CHECK (type <> 'ocr' OR (sha256 IS NOT NULL AND ext IS NOT NULL))
      );

      CREATE TABLE tags (
        id           INTEGER PRIMARY KEY,
        slug         TEXT    NOT NULL UNIQUE,
        label        TEXT    NOT NULL,
        kind         TEXT    NOT NULL CHECK(kind IN ('ingredient','dish_type','cuisine','user')),
        source       TEXT    NOT NULL CHECK(source IN ('builtin','user')),
        disabled     INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL
      );
      CREATE INDEX idx_tags_kind ON tags(kind) WHERE disabled = 0;

      CREATE TABLE tag_aliases (
        id           INTEGER PRIMARY KEY,
        tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        lemma        TEXT    NOT NULL,
        is_primary   INTEGER NOT NULL DEFAULT 0,
        source       TEXT    NOT NULL CHECK(source IN ('builtin','user')),
        disabled     INTEGER NOT NULL DEFAULT 0,
        -- 'exact' is for forms stemming cannot tell apart (печень/печенье both stem to печен).
        match_mode   TEXT    NOT NULL DEFAULT 'stem' CHECK(match_mode IN ('stem','exact')),
        UNIQUE(tag_id, lemma)
      );
      CREATE INDEX idx_tag_aliases_lemma ON tag_aliases(lemma) WHERE disabled = 0;

      CREATE TABLE recipe_tags (
        recipe_id    TEXT    NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        confidence   REAL    NOT NULL DEFAULT 1.0,
        source       TEXT    NOT NULL CHECK(source IN ('ocr','user')),
        PRIMARY KEY (recipe_id, tag_id)
      );
      CREATE INDEX idx_recipe_tags_tag ON recipe_tags(tag_id);

      CREATE TABLE recipe_tag_suppressions (
        recipe_id    TEXT    NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (recipe_id, tag_id)
      );
    `)
  }
]

export const runMigrations = (db: Database.Database): void => {
  const version = db.pragma('user_version', { simple: true }) as number
  if (version > MIGRATIONS.length) {
    throw new Error(
      `This database was created by a newer version of Meal Planner (database version ${version}). Please update the app.`
    )
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      MIGRATIONS[i](db)
      db.pragma(`user_version = ${i + 1}`)
    })()
  }
}
