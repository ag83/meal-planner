# Meal Planner — Specification

## 1. Product summary

A **local-first** desktop application for collecting recipes — photos/scans, or pages from cooking sites added by URL — and finding them by **tags** (ingredients, dish types, cuisines). The user provides a folder; the app owns everything inside it. No accounts, no cloud, no telemetry.

Photos are OCR'd and web pages are reduced to the recipe itself; either way tags are **auto-extracted** from a curated Russian-first dictionary. Tag matching is morphology-aware (declensions, plurals) and synonym-aware (помидор/томат, кинза/кориандр).

### Goals

- Zero-friction recipe capture (pick photos or paste a URL, tags appear, done).
- Survives OS reinstall: point the app at the old folder, everything works.
- Fast, curated tag-based search that is robust to Russian word forms and ingredient synonyms.

### Non-goals (v1)

- Free-text search over recipe text (parked for v2 — see §10).
- Editing recipes (title, text, notes) — the recipe view is for cooking from the screen.
- JavaScript-rendered sites, login walls and cookie-consent walls.
- Multi-device sync, sharing, cloud backup.
- Meal scheduling, shopping lists, nutrition calculation.
- Editing the recipe image itself.

---

## 2. User stories

| #   | As a …                  | I want …                                                   | so that …                                                 |
| --- | ----------------------- | ---------------------------------------------------------- | --------------------------------------------------------- |
| U1  | first-time user         | to pick a folder on first launch                           | the app knows where to store my data                      |
| U2  | returning user (new PC) | to point the app at an existing data folder                | I recover my full library                                 |
| U3  | user                    | to add recipe photos, picked as files or as a whole folder | they get OCR'd, auto-tagged, and added                    |
| U4  | user                    | to browse all recipes as a thumbnail grid                  | I can visually scan my collection                         |
| U5  | user                    | to pick one or more tags from a searchable dropdown        | I see recipes matching all picked tags                    |
| U6  | user                    | to type "том" and have the dropdown show "Помидор"         | I don't have to know the canonical form or stem           |
| U7  | user                    | to open a recipe to see its picture, text, and tags        | I can cook from it and curate tags                        |
| U8  | user                    | to add/remove tags on a recipe and manage the tag library  | the index improves over time                              |
| U9  | user                    | to delete a recipe                                         | the file and index entry both go away                     |
| U10 | user                    | to paste the URL of a recipe page                          | the recipe joins my collection without the page's clutter |

---

## 3. Functional requirements

### 3.1 Vault (data folder)

- **FR-V1**: On first run, show a folder picker. Selected folder is the _vault_.
- **FR-V2**: Path persisted in OS-standard config (`app.getPath('userData')/config.json`).
- **FR-V3**: If selected folder is empty → initialize layout (§5) and seed the tag library from `resources/seed-tags.yaml`.
- **FR-V4**: If selected folder already contains the layout → adopt it; reconcile DB ↔ filesystem (see §3.7).
- **FR-V5**: User can switch vaults via Settings. The button is disabled while recipes are being added.
- **FR-V6**: A vault older than schema 7 is **recreated**: the pictures and thumbnails its old database records (`pictures/<id>.<ext>`, `thumbs/<id>.webp`, for well-formed ids and image extensions only) are deleted, then the database with its `-wal`/`-shm`, and a fresh seed is applied. Any other file in the vault folders is left alone, nothing is deleted through a `pictures/` or `thumbs/` that is itself a link, and without a readable old database nothing is deleted from them. No confirmation, no backup.

### 3.2 Recipe ingestion

