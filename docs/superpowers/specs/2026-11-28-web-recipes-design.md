# Web recipes by URL + app restructure — design

Date: 2026-11-28
Status: draft, awaiting approval

## 1. Intent

Today Meal Planner only knows recipes that start life as a photo (OCR'd
into text, auto-tagged). The user also saves recipes they find on Russian
cooking sites and wants those in the same collection, searchable by the
same tags, readable on screen while cooking.

At the same time the app shell is reorganised: adding recipes moves off
the gallery onto its own screen, and the app gets top-level tabs.

Long-term context (not in scope, but shapes choices): the app is heading
toward an AI agent with RAG over the user's recipes, similar-recipe
search, preference memory and recipe generation. Keeping structured
recipe data (ingredients, steps) where the source offers it is cheap now
and valuable later.

## 2. Goals

1. **Add from URL.** Paste a recipe page URL → the app fetches it,
   extracts title, one dish image, and the recipe text, saves the image
   into the vault, runs the existing tag matcher, stores one row in
   `recipes`.
2. **Extraction like a read-later app.** Main recipe content only — no
   ads, nav, comments, related-recipe blocks.
3. **One image per web recipe**: the finished dish — usually the first
   image of the main content.
4. **Title extracted from the page.**
5. **Both recipe kinds in one table**, distinguished by a `type` column;
   web recipes are unique by URL.
6. **Same tag extraction** (`tags/matcher.ts` `extractTags`) for web
   recipes as for photo recipes.
7. **App navigation**: top tabs **Search** (default) · **Add** ·
   **Settings**.
8. **Add screen**: "Add from URL" (input + button), "Add files",
   "Add folder".
9. **Search screen** = today's gallery minus: the "My Recipes" label,
   drag-and-drop, the drop-hint/format text, the "+ Add Recipes" button,
   "Switch vault" (moved to Settings — it already exists there) and the
   "Settings" link (now a tab).
10. **Unified, read-only recipe view**: picture, title, tags, text.
    - Photo recipe: image is the main part, text secondary.
    - Web recipe: text is the main part, image secondary.
    - No OCR info (confidence/lang line), no "Re-run OCR", no
      title/notes/text editing.

## 3. Non-goals

- Editing recipes (title, text, notes). The view is for cooking from the
  screen.
- JavaScript-rendered sites, login walls, cookie-consent walls (see
  Approach B, deferred).
- Multiple images per web recipe, image galleries, step photos.
- Parsing quantities/units out of ingredients (v2 item).
- Free-text search over recipe text (v2 item).
- Migrating existing vault data (see §6.1 — the DB is recreated).
- Drag-and-drop anywhere in the app — removed entirely.

## 4. Anti-goals

- Storing a page's ads, share buttons, comments or "you may also like"
  text in the recipe — that pollutes tag extraction as well as the view.
- Running site JavaScript or loading third-party trackers inside the app.
- Persisting absolute paths in `recipes` rows (vault convention).
- A second Russian normaliser for web text — everything goes through
  `extractTags` → `tags/normalize.ts`.
- Showing alias surface forms in the UI (existing rule).

## 5. Constraints

- Electron security model as today: renderer never touches
  `fs`/`net`/sqlite; all side effects through typed IPC; inputs validated
  in main. CSP stays as is — web images are served from the vault through
  the existing `recipe-thumb://` protocol, never hot-linked.
- TypeScript only; IPC handlers in `src/main/ipc/<domain>.ts`, types in
  `src/shared/api.d.ts`; DB writes via prepared statements in a
  transaction when > 1 row.
- Tests green (`npm test -- --run`, `npm run test:e2e`), coverage ≥ 70%.
- Real sites the user saves from (all checked 2026-11-28, all serve the
  recipe in static HTML — no JS needed):

  | Site                                          | Structured data      | Notes                                                                   |
  | --------------------------------------------- | -------------------- | ----------------------------------------------------------------------- |
  | gastronom.ru/recipe/7843/…                    | JSON-LD `Recipe`     | UTF-8                                                                   |
  | iamcook.ru/showrecipe/14971                   | JSON-LD `Recipe`     | UTF-8                                                                   |
  | 1001eda.com/tushenye-kabachki-s-myasom        | Microdata `itemprop` | `og:image` is a 150×150 thumb — must prefer `itemprop="image"`          |
  | povarenok.ru/recipes/show/91134/              | Microdata `itemprop` | **windows-1251**                                                        |
  | russianfood.com/recipes/recipe.php?rid=136173 | **none**             | **windows-1251**; has `og:image`, `<h1>`; query string is the recipe id |

