# CLAUDE.md

Guidance for future Claude Code sessions working in this repo. Read `docs/SPECS.md` for the full picture (`docs/IMPLEMENTATION_PLAN.md` is the original v1 phase plan and is not kept current); this file is the quick orientation.

## What this is

**Meal Planner** — a local-first Electron + React + Tailwind desktop app. Users add recipes as photos (OCR'd in the app) or by web page URL (fetched and extracted in main); web recipes are **auto-tagged** from a curated Russian-first dictionary, photo recipes get the products Gemini finds as tags, and both are found by tag-based search via a multi-select combobox.

No server, no accounts, no telemetry; photo OCR runs in a local Python service (`ai-service/`) that Electron starts and stops with the app, and that sends each photo's OCR text (never the image) to Gemini to clean it; the app itself goes online only to fetch the page and dish image of a URL the user adds. Everything lives in the vault folder the user picks on first run. **Russian-first**: OCR is Cyrillic-only (PaddleOCR `eslav` recognizer — see pitfalls), tag library and matching are morphology-aware (Snowball Russian stemmer).

## Boundaries

The renderer never touches `fs`, `path`, sqlite, or `child_process`. All side effects go through IPC.

The AI service (`ai-service/`, Python) owns no data: it is given a vault picture path by main and returns its text, and cleans that text (Gemini) when main sends it back. Main keeps the database and builds every vault path. `src/main/ai/service.ts` owns its process (per-launch token, `127.0.0.1` only, exits when main closes its stdin); see [`ai-service/README.md`](ai-service/README.md) for setup.

## Conventions

- **TypeScript everywhere**; no `.js` in `src/`.
- **IPC handlers** live in `src/main/ipc/<domain>.ts`; mirror each type in `src/shared/api.d.ts` and wire it in `src/preload/index.ts` and `src/renderer/src/lib/ipc.ts`.
- **Electron practices**: follow the `electron-best-practices` skill (security defaults, typed IPC). Packaging is **`electron-builder`** (`build` block in `package.json`, native modules via `asarUnpack`); ignore the skill's Electron Forge advice.
- **DB writes go through prepared statements**, wrapped in a transaction when touching > 1 row.
- **Vault paths**: never persist absolute paths inside `recipes` rows — store the id/ext and reconstruct paths from the current vault root. (Survives folder-rename and OS-reinstall.)
- **No comments narrating WHAT** — code names should carry that. Comment WHY only when it's non-obvious.

## Communication

Use the `caveman` skill (default `full` intensity) for all conversational replies in this repo to save tokens. Code, commit messages, PR descriptions and docs are written normally — caveman style applies to chat only.

## Git workflow

### Commit messages — Conventional Commits

```
<type>(<scope>): <subject>

<body>

<footer>
```

- **Type** — one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **Scope** — optional, the area touched. This repo's usual scopes: `ocr`, `web`, `tags`, `db`, `ipc`, `vault`, `ui`, `seed`, `e2e`.
- **Subject** — imperative mood, lower case, no trailing period, ≤ 72 chars.
- **Body** — the _why_, not the what. Wrap at 72 columns.
- **Breaking changes** — append `!` after the type/scope and add a `BREAKING CHANGE:` footer. A `schemaVersion` bump is always breaking.

```
feat(ocr): reconstruct column order from word geometry

tesseract.js defaults to PSM 6, which does no layout analysis and reads
multi-column pages straight across the columns.

fix(tags): stop печень matching Десерт via the печенье stem
docs(claude): record the OCR page-segmentation invariant
feat(db)!: add tag_aliases.match_mode

BREAKING CHANGE: schemaVersion 1 → 2; older builds refuse the vault.
```

- Keep the `Co-Authored-By:` trailer on assistant-authored commits.
- One logical change per commit; do not mix a refactor with a behaviour change.

## Data flow cheatsheet

Tabs are **Search** (default) · **Add** · **Settings** (`routes/layout.tsx`); `/first-run` has none.

1. Recipes are added from the Add tab only (drag-and-drop was removed on purpose). "Add files" / "Add folder" → `recipes.pickFiles()` / `recipes.pickFolder()` (recursive) → `recipes.ingest(paths)`. "Add from URL" → `recipes.addFromUrl(url)`.
2. Photo path (`ingest/pipeline.ts`): hash → dedupe on `sha256` → copy to `pictures/` → thumb to `thumbs/` → OCR (`ocr/client.ts` → `ai/service.ts` → `POST /ocr` in `ai-service/`: PaddleOCR layout pipeline → rows → `assemble.py` de-hyphenates and repairs; if OCR fails the photo fails and its files are removed) → **Gemini cleaning** (`ai/clean.ts` → `POST /clean`: cleaned Markdown text, title, products; if it fails the photo fails and its files are removed) → **`tags/resolve.ts` turns the products into tag IDs** (label, stem set, one `/synonyms` call for the rest, new tags as `source='user'`) → INSERT `recipes` (`type='ocr'`) + `recipe_tags`. Photos get no dish-type or cuisine tags yet.
3. Web path (`web/save.ts`): `web/fetch.ts` (through `web/electronFetcher.ts`) → `web/extract.ts` (JSON-LD → microdata → Readability) → one dish image saved into the vault (failure is non-fatal) → the same `extractTags` → INSERT `recipes` (`type='web'`) + `recipe_tags`.
4. Both paths emit `ingest:progress`, keyed by `source` (file path or URL). `useIngestStore` subscribes on the first add and stays subscribed, runs photo batches one at a time, and reloads `useRecipesStore` after each add.
5. Search: user types in the `TagCombobox` → IPC `tags.suggest(prefix)` returns canonical tags (label only, never aliases) → user picks tags → `useTagFilterStore` holds selected IDs → IPC `recipes.filterByTags(ids, mode)` returns the matching recipes. **AND is the default** mode; OR is a toggle.
6. `/recipe/:id` is read-only apart from tag chips and Delete. "Open original" calls `recipes.openSource(id)`: main looks the URL up itself and re-checks that it is http/https.

## Tag search

See [`src/main/tags/CLAUDE.md`](src/main/tags/CLAUDE.md) for the tag model, normalizer rule and matcher behaviour.

## What lives where in the vault

```
<vault>/meal-planner.db        # SQLite (with -wal/-shm in WAL mode)
<vault>/pictures/<id>.<ext>    # photo originals and web dish images
<vault>/thumbs/<id>.webp       # 512px webp thumbs
<vault>/vault.json             # { schemaVersion, createdAt, appVersion }
```

`<id>` is 12 base64url characters (`services/id.ts`).

There are two version numbers, and **schema 7 = `user_version` 1**:

- `vault.json` `schemaVersion` — `CURRENT_SCHEMA_VERSION` in `vault/manager.ts`, now **7**. It gates opening: a newer vault is refused; a vault older than `OLDEST_KEPT_SCHEMA_VERSION` (7) has **its database, `pictures/` contents and `thumbs/` contents deleted** and is recreated, with no dialog and no backup.
- SQLite `PRAGMA user_version` — how many entries of `MIGRATIONS` (`db/migrations.ts`) have run, now **1**: entry 0 creates the whole schema.

## Schema cheatsheet (SPECS §6)

- `recipes` — one row per recipe, `type` ∈ `ocr | web`.
  - Unique: `sha256` (photos) and `source_url` (web, normalised). `CHECK`s require `source_url` for `web`, and `sha256` + `ext` for `ocr`.
  - `ext` is NULL for a web recipe without an image (`width`/`height`/`bytes` are then 0): `recipe-thumb://full/<id>` answers 404, `reconcile` skips the row, the card shows the title.
  - `title` (photo: Gemini's, else the file name; web: from the page, may be NULL) and `text` (machine text: the Gemini-cleaned Markdown of a photo, or the recipe taken from the page) are what tagging reads.
  - `ingredients` / `steps` — JSON `string[]`, filled only from a page's structured data; either may be NULL. A web recipe has `text` with or without them.
- `tags` — canonical concepts. `label` is the UI text. `kind` ∈ `ingredient | dish_type | cuisine | user`. `source` ∈ `builtin | user`. Built-in rows are flagged `disabled`, never deleted.
- `tag_aliases` — every recognized form (already stemmed) that resolves to a tag. `is_primary=1` for the one that matches the canonical label. Multi-word aliases stored as space-joined stems. `match_mode` ∈ `stem | exact`; `exact` rows are matched against the raw normalized surface (no stemming) and exist for words the stemmer collapses onto a homonym.
- `recipe_tags` — M:N. `source` ∈ `ocr | user`; `ocr` means machine-extracted, web recipes included. `confidence` is normalized occurrence weight at ingest (1.0 for user-set).
- `recipe_tag_suppressions` — per-recipe "don't re-add this machine tag when this recipe is tagged again." Written when a user removes a machine-extracted chip.

Seed re-application on upgrade is **strictly additive**: insert missing built-in slugs/aliases; never overwrite, delete, or re-enable user-disabled rows.

## Common pitfalls to avoid

- **Don't import `better-sqlite3` or `sharp` in the renderer** — they're native modules and only work in main. The renderer will compile fine and crash at runtime.
- **Don't use `file://` URLs** for images — main serves them through the custom protocol (`recipe-thumb://thumb/<id>`, `recipe-thumb://full/<id>`) so the renderer's strict CSP and origin rules don't fight you. Web images are downloaded into the vault, never hot-linked.
- **Don't trust paths built from ids**. Handlers build vault file paths from a recipe id and its stored ext, and any path that is meant to point into the vault must be checked to stay within the current vault root. `recipes:ingest` (photos to copy in) and `vault:open` (the folder to open) take user-picked paths from outside the vault by design.
- **`recipes.text` is machine output.** There is no recipe editing: the view is read-only apart from tags and Delete.
- **Don't show alias surface forms in the UI.** The dropdown, the chips, the tag library — all display `tags.label`. Aliases are an implementation detail of matching. (See SPECS §3.4 FR-S2.)
- **Don't write a second Russian normalizer.** Every code path that compares Russian text against the tag library must go through `src/main/tags/normalize.ts`. Duplicating the rules (a stemmer call here, a `ё→е` there) silently breaks recall.
- **Don't assume a stem uniquely identifies a word.** `печень` (liver) and `печенье` (cookie) both stem to `печен`; `сладкий` and `сладкое` both to `сладк`. When a seed alias collides with a common word, move it to `exact_aliases` (matched verbatim) rather than deleting it.
- **Schema v7 recreated the DB from scratch;** v2–v6 migrations no longer exist, their end state lives in `resources/seed-tags.yaml`. Retiring a built-in tag disables it (`tags.disabled = 1`), never deletes it; the matcher skips disabled tags as well as disabled aliases, so new adds stop applying it. Картофель, Лук, Бекон, Петрушка, and Дрожжи are in the seed at explicit user request (see the header comment there).
- **The legacy reset deletes only files the old database records.** A vault older than schema 7 loses its database and exactly the `pictures/<id>.<ext>` and `thumbs/<id>.webp` named by validated rows of its old `recipes` table (`vault/manager.ts`). A `pictures/` or `thumbs/` that is itself a link is skipped. Never empty or recurse into a vault folder: a vault in the home folder on a case-insensitive file system makes `pictures/` the user's own photo library.
- **Rebuilding a table with `foreign_keys=ON` cascade-deletes its children.** `initDb` turns foreign keys on before migrations run, so a migration that drops and recreates `recipes` or `tags` (SQLite's rename-and-copy recipe) silently deletes every `recipe_tags` and `recipe_tag_suppressions` row through `ON DELETE CASCADE`. Prefer `ALTER TABLE`; otherwise turn foreign keys off outside the migration's transaction, where the pragma is a no-op.
- **Don't re-add bare `перец`, bare `масло`, or a `Соль` tag to the seed.** All three were removed deliberately: unqualified `перец` means Чёрный перец (Болгарский перец requires `сладкий`/`болгарский`), unqualified `масло` matches nothing so it cannot swallow `оливковое масло`, and Соль appears in nearly every recipe so it carries no filtering value.
- **Editing `resources/seed-tags.yaml` cannot remove anything from an existing vault.** The seed loader is additive by design, so deletions and alias re-assignments need a migration that disables the old `source='builtin'` rows. A rules change reaches only recipes added afterwards.
- **Don't delete built-in tags or aliases on seed re-apply.** Only insert missing ones; respect `disabled` flags. User trust depends on this.
- **Don't hand `sharp` the path of a file that may need deleting.** Read it into a Buffer first (`services/thumbnailer.ts`; the AI service reads bytes too): libvips keeps files open, and Windows then refuses to delete them.
- **Don't let the vault switch during an add** — the database being written to closes, and queued photo batches land in the new vault. Settings disables "Switch vault…" while `useIngestStore.running`; the guard is renderer-only, so any new way to switch needs it too.

### Web recipes

- **Don't fetch with `net.fetch`.** Its response reports a wrong `url`, and a redirected recipe is deduplicated by the address the redirect ends on. `web/electronFetcher.ts` is built on `net.request` (GET only). Unit tests fake Electron, so only the e2e redirect flow proves this for real.
- **URLs from the user and from pages are untrusted.** `web/fetch.ts` refuses anything but http/https before the fetcher runs, and caps time (20 s), page size (5 MB) and image size (15 MB). No site JavaScript runs.
- **Dedupe rule** (`web/save.ts`): the normalised input URL is looked up before fetching. The stored `source_url` is the page's canonical link when it is on the same host (ignoring `www.`) and is not the front page, otherwise the normalised final URL. Before saving, both the final URL and the one to be stored are looked up, and a lost insert race also reports `duplicate`. `normalizeUrl` (`web/url.ts`) drops the fragment, tracking params and trailing slashes but keeps the rest of the query as is (it can be the recipe id, or percent-encoded windows-1251). The page is fetched from the input URL, not the normalised one.
- **Parse pages with `parseDocument` (`web/text.ts`).** linkedom keeps attribute names as written (React writes `itemProp`), so it lowercases `item*` names — in place, because remove-and-re-add is quadratic.
- **Readability mutates the DOM — parse a fresh document for it.** It also needs a complete `<html>`/`<body>` skeleton, which linkedom does not add (`parseUnderHtml`, `gatherIntoBody`), and the element, node and depth limits in `web/extract.ts`, because it runs on the main process.
- **Page markup can be hostile.** Walk text with an explicit stack (deep nesting overflows recursion) and keep regexes and DOM loops linear.
- **Web fixtures are raw page bytes, two of them windows-1251** (`web/__tests__/fixtures/*.html`) — keep them `-text` in `.gitattributes` and listed in `.prettierignore`.

## Testing

- **Unit, Python and e2e tests must be green before a PR is created.** `python -m uv run --directory ai-service pytest`, `npm test -- --run` and `npm run test:e2e` run in the husky `pre-push` hook and block the push on any failure; run them yourself before opening a PR. Never bypass with `--no-verify`.
- **The Python service needs its venv and models** (`ai-service/README.md`) for pytest, e2e and photo adding in dev. Installed builds do not bundle it yet, so they report "AI service unavailable" for photos.
- **No test calls Gemini.** Python tests use fakes, and e2e starts the app with `MEAL_AI_CLEANER=fake`. `npm run eval:dump` and `npm run eval:clean` (hand-cleaned eval cases, git-ignored) call it, by hand only.
- **E2E tests** live in `e2e/` and use Playwright's Electron API (`_electron.launch`) against the built app (`npm run test:e2e` builds first). Point them at a temp vault and temp `userData`, never the real one. Keep the suite to a few smoke flows.
- **Never try the app out on a real vault or the real `userData`:** opening a vault older than schema 7 deletes its database and the photos that database records.
- No test touches the real network: web extraction runs on saved fixtures, the e2e URL flow on a local HTTP server.
- `npm run coverage` runs Vitest with v8 coverage (report in `coverage/`, git-ignored).
- **Project-wide coverage must be at least 70%** (statements, branches, functions, lines). Check the report before finishing; don't merge work that lowers it.
- Renderer components, routes and stores are tested with **React Testing Library** (`@testing-library/react`, `user-event`). Opt each file into jsdom with a `// @vitest-environment jsdom` docblock; main-process tests stay on the default node environment.
- Test the real handler or module, not a re-implementation of its SQL or logic.

## When making changes

- Schema change → append a migration to `MIGRATIONS` (the next one takes `user_version` 1 → 2; never edit an existing entry), bump `CURRENT_SCHEMA_VERSION`, leave `OLDEST_KEPT_SCHEMA_VERSION` alone (raising it deletes users' recipes), and write a test that runs old → new on a fixture vault. `vault.json` is only written when a vault is created or recreated, so the same change must also rewrite its `schemaVersion` for existing vaults once the migration succeeds; otherwise older builds will not refuse them.
- New IPC handler → add to `shared/api.d.ts`, `preload/index.ts` and `lib/ipc.ts`, validate inputs, write a Vitest unit for the main-side handler.
- New UI screen → add a route (under the `Layout` route in `App.tsx` for the tab bar), lazy-load it, follow the existing Tailwind patterns.
- Touching `tags/normalize.ts` → assume **every existing alias and recipe tag becomes stale**. Add a migration that re-normalizes `tag_aliases.lemma` and triggers a re-tag run, or leave the algorithm alone.
- Adding to `resources/seed-tags.yaml` → add slug + canonical label + aliases (raw surface forms; the seed loader stems them). Pick a stable slug; aliases can change, slug cannot.

## OCR

See [`src/main/ocr/CLAUDE.md`](src/main/ocr/CLAUDE.md) for the engine, pipeline and pitfalls.

## Gotchas found in Phase 1

- React 19 removed the global `JSX` namespace. Use `React.JSX.Element` for explicit return types (or omit the return type and let TypeScript infer). Already applied to `App.tsx`.

## Gotchas found in Phase 2

- `src/shared/api.d.ts` and `src/preload/index.d.ts` must both end with `export {}` to be treated as modules, making `declare global { interface Window { ... } }` a proper ambient augmentation.
- `@ts-expect-error` (unlike `@ts-ignore`) causes a compile error if the suppressed line has NO type error. Use `@ts-ignore` only to silence; use `@ts-expect-error` when you want TypeScript to enforce that the line IS erroneous.
- **Do NOT import `@electron-toolkit/preload` in the preload script.** It is listed in `dependencies` and gets externalized by `externalizeDepsPlugin`, which means the bundled preload tries `require('@electron-toolkit/preload')` at runtime. In `sandbox: true` mode, `require` of npm packages fails silently inside a `try/catch`, leaving `window.api` undefined in the renderer. The preload only imports `contextBridge` and `ipcRenderer` from `'electron'` — both are always available as Electron built-ins.

## General

- If user ask to do something in a particular way and with high effect on the project, check if there is a simpler/quicker/better/more efficient way to do it and present alternatives to user, rather than just doing it the way was asked.
- Do not break encapsulation: this system needs to be maintainable and subsystems need to communicate with each other through well-defined interfaces without cheating
- Do not overcomplicate the project, keep implemetation as simple as possible according to specs
- Always ask user approval on adding new dependencies, explain user reason for adding
- But do not implement custom logic inside the project if there is a library for this
- **Search for a library before writing infrastructure code.** Before implementing request handling, retries, rate limiting, parsing, scheduling, validation or similar generic logic, look for an appropriate maintained library (the stack's own, then npm/PyPI) and use it instead of writing it in the codebase. Check what the libraries already in the project provide first. If a new dependency is the right answer, ask for approval with the reason (rule above); if none fits, say what you looked at before writing custom code.