- **FR-I1**: Recipes are added from the **Add** screen: (a) "Add from URL" (input + button), (b) "Add files" → native open dialog, (c) "Add folder" → every accepted image in the folder, recursive, skipping subfolders it cannot read, folder links and anything inside the open vault (an image listed as a link counts when its target is a file); a folder without images says so. There is no drag-and-drop.
- **FR-I2**: Accepted image formats: `jpg`, `jpeg`, `png`, `webp`. HEIC is not supported.
- **FR-I3**: Photo pipeline per file (`type='ocr'`):
  1. Compute SHA-256 of the file bytes → report a duplicate if a recipe already has that hash.
  2. Generate an id (12 base64url characters) → `<id>.<ext>`.
  3. Copy the original to `<vault>/pictures/<id>.<ext>`.
  4. Generate a thumbnail (max 512px long edge, webp) to `<vault>/thumbs/<id>.webp`. If this fails, report an error and remove the copy.
  5. Run OCR in the local AI service (`ai-service/`, PaddleOCR layout pipeline on PaddlePaddle CPU, Cyrillic only). If OCR cannot run, report an error and remove the copy and thumbnail (FR-I5).
  6. **Clean with Gemini** (`POST /clean` in the AI service; the text, the OCR blocks and the ingredient tag labels are sent, never the image): fixed OCR mistakes, Markdown text (`##` headings, `- ` ingredients, numbered steps), personal and place names removed, the title and the products from the ingredient list. An empty OCR read skips this step. If cleaning fails or returns no text, report an error and remove the copy and thumbnail (FR-I5).
  7. The title is Gemini's, else the source file name without its extension. The raw OCR text is not saved.
  8. **Tags** are the products only, resolved to ingredient tags by label, by stem set, then one Gemini synonym check for the rest; a product with no tag creates one (`source='user'`). No dish-type or cuisine tags for photos until the classification stage.
  9. Insert the `recipes` row, any new tags and its `recipe_tags` (`source='ocr'`) in one transaction; on failure remove the files.
- **FR-I4**: OCR runs in a separate process (the AI service) and the UI is never blocked. The Add screen shows per-item progress, also for items that progressed while another screen was open. Photo batches run one at a time; a file that fails does not stop its batch.
- **FR-I5**: On OCR or cleaning failure (service unavailable, Gemini not configured or out of quota, a photo it cannot read, any error) the photo is reported as an error with the reason and nothing is saved; add it again once it works. A photo that is read but has no text is saved, with the file name as its title. There is no re-run.
- **FR-I6**: Web pipeline per URL (`type='web'`):
  1. Normalise the URL (FR-I7) → report a duplicate if it is already saved.
  2. Fetch the page in main: http/https only, 20 s timeout, 5 MB cap, HTML responses only. The charset comes from the `Content-Type` header, else `<meta>`, else UTF-8 (windows-1251 sites are common).
  3. Extract the recipe without running page scripts. Body: JSON-LD `Recipe`, else microdata `Recipe`, else the main content as found by Readability. Title: structured name → `og:title` → first `<h1>` → `<title>` without the site suffix. One dish image: structured `image` → `og:image` → first image of the main content. A structured body fills `ingredients`/`steps`, and `text` is rendered from them under `Ингредиенты` and `Приготовление`. A page with no recipe text is an error.
  4. Report a duplicate if the final or canonical URL is already saved.
  5. Download the image (`image/*`, 15 MB cap); jpg, png and webp are stored as downloaded, other formats are re-encoded as JPEG; make the thumbnail. Any image failure is **non-fatal**: the recipe is saved without one.
  6. Extract tags from title + text, and insert the recipe and its tags in one transaction; on failure remove the files.
- **FR-I7**: URL dedupe key: add `https://` when there is no scheme; lowercase scheme and host; drop the fragment, `utm_*`, `fbclid`, `gclid`, `yclid` and trailing slashes; keep the rest of the query (some sites identify the recipe there) and `www.`. The stored `source_url` is the page's canonical link when it is on the same host (ignoring `www.`) and is not the front page, otherwise the URL after redirects, both normalised.
- **FR-I8**: A finished or duplicate item links to its recipe. A failed item shows the reason and leaves nothing behind.

### 3.3 Navigation and Search screen