## 6. Decisions made

### 6.1 Database: drop and recreate, no migration

The user decided that at this stage the DB is recreated rather than
migrated.

- Squash `src/main/db/migrations.ts` to a single migration that creates
  the new schema (§6.2). Existing v2–v6 entries are removed;
  `resources/seed-tags.yaml` already reflects their end state (no Соль,
  Соус, Чёрный перец, no bare перец/масло, v6 deletions absent), so a
  fresh seed reproduces the current dictionary.
- `CURRENT_SCHEMA_VERSION` in `vault/manager.ts` → **7**.
- Opening a vault whose `vault.json.schemaVersion < 7`:
  1. delete `meal-planner.db` and its `-wal`/`-shm` (user decision: no
     data worth keeping; no backup copy);
  2. before that, delete only the files the old database records
     (ruling R14, final review): read `id, ext` from its `recipes`
     table, keep rows whose id matches `^[A-Za-z0-9_-]{12}$` and whose
     ext is jpg, jpeg, png or webp, and unlink `pictures/<id>.<ext>` and
     `thumbs/<id>.webp` when they are regular files. Never recurse, never
     follow links: a `pictures/` or `thumbs/` that is itself a link is left
     untouched. With no readable database (missing, corrupt, no
     `recipes` table) nothing is deleted from `pictures/` or `thumbs/`.
     A vault in the home folder on a case-insensitive file system makes
     `pictures/` the user's own photo library, so emptying the folder is
     not safe. The files go first, the database next, `vault.json` last,
     so an interrupted reset is repeated in full;
  3. recreate the DB, seed, and rewrite `vault.json` with
     `schemaVersion: 7`.
     No confirm dialog.
- User-created tags/aliases and suppressions in old vaults are lost. Accepted
  as part of "drop and recreate".
- Commit as `feat(db)!:` with a `BREAKING CHANGE:` footer.
- Update CLAUDE.md: the migration-v6 pitfall paragraph and the v3
  references become history; schema cheatsheet gets the new columns.

### 6.2 Schema — `recipes`

```sql
CREATE TABLE recipes (
  id           TEXT    PRIMARY KEY,                -- nanoid-style, as today
  type         TEXT    NOT NULL CHECK(type IN ('ocr','web')),
  source_url   TEXT    UNIQUE,                     -- web only; normalised (§6.5)
  sha256       TEXT    UNIQUE,                     -- ocr only; dedupe of photos
  ext          TEXT,                               -- NULL when a web recipe has no image
  width        INTEGER,
  height       INTEGER,
  bytes        INTEGER,
  title        TEXT,
  text         TEXT,                               -- display text: OCR output, or web text
  ingredients  TEXT,                               -- JSON string[]; web structured only
  steps        TEXT,                               -- JSON string[]; web structured only
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  missing      INTEGER NOT NULL DEFAULT 0,
  CHECK (type <> 'web' OR source_url IS NOT NULL),
  CHECK (type <> 'ocr' OR (sha256 IS NOT NULL AND ext IS NOT NULL))
);
```

- `ocr_text` → renamed `text` (holds machine text for both types; there
  is no human-edited text any more). `notes`, `ocr_lang`, `ocr_conf` are
  dropped — nothing displays or edits them.
- `ingredients`/`steps` are filled only when structured data was found;
  `text` is always filled (for structured pages it is the rendered
  "ingredients + steps" text, so tagging and Retag-all have one column to
  read).
- `tags`, `tag_aliases` (with `match_mode`), `recipe_tags`,
  `recipe_tag_suppressions` unchanged. `recipe_tags.source` stays
  `'ocr' | 'user'` — `'ocr'` means "machine-extracted", web included.
- Indices as today plus `source_url` (implicit via UNIQUE).

### 6.3 Web extraction — Approach A (chosen)

All in main, new module `src/main/web/`:

1. **Fetch** with Electron `net.fetch`: http/https only, browser-like
   User-Agent, redirects followed, timeout (~20 s), body cap (~5 MB).