- **FR-N1**: Tabs **Search** (default) · **Add** · **Settings** appear on every screen except first run. The recipe view belongs to the Search tab.
- **FR-G1**: Search shows a virtualized grid of recipe cards with a tag count, sorted by `created_at desc` by default. A web recipe without an image shows a title-only card.
- **FR-G2**: Sort options: newest, oldest, title (A–Z). The number of recipes shown is displayed.
- **FR-G3**: Click → recipe view.
- **FR-G4**: Hover/long-press quick actions (delete, copy path) — not built.
- **FR-G5**: An empty vault shows "No recipes yet." with a link to the Add screen.

### 3.4 Tag search

- **FR-S1**: At the top of the Search screen sits a **searchable multi-select combobox**. Source items are canonical tags from the `tags` table.
- **FR-S2**: Typing filters the dropdown by **canonical label prefix OR alias prefix** (see §7). The dropdown shows only the canonical label per tag — never the alias the match happened on.
- **FR-S3**: Each dropdown row displays canonical label, kind (ingredient / dish_type / cuisine), and recipe count.
- **FR-S4**: Selecting a tag adds it as a pill above the combobox. Multiple pills accumulate.
- **FR-S5**: Results are filtered to recipes matching **all selected tags (AND)** by default. A toggle switches to OR.
- **FR-S6**: No selection → show all recipes.
- **FR-S7**: Tag selections persist across navigation within a session; cleared on restart.

### 3.5 Recipe view

- **FR-D1**: A read-only view with title, tag chips, text and Delete. Nothing about the recipe is editable except its tags.
  - **Photo** recipe: the large image is the main column; title, chips and OCR text sit beside it.
  - **Web** recipe: the text is the main column — an ingredient list and numbered steps when the page had structured data, otherwise the extracted text. The dish image, if any, is smaller, and "Open original" opens the source page in the system browser.
- **FR-D2**: **Tag chips** for the current recipe. Auto-extracted chips are visually distinct from user-added chips.
- **FR-D3**: Add a tag chip via the same combobox UX as search. Adds an entry to `recipe_tags` with `source='user'`.
- **FR-D4**: Remove a tag chip → deletes the `recipe_tags` row. If it was auto-extracted, also writes a suppression so it is not re-added if the recipe is tagged again.
- **FR-D5**: "Delete" removes the row, picture, thumbnail, and all `recipe_tags` (with confirm).

### 3.6 Tag library management (Settings)

- **FR-T1**: Settings panel lists all canonical tags grouped by `kind`, with their aliases and recipe counts.
- **FR-T2**: User can add a new canonical tag (label, kind) and add/remove aliases.
- **FR-T3**: User can edit/disable a built-in tag or alias; built-in rows are never destroyed, only flagged disabled, so seed re-application on upgrade is non-destructive. A disabled tag is never matched, whatever the state of its aliases.

### 3.7 Reconciliation (existing vault)

- **FR-R1**: On vault open, compare `pictures/` with the `recipes` rows. A row whose picture is gone is marked `missing` (never deleted) and hidden from Search; rows without an image are skipped. Files without a row are only logged.
- **FR-R2**: DB schema migrations run automatically on version bump. Vaults older than schema 7 are recreated instead (FR-V6).
- **FR-R3**: Tag-library seed is _additive only_ on upgrade: missing built-in slugs and missing built-in aliases are inserted; nothing is overwritten or deleted.

---

## 4. Non-functional requirements

- **Performance**: Search grid scroll @60fps with 5k recipes (virtualization is mandatory). Tag-combobox filter returns < 30 ms on 1k tags. Tag-filtered results return < 50 ms on 5k recipes.
- **Offline**: everything except adding a recipe from a URL or a photo (Gemini cleaning) works with no network. OCR models are fetched once at setup (`ai-service/README.md`) and never at run time.
- **Privacy**: no telemetry. The app's external requests are for the page and dish image of a URL the user adds, and the OCR text of each photo the AI service sends to Gemini (never the image). Gemini settings come only from the environment (`.env`, `.env.example`). The AI service listens on `127.0.0.1` only and refuses requests without the token main gives it at launch.
- **Security**: Electron with `contextIsolation: true`, `nodeIntegration: false`, strict CSP, `sandbox: true` for renderer. All FS and network access goes through preload-exposed IPC. Handlers build vault file paths from recipe ids and stored extensions; the only paths the renderer hands in are user-picked ones from outside the vault, by design: the photos for `recipes:ingest` and the folder for `vault:open`. Fetched pages are parsed, never executed; only http/https is fetched; web images are served from the vault through `recipe-thumb://`, never hot-linked.
- **Portability**: vault is fully self-contained — copying the folder to another machine + pointing the app at it = full restore.
- **Locale**: Russian-first (tag library, matching, OCR, recipe headings); UI copy is mostly English. OCR is Cyrillic-only; English appears in tag aliases when culturally appropriate.

---

## 5. Vault file layout

```
<vault>/
  meal-planner.db            # SQLite (better-sqlite3)
  meal-planner.db-wal        # WAL files (if WAL mode on)
  pictures/<id>.<ext>        # photo originals and web dish images
  thumbs/<id>.webp           # 512px thumbnails
  vault.json                 # { schemaVersion, createdAt, appVersion }
```

Outside the vault, in Electron `userData`:

```
config.json                  # { vaultPath, theme }
```

---

## 6. Data model (SQLite)

```sql
-- Recipes ---------------------------------------------------------------
CREATE TABLE recipes (
  id           TEXT    PRIMARY KEY,      -- 12 base64url chars, also filename stem
  type         TEXT    NOT NULL CHECK(type IN ('ocr','web')),
  source_url   TEXT    UNIQUE,           -- web only; normalised (FR-I7)
  sha256       TEXT    UNIQUE,           -- photo only; dedupe
  ext          TEXT,                     -- NULL when a web recipe has no image
  width        INTEGER,                  -- width, height, bytes: 0 without an image
  height       INTEGER,
  bytes        INTEGER,
  title        TEXT,                     -- set at ingest, nullable
  text         TEXT,                     -- machine text: OCR output or web recipe text
  ingredients  TEXT,                     -- JSON string[]; web with structured data only
  steps        TEXT,                     -- JSON string[]; web with structured data only
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  missing      INTEGER NOT NULL DEFAULT 0,
  CHECK (type <> 'web' OR source_url IS NOT NULL),
  CHECK (type <> 'ocr' OR (sha256 IS NOT NULL AND ext IS NOT NULL))
);

-- Canonical tags: one row per concept. THIS is what the dropdown shows.
CREATE TABLE tags (
  id           INTEGER PRIMARY KEY,
  slug         TEXT    NOT NULL UNIQUE,  -- stable id, e.g. 'tomato'
  label        TEXT    NOT NULL,         -- 'Помидор' — displayed in UI
  kind         TEXT    NOT NULL,         -- 'ingredient' | 'dish_type' | 'cuisine' | 'user'
  source       TEXT    NOT NULL,         -- 'builtin' | 'user'
  disabled     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_tags_kind ON tags(kind) WHERE disabled = 0;

-- All recognized lemmas that resolve to a tag. Drives BOTH ingest matching AND dropdown search.
CREATE TABLE tag_aliases (
  id           INTEGER PRIMARY KEY,
  tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  lemma        TEXT    NOT NULL,         -- stemmed, lowercased, ё→е; may be multi-word (space-joined stems)
  is_primary   INTEGER NOT NULL DEFAULT 0, -- the lemma corresponding to tags.label
  source       TEXT    NOT NULL,         -- 'builtin' | 'user'
  disabled     INTEGER NOT NULL DEFAULT 0,
  match_mode   TEXT    NOT NULL DEFAULT 'stem' CHECK(match_mode IN ('stem','exact')), -- 'exact': unstemmed form
  UNIQUE(tag_id, lemma)
);
CREATE INDEX idx_tag_aliases_lemma ON tag_aliases(lemma) WHERE disabled = 0;

-- Recipe ↔ Tag (many-to-many)
CREATE TABLE recipe_tags (
  recipe_id    TEXT    NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  confidence   REAL    NOT NULL DEFAULT 1.0, -- normalized occurrence weight at ingest; 1.0 for user-set
  source       TEXT    NOT NULL,             -- 'ocr' (machine-extracted, web included) | 'user'
  PRIMARY KEY (recipe_id, tag_id)
);
CREATE INDEX idx_recipe_tags_tag ON recipe_tags(tag_id);

-- Per-recipe suppressions: if user removes an auto-extracted chip, it is not re-added.
CREATE TABLE recipe_tag_suppressions (
  recipe_id    TEXT    NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (recipe_id, tag_id)
);
```