2. **Decode**: charset from `Content-Type` header → `<meta charset>` /
   `http-equiv` → UTF-8. Must handle windows-1251 (`TextDecoder` with
   Electron's full ICU).
3. **Parse** into a DOM with **linkedom** (no JS execution).
4. **Extract, first tier that yields a recipe wins:**
   1. **JSON-LD**: every `<script type="application/ld+json">`, handling
      arrays and `@graph`, `@type` as string or array containing
      `Recipe`. Take `name`, `image` (string | string[] | ImageObject |
      ImageObject[]), `recipeIngredient[]`, `recipeInstructions`
      (string | HowToStep[] | HowToSection[] with `itemListElement`).
   2. **Microdata**: element with `itemtype` ending `schema.org/Recipe`;
      `itemprop` = `name`, `image` (`src`/`content`/`href`),
      `recipeIngredient` (or legacy `ingredients`), `recipeInstructions`
      (split into steps by child elements / `HowToStep` / line breaks).
   3. **Readability** (`@mozilla/readability`) on the DOM → main
      article content as text (paragraph/list structure kept as line
      breaks). No `ingredients`/`steps` columns in this case.
5. **Title**: structured `name` → `og:title` → first `<h1>` → `<title>`
   with a trailing " | Site" / " — Site" suffix stripped. HTML entities
   decoded, whitespace collapsed.
6. **Image** (exactly one, the dish): structured `image` (first entry) →
   `og:image` → first `<img>` inside the Readability content. Relative
   and protocol-relative URLs (`//www.russianfood.com/…`) resolved
   against the page URL.
7. **Text cleanup**: strip tags/entities, collapse whitespace, drop empty
   lines. For structured recipes, `text` =
   `Ингредиенты` + bullet list + `Приготовление` + numbered steps
   (builder may choose the exact headings).

### 6.4 Saving a web recipe

1. Normalise URL (§6.5); if a row with that `source_url` exists → report
   `duplicate` with the existing recipe id. After fetching, also check the
   page's final URL and `<link rel="canonical">` (normalised) before
   inserting.
2. Download the image via `net.fetch` (must be `image/*`, size cap
   ~15 MB). Re-encode with sharp to jpg/png/webp if it is another format
   (avif, gif…). Save to `<vault>/pictures/<id>.<ext>`; thumbnail to
   `<vault>/thumbs/<id>.webp` via the existing thumbnailer. Image
   failures are **non-fatal**: the recipe is saved with `ext = NULL`.
3. Tags: `extractTags(db, title + '\n' + text)` — same as photo ingest.
4. INSERT `recipes` + `recipe_tags` in one transaction. On insert failure
   delete the files written in step 2.
5. Report progress over the existing `ingest:progress` channel (new
   statuses such as `fetching`, `extracting`, `image`; `IngestProgress`
   keyed by a generic source string — URL or file path).

### 6.5 URL normalisation (dedupe key)

Lowercase scheme and host, drop the fragment, drop `utm_*`/`fbclid`/
`gclid`/`yclid` query params, drop a trailing slash on the path (except
root). **Keep the rest of the query** — russianfood identifies recipes by
`?rid=`. `www.` is kept as is (not stripped).

### 6.6 Navigation & screens

Routes (hash router as today):

- `/search` — gallery (default after a vault is loaded; `Root` redirects
  here instead of `/gallery`).
- `/add` — Add screen.
- `/settings` — Settings (existing screen; already has Switch vault and
  Open vault folder).
- `/recipe/:id` — recipe view, with a back affordance to Search.
- `/first-run` — unchanged, no tabs.

A shared layout renders the top tab bar (Search · Add · Settings) for
all routes except `/first-run`; the active tab is highlighted; the
recipe view sits under the Search tab.

**Add screen** (sketch):

```
┌ Search   [Add]   Settings ─────────────────────────────┐
│                                                        │
│  Add from URL                                          │
│  [ https://…                              ] [ Add ]    │
│                                                        │
│  [ Add files ]   [ Add folder ]                        │
│                                                        │
│  Progress                                              │
│  ragu-po-provanski              Done  → Open           │
│  IMG_2041.jpg                   OCR…                   │
│  91134                          Duplicate → Open       │
└────────────────────────────────────────────────────────┘
```

- "Add folder": folder picker → all jpg/jpeg/png/webp in that folder
  (recursive) → existing photo ingest.
- The progress list moves here from the gallery overlay.

**Search screen**: tag combobox + AND/OR + pills, sort dropdown, recipe
count, virtualised grid — unchanged otherwise. Empty vault: one short
line with a link to the Add tab (no drop hint, no format text). Web
recipes without an image render a title-only card.

### 6.7 Recipe view (read-only)

Both types: title, tag chips, text, Delete (with confirm).

- **Photo (`ocr`)**: large image is the main column; title, chips and
  the OCR text alongside/below as secondary.
- **Web**: text is the main column — ingredients as a list and steps as
  numbered items when structured, otherwise the extracted text; dish
  image smaller (side or header); an "Open original" link that opens
  `source_url` in the system browser (`shell.openExternal` via an IPC
  handler that only accepts http/https URLs belonging to a stored
  recipe).
- Removed: title/notes inputs, Save, OCR text label, OCR
  confidence/lang line, Re-run OCR.
- **Tag chips keep add/remove** (my call — without it a wrong auto-tag
  would permanently skew search; flag if the user disagrees). Removing a
  machine tag still writes `recipe_tag_suppressions`.

### 6.8 IPC surface changes

- Remove: `recipes.update`, `recipes.reOcr`.
- Add: `recipes.addFromUrl(url)`, `recipes.pickFolder()` (returns image
  paths), `recipes.openSource(id)`.
- `RecipeSummary` gains `type`, and `ext` becomes nullable.
- `RecipeFull` loses `notes`, `ocrText`, `ocrLang`, `ocrConf`; gains
  `type`, `sourceUrl`, `text`, `ingredients: string[] | null`,
  `steps: string[] | null`.
- `tags.retagAll` reads `text` (was `ocr_text`) — covers both types.
- `recipe-thumb://full/<id>` returns 404 when `ext` is NULL.
- `reconcile` skips rows with `ext IS NULL`.

## 7. Approaches considered

- **A. Fetch + parse in main (chosen).** `net.fetch` → charset decode →
  linkedom → JSON-LD → microdata → Readability. Fast, runs no site JS,
  loads no ads, small security surface, unit-testable against saved HTML
  fixtures. Fails on JS-rendered pages — none of the user's five sites
  are.
- **B. Hidden sandboxed BrowserWindow** that loads the page and runs the
  extraction script inside it. Handles JS-rendered sites and cookie
  walls, but is slower, loads ads/trackers, and needs more security
  hardening. Deferred; can be added as a fallback behind the same
  extractor interface if a site needs it.
- **C. Structured data only.** Simplest, but russianfood.com has none.
  Rejected.

## 8. Testing

- Unit: extractor tiers against **saved HTML fixtures of the five
  sites** (trimmed if large; `src/main/web/__tests__/fixtures/`),
  asserting title, image URL, ingredients/steps or text, and that known
  ad/related-block text is absent. Charset decoding (windows-1251). URL
  normalisation. JSON-LD shape variants (`@graph`, arrays, HowToSection).
- Unit: web save handler with `net.fetch` stubbed — duplicate by URL,
  duplicate by canonical, image failure is non-fatal, file cleanup on
  insert failure, tags written.
- Unit: DB recreate on an old (schemaVersion 6) fixture vault — old DB
  and `-wal`/`-shm` gone, exactly the recorded pictures and thumbnails
  removed (rows only in the WAL included), foreign files such as
  `IMG_20240101.jpg` and subfolders kept, nothing removed without a
  readable database or for a traversal id, fresh seed, `vault.json` at 7.
- Unit: photo title heuristic against the three OCR fixtures + filename
  fallback when OCR text is empty.
- RTL: tab bar, Add screen, Search empty state, recipe view per type.
- E2E: keep the photo happy path (updated for tabs/Add screen); add one
  add-by-URL flow against a local HTTP server serving a fixture page —
  **no real network in tests**.
- Coverage ≥ 70% project-wide.

## 9. Decided after review

- **Old vault pictures on recreate** → deleted with the DB (§6.1).
  Orphan ingest in `reconcile` stays unimplemented.
- **Photo recipe title** → set at ingest from the **first meaningful OCR
  line**, falling back to the source file name without extension. This
  is an interim heuristic; an LLM will title recipes later, so keep it in
  one small function (`ocr/title.ts` or similar) that is easy to replace.
  "Meaningful" (builder refines with the OCR fixtures): trimmed line,
  mostly letters, at least ~3 letters, not longer than ~80 chars, not
  a quantity/ingredient-looking line (leading digits/units). The title is
  stored in `recipes.title`; there is no UI to edit it.

## 10. Left to the builder

- Exact visual layout of the tab bar, Add screen and both recipe views
  within the existing Tailwind/stone palette.
- Timeouts, size caps, User-Agent string.
- Whether linkedom works with `@mozilla/readability` as-is (verify early;
  fall back to jsdom, already a devDependency, if not).
- Progress status names and copy.
- Module split inside `src/main/web/`.
- Fixture trimming strategy.