> **No FTS5 table in v1.** `text` is retained on `recipes` for display, re-tagging, and the v2 free-text search feature. Search in v1 is exclusively tag-driven.

**Versions.** `vault.json` `schemaVersion` 7 corresponds to SQLite `user_version` 1: one migration creates this whole schema, and older vaults are recreated rather than migrated (FR-V6).

---

## 7. Tag matching pipeline (Russian-first)

Used in **two places** with the **same normalization rules**:

1. **At ingest** — extract tags from a recipe's title + text → write `recipe_tags`.
2. **At dropdown query time** — match the user's typed prefix against alias lemmas → return canonical tags.

### 7.1 Normalization

```
text  →  NFC normalize
      →  lowercase
      →  ё → е
      →  Intl.Segmenter('word')               // Unicode-correct word boundaries
      →  keep word-like segments longer than one character
      →  Snowball Russian stem (PorterStemmerRu from `natural`)
```

The **same** function (`normalize.ts`) runs over: recipe text, the seed YAML's aliases at seed time, user-typed dropdown input, and user-entered aliases in Settings. There is only one definition of "lemma."

### 7.2 Ingest matching

Given the tokens of a recipe's title + text, each with its stem:

1. Walk left to right, trying windows of 3, 2, then 1 tokens (multi-word aliases such as `"болгарск перец"`).
2. For each window look up an enabled `exact` alias of an enabled tag against the unstemmed words, then an enabled `stem` alias of an enabled tag against the stems.
3. The longest match wins and consumes its tokens, so a phrase never also fires the shorter aliases inside it.
4. Aggregate occurrences per `tag_id`.
5. Replace the recipe's `source='ocr'` rows with one row per matched tag, `confidence = count / maxCount` — _skipping_ any tag present in `recipe_tag_suppressions` for that recipe, and keeping user rows.

### 7.3 Dropdown query

Input: user-typed string (any length, possibly mid-word).

```sql
SELECT t.id, t.label, t.kind,
       (SELECT COUNT(*) FROM recipe_tags rt WHERE rt.tag_id = t.id) AS recipe_count
  FROM tags t
 WHERE t.disabled = 0
   AND t.id IN (
       SELECT tag_id FROM tag_aliases
        WHERE disabled = 0
          AND (lemma LIKE :stemmed_prefix || '%'    -- alias prefix on stem
            OR lemma = :stemmed_full)               -- exact stem when user typed a full word
   )
UNION
SELECT t.id, t.label, t.kind,
       (SELECT COUNT(*) FROM recipe_tags rt WHERE rt.tag_id = t.id) AS recipe_count
  FROM tags t
 WHERE t.disabled = 0
   AND lower(t.label) LIKE :raw_prefix || '%'      -- friendly fallback for label-prefix match
 ORDER BY recipe_count DESC, label ASC
 LIMIT 20;
```

The UI never shows the alias that matched — only `label`. Typing `том` returns the row `{label: "Помидор"}` because `томат` → stem `томат` exists in `tag_aliases`.

### 7.4 Result filtering (selected tags → recipes)

Default mode is **AND**:

```sql
-- AND: recipes that have all selected tags
SELECT r.* FROM recipes r
 JOIN recipe_tags rt ON rt.recipe_id = r.id
 WHERE rt.tag_id IN (:ids)
 GROUP BY r.id
HAVING COUNT(DISTINCT rt.tag_id) = :n
 ORDER BY r.created_at DESC;

-- OR (mode toggle): recipes with any of the selected tags
SELECT DISTINCT r.* FROM recipes r
 JOIN recipe_tags rt ON rt.recipe_id = r.id
 WHERE rt.tag_id IN (:ids)
 ORDER BY r.created_at DESC;
```

---

## 8. IPC surface (preload → main)

```ts
window.api = {
  vault: {
    getCurrent(): Promise<VaultInfo | null>
    pick(): Promise<VaultInfo | null>     // opens native dialog
    open(vaultPath: string): Promise<VaultInfo>
    openFolder(): Promise<void>
  },
  recipes: {
    list(): Promise<RecipeSummary[]>
    filterByTags(tagIds: number[], mode: 'and' | 'or'): Promise<RecipeSummary[]>
    get(id: string): Promise<RecipeFull | null>     // includes tags
    setTag(id: string, tagId: number, on: boolean): Promise<void>
    delete(id: string): Promise<void>
    pickFiles(): Promise<string[]>                  // image paths
    pickFolder(): Promise<string[]>                 // image paths, recursive
    ingest(paths: string[]): Promise<void>          // photos
    addFromUrl(url: string): Promise<void>          // web page
    openSource(id: string): Promise<void>           // stored http/https URL, system browser
    onProgress(cb: (p: IngestProgress) => void): () => void  // 'ingest:progress', keyed by path or URL
  },
  tags: {
    suggest(prefix: string, limit?: number): Promise<TagSuggestion[]>  // §7.3
    list(kind?: TagKind): Promise<TagWithAliases[]>
    create(input: { label: string; kind: TagKind; aliases?: string[] }): Promise<number>
    update(id: number, patch: { label?: string; kind?: TagKind; disabled?: boolean }): Promise<void>
    addAlias(tagId: number, surface: string): Promise<void>            // raw surface, backend stems
    removeAlias(aliasId: number): Promise<void>
    delete(id: number): Promise<void>
  },
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>): Promise<void>
  }
}
```

All FS / DB / stemming work happens in main, OCR in the AI service main starts. Renderer only renders.

---

## 9. Error handling & edge cases

- **Vault that cannot be opened** (permissions, drive unplugged, a newer schema or database version) → the reason is shown on the first-run screen or under "Switch vault…" in Settings, and the vault that was open stays open; a refused vault is not remembered for the next start.
- **Picture file deleted externally** → `missing=1`, the recipe is hidden from Search.
- **AI service crash** → the photo it was reading fails (FR-I5); the next photo starts a new service. After 3 failed starts in a row photos fail with "AI service unavailable" until the app restarts.
- **Duplicate import** (same SHA-256, or same web URL per FR-I7) → the item shows "Duplicate" with a link to the existing recipe.
- **Unusable URL** (not a valid web address, not http/https, site unreachable, HTTP error, not a web page, too large, timed out, too complex to read, no recipe text) → the item shows the reason; nothing is saved.
- **Schema version newer than app** → refuse to open vault, prompt to update app.
- **Tag with zero recipes** → still shown in the Settings tag library and in the search dropdown. A disabled tag stays in the library but is hidden from the dropdown and never matched.
- **Conflicting alias** (user tries to attach `помидор` to two different tags) → reject with explanation pointing to the existing owner.

---

## 10. Out of scope for v1 (proposed v2 backlog)

1. **Free-text search over `recipes.text`** with FTS5 + Russian Snowball + trigram fallback. Schema is already ready — just add the virtual table and query parser.
2. **Smarter tag extraction**: confidence thresholds, contextual disambiguation (`перец` near `чили` → chili-pepper tag rather than generic pepper).
3. **Stopword list** for universal pantry items (соль, сахар) editable in Settings.
4. **Ingredient quantities** parsed from recipe text (`2 ст. л.`, `300 г`).
5. **Meal scheduling** calendar; export as iCal.
6. **Shopping list** from a multi-recipe selection.
7. **Nutrition lookup** against an open food DB; cached locally.
8. **Perceptual-hash dedupe** (pHash via `sharp.raw()` + bit-distance).
9. **Export/import** (zip vault).
10. **Multiple vaults** with a quick switcher.
11. **Bulk OCR re-run** after upgrading the OCR models.
12. **Mobile read-only viewer** (PWA pointed at a shared folder).
