# Web Recipes by URL + Tabbed Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user save recipes from web pages by URL alongside photo recipes, in one table with one tag matcher, behind a new Search · Add · Settings tab shell and a read-only recipe view.

**Architecture:** Main process fetches the page with `net.fetch`, decodes its charset, parses it with linkedom, and extracts title / one dish image / body via JSON-LD → microdata → Readability. The result goes into the existing `recipes` table (recreated schema v7 with a `type` column) and through the existing `extractTags`. The renderer gets a layout route with a tab bar, an Add screen backed by a zustand ingest store, and a type-aware read-only recipe view.

**Tech Stack:** Electron 34, React 19, react-router-dom 7 (hash router), zustand 5, Tailwind 4, better-sqlite3, sharp, **new:** `linkedom@^0.18`, `@mozilla/readability@^0.6`. Tests: Vitest, React Testing Library, Playwright Electron.

**Spec:** `docs/superpowers/specs/2026-11-28-web-recipes-design.md` — read it alongside this plan.

## Global Constraints

- Renderer never touches `fs`/`net`/sqlite; every new side effect is an IPC handler in `src/main/ipc/recipes.ts`, typed in `src/shared/api.d.ts`, wired in `src/preload/index.ts` and `src/renderer/src/lib/ipc.ts`, validating its inputs.
- DB writes via prepared statements; > 1 row → one transaction.
- No absolute paths in `recipes` rows; files are `<vault>/pictures/<id>.<ext>` and `<vault>/thumbs/<id>.webp`.
- All Russian text reaches the tag library only through `extractTags` (`src/main/tags/matcher.ts`).
- `CURRENT_SCHEMA_VERSION = 7`. Old vaults (`schemaVersion < 7`): delete `meal-planner.db`, `-wal`, `-shm`; empty `pictures/` and `thumbs/`; recreate; no dialog, no backup.
- `recipes.type` ∈ `'ocr' | 'web'`; web unique by normalised `source_url`; photo unique by `sha256`.
- Fetch limits: page timeout **20 s**, page body cap **5 MB**, image cap **15 MB**, http/https only. User-Agent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36`.
- Tests never hit the real network.
- Every commit passes the husky pre-commit hook (lint-staged + `npm run typecheck`); `npm test -- --run` and `npm run test:e2e` green before push; coverage ≥ 70% (statements, branches, functions, lines).
- Conventional Commits, scopes `ocr | tags | db | ipc | vault | ui | web | e2e | docs`; `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer. Task 3 is `feat(db)!:` with a `BREAKING CHANGE:` footer.
- Comments explain WHY only.
- UI copy is English (as today); recipe-body section headings are Russian: `Ингредиенты`, `Приготовление`.

## Review Focus

1. **URL pasted sloppily** — surrounding spaces, no scheme (`www.povarenok.ru/recipes/show/91134/`), tracking params. Expect: trimmed, `https://` prepended, normalised, deduped. → Task 4 test `normalizeUrl adds https to scheme-less input`.
2. **URL that is not a recipe page** — 404, PDF/image link, offline. Expect: one `error` progress event with a readable message, no row, no files left. → Task 7 tests `reports an error for a non-html response` and `reports an error when fetch rejects`.
3. **Double submit of the same URL** (double-click Add, or two URLs that redirect to the same canonical). Expect: second becomes `duplicate` pointing at the first recipe, never an uncaught UNIQUE-constraint error. → Task 7 test `maps a source_url UNIQUE conflict to duplicate`.
4. **Structured strings carrying markup** — `&nbsp;`, `<br>`, `<a>` inside JSON-LD ingredients/steps. Expect: clean plain text. → Task 5 test `strips markup and entities from JSON-LD strings`.
5. **Dish image missing, relative, or broken** — protocol-relative `//www.russianfood.com/…`, image 404. Expect: URL resolved absolute; on failure the recipe is still saved with `ext = NULL`, the card shows the title, and `recipe-thumb://` answers 404 without throwing. → Task 6 fixture test (russianfood image absolute), Task 7 test `saves without an image when the image download fails`, Task 3 test `thumb protocol returns 404 for a recipe without an image`.

---

## File Structure

| File                                                                                                | Responsibility                                                               |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `src/main/ocr/title.ts` (new)                                                                       | `titleFromOcr` interim heuristic                                             |
| `src/main/tags/apply.ts` (new)                                                                      | `applyMachineTags` — replace a recipe's machine tags, honouring suppressions |
| `src/main/db/migrations.ts`                                                                         | single v1 migration = full schema                                            |
| `src/main/vault/manager.ts`                                                                         | schema 7, legacy-vault reset                                                 |
| `src/main/vault/reconcile.ts`                                                                       | skip rows without an image                                                   |
| `src/main/protocol/thumb.ts`                                                                        | 404 when `ext` is NULL                                                       |
| `src/main/ingest/pipeline.ts`                                                                       | writes `type='ocr'`, `title`, `text`                                         |
| `src/main/web/url.ts` (new)                                                                         | `normalizeUrl`                                                               |
| `src/main/web/fetch.ts` (new)                                                                       | `Fetcher`, `fetchPage`, `downloadImage`, `decodeHtml`                        |
| `src/main/web/text.ts` (new)                                                                        | `cleanText`                                                                  |
| `src/main/web/structured.ts` (new)                                                                  | `fromJsonLd`, `fromMicrodata`                                                |
| `src/main/web/extract.ts` (new)                                                                     | `extractRecipe` — tier composition, title/image rules, Readability           |
| `src/main/web/save.ts` (new)                                                                        | `saveWebRecipe`                                                              |
| `src/main/web/__tests__/fixtures/*.html` (new)                                                      | the user's five pages, raw bytes                                             |
| `src/main/ipc/recipes.ts`, `src/main/ipc/tags.ts`                                                   | IPC changes                                                                  |
| `src/shared/types.ts`, `src/shared/api.d.ts`, `src/preload/index.ts`, `src/renderer/src/lib/ipc.ts` | typed surface                                                                |
| `src/renderer/src/routes/layout.tsx` (new)                                                          | tab bar + `<Outlet/>`                                                        |
| `src/renderer/src/routes/search.tsx` (renamed from `gallery.tsx`)                                   | Search screen                                                                |
| `src/renderer/src/routes/add.tsx` (new)                                                             | Add screen                                                                   |
| `src/renderer/src/stores/useIngestStore.ts` (new)                                                   | progress list + add actions, survives tab switches                           |
| `src/renderer/src/routes/detail.tsx`                                                                | read-only, type-aware view                                                   |
| `src/renderer/src/routes/settings.tsx`, `root.tsx`, `first-run.tsx`, `App.tsx`                      | shell wiring                                                                 |
| `e2e/happy-path.spec.ts`, `e2e/web-recipe.spec.ts` (new)                                            | smoke flows                                                                  |
| `CLAUDE.md`, `docs/SPECS.md`                                                                        | docs                                                                         |

---

### Task 1: Photo title heuristic

**Files:**

- Create: `src/main/ocr/title.ts`
- Test: `src/main/ocr/__tests__/title.test.ts`

**Interfaces:**

- Produces: `titleFromOcr(text: string, fileName: string): string` — `fileName` is a base name with extension (`IMG_2041.jpg`).

- [ ] **Step 1: Write the failing tests**

```ts
it('takes the first line that reads like a title', () => {
  expect(titleFromOcr('12\n200 г муки\nСвинина с черносливом\nНарежьте мясо', 'a.jpg')).toBe(
    'Свинина с черносливом'
  )
})
it('skips lines with too few letters or that are too long', () => {
  expect(titleFromOcr('—\nаб\n' + 'о'.repeat(81) + '\nБорщ', 'a.jpg')).toBe('Борщ')
})
it('skips quantity lines', () => {
  expect(titleFromOcr('2 ст. л. сахара\n3 шт яйца\nОмлет', 'a.jpg')).toBe('Омлет')
})
it('falls back to the file name without extension', () => {
  expect(titleFromOcr('', 'IMG_2041.jpg')).toBe('IMG_2041')
  expect(titleFromOcr('12\n—', 'pork.two.png')).toBe('pork.two')
})
it('picks a sensible title for each OCR fixture', () => {
  // load the three src/main/ocr/__tests__/fixtures/*.blocks.json, join block texts with '\n'
  // assert each result is a non-empty line of that text and not the file-name fallback;
  // pin the actual strings once seen (snapshot-free: toBe('<observed>'))
})
```

- [ ] **Step 2: Run** `npx vitest run src/main/ocr/__tests__/title.test.ts` — expect FAIL (module not found).

- [ ] **Step 3: Implement `titleFromOcr`.** A line qualifies when, trimmed: ≥ 3 Cyrillic/Latin letters, ≤ 80 chars, letters ≥ 60% of non-space chars, and it does not start with a digit or a fraction (`½`, `1/2`). Return it with internal whitespace collapsed. Fallback: `path.parse(fileName).name`. Keep it one exported function — an LLM replaces it later.

- [ ] **Step 4: Run** the test file — expect PASS.

- [ ] **Step 5: Commit** `feat(ocr): derive a photo recipe title from its ocr text`

---

### Task 2: Shared machine-tag writer (refactor, no behaviour change)

**Files:**

- Create: `src/main/tags/apply.ts`
- Modify: `src/main/ipc/tags.ts` (`tags:retagAll`), `src/main/ipc/recipes.ts` (`recipes:reOcr`)
- Test: `src/main/tags/__tests__/apply.test.ts`

**Interfaces:**

- Consumes: `TagMatch` from `src/main/tags/matcher.ts`.
- Produces: `applyMachineTags(db: Database.Database, recipeId: string, matches: TagMatch[]): void` — deletes the recipe's `source='ocr'` rows, inserts each match not in `recipe_tag_suppressions`, leaves `source='user'` rows alone. Caller owns the transaction.

- [ ] **Step 1: Write failing tests** (real DB via `vaultManager.open` on a temp vault, as in `pipeline.test.ts`): `replaces previous machine tags`, `skips suppressed tags`, `keeps user tags` (a user row for tag X plus a match for X → row stays `source='user'`).
- [ ] **Step 2: Run** `npx vitest run src/main/tags/__tests__/apply.test.ts` — FAIL.
- [ ] **Step 3: Implement** `applyMachineTags`; replace the duplicated loops in `retagAll` and `reOcr` with calls to it.
- [ ] **Step 4: Run** `npx vitest run src/main` — all PASS (existing retag/reOcr tests unchanged).
- [ ] **Step 5: Commit** `refactor(tags): share the machine-tag writer between retag paths`

---

### Task 3: Schema v7 — one recipes table for both types (breaking)

**Files:**

- Modify: `src/main/db/migrations.ts`, `src/main/vault/manager.ts`, `src/main/vault/reconcile.ts`, `src/main/protocol/thumb.ts`, `src/main/ingest/pipeline.ts`, `src/main/ipc/recipes.ts`, `src/main/ipc/tags.ts`, `src/shared/types.ts`, `src/shared/api.d.ts`, `src/preload/index.ts`, `src/renderer/src/lib/ipc.ts`, `src/renderer/src/routes/detail.tsx`, `src/renderer/src/__tests__/helpers.ts`
- Test: `src/main/db/__tests__/migrations.test.ts`, `src/main/vault/__tests__/manager.test.ts`, `src/main/vault/__tests__/reconcile.test.ts`, `src/main/protocol/__tests__/thumb.test.ts`, `src/main/ingest/__tests__/pipeline.test.ts`, `src/main/ipc/__tests__/recipes.*.test.ts`, `src/main/ipc/__tests__/tags.handlers.test.ts`, `src/renderer/src/__tests__/detail.test.tsx`

**Interfaces:**

- Consumes: `titleFromOcr` (Task 1), `applyMachineTags` (Task 2).
- Produces:
  - Table `recipes` exactly as spec §6.2 (columns `id, type, source_url, sha256, ext, width, height, bytes, title, text, ingredients, steps, created_at, updated_at, missing` + both CHECKs). Other tables as today's v1 + `tag_aliases.match_mode` folded into `CREATE TABLE`.
  - `export const machineTagText = (title: string | null, text: string | null): string` in `src/main/tags/apply.ts` → `[title, text].filter(Boolean).join('\n')`. Every caller of `extractTags` for a recipe uses it.
  - `RecipeType = 'ocr' | 'web'`.
  - `RecipeSummary { id; type: RecipeType; ext: string | null; title: string | null; width; height; createdAt; tagCount }`.
  - `RecipeFull { id; type: RecipeType; ext: string | null; title: string | null; sourceUrl: string | null; text: string | null; ingredients: string[] | null; steps: string[] | null; width; height; createdAt; updatedAt; tags: RecipeTag[] }` (`ingredients`/`steps` JSON-parsed in `recipes:get`).
  - IPC `recipes.update` and `recipes.reOcr` removed everywhere (main, preload, api.d.ts, lib/ipc, helpers).

- [ ] **Step 1: Write failing tests**
  - migrations: `creates the v7 recipes table` — `PRAGMA table_info(recipes)` names equal the list above; inserting `type='web'` with NULL `source_url` throws; inserting `type='ocr'` with NULL `sha256` throws; two `type='web'` rows with NULL `sha256` succeed.
  - manager: `resets a schema-6 vault` — temp vault with `vault.json {schemaVersion: 6}`, a dummy `meal-planner.db`, `meal-planner.db-wal`, `pictures/old.jpg`, `thumbs/old.webp` → after `open`: `vault.json.schemaVersion === 7`, `pictures/` and `thumbs/` empty, no `-wal`, DB has seeded `tags` rows and zero recipes; returned `schemaVersion === 7`. `leaves a schema-7 vault untouched` — existing recipe row survives reopen. Update the existing `schemaVersion: 6` expectation to 7.
  - reconcile: `ignores recipes without an image` — `type='web'`, `ext NULL` row stays `missing = 0`.
  - thumb: `thumb protocol returns 404 for a recipe without an image` (`full/<id>` with `ext NULL`).
  - pipeline: existing "stores the recipe" asserts `type === 'ocr'`, `text === 'курица'`, `title === 'курица'` (via `titleFromOcr`), and no `ocr_conf`/`notes` columns are referenced.
  - ipc: `recipes:get` returns `type`, `sourceUrl`, `text`, `ingredients`/`steps` parsed from JSON; `recipes:update`/`recipes:reOcr` are not registered; `tags:retagAll` tags a `type='web'` row from `title + text`.
  - detail.test: no `Save`, no `Re-run`, no `OCR confidence` text; shows `recipe.text`.
- [ ] **Step 2: Run** `npx vitest run` — the new tests FAIL.
- [ ] **Step 3: Implement**
  - `migrations.ts`: replace the array with one migration creating the full schema (keep existing indices; add none for `source_url` — UNIQUE covers it).
  - `manager.ts`: `CURRENT_SCHEMA_VERSION = 7`; in `open`, before `initDb`, when the read `vaultJson.schemaVersion < 7`: `closeDb()`, `fs.rm` the three DB files (`force: true`), empty `pictures/` and `thumbs/` (remove entries, keep dirs), rewrite `vault.json` with `schemaVersion: 7` (keep `createdAt`, current `appVersion`).
  - `reconcile.ts`: select only rows `WHERE ext IS NOT NULL`.
  - `thumb.ts`: `full` with `row.ext == null` → 404.
  - `pipeline.ts`: INSERT `type='ocr'`, `title = titleFromOcr(ocrText, path.basename(srcPath))`, `text = ocrText`; tags via `extractTags(db, machineTagText(title, text))` + `applyMachineTags`.
  - `recipes.ts`: list/filter/get SQL on new columns; delete `update`, `reOcr` handlers; `delete` handler skips the picture unlink when `ext` is NULL.
  - `tags.ts` `retagAll`: `SELECT id, title, text FROM recipes`, tag from `machineTagText`.
  - `detail.tsx`: remove title/notes inputs, Save, Re-run OCR, confidence line; render `title` as heading and `text` read-only. (Layout per type is Task 9.)
- [ ] **Step 4: Run** `npx vitest run` — PASS; `npm run typecheck` — clean.
- [ ] **Step 5: Commit**

```
feat(db)!: recreate the vault schema with a recipe type column

Web recipes need a source URL instead of a file hash, so recipes gain
type, source_url, text, ingredients and steps; notes and OCR metadata
go because the view no longer edits or shows them. Pre-release vaults
hold no data worth migrating, so older vaults are wiped and recreated.

BREAKING CHANGE: schemaVersion 6 → 7; opening an older vault deletes
its database, pictures and thumbs.
```

---

### Task 4: URL normalisation and page fetching

**Files:**

- Create: `src/main/web/url.ts`, `src/main/web/fetch.ts`
- Test: `src/main/web/__tests__/url.test.ts`, `src/main/web/__tests__/fetch.test.ts`

**Interfaces:**

- Produces:
  - `normalizeUrl(raw: string): string` — throws `Error('Only http and https links are supported')` for other schemes / unparsable input.
  - `type Fetcher = (url: string, init?: RequestInit) => Promise<Response>` (Electron `net.fetch` satisfies it).
  - `interface FetchedPage { html: string; finalUrl: string }`
  - `fetchPage(url: string, fetcher: Fetcher): Promise<FetchedPage>`
  - `downloadImage(url: string, fetcher: Fetcher): Promise<Buffer>`
  - `decodeHtml(bytes: Uint8Array, contentType: string | null): string`
  - Errors thrown are plain `Error` with user-readable messages: `Page returned HTTP <status>`, `This link is not a web page`, `Page is too large`, `Page took too long to load`, `Image is too large`, `Link is not an image`.

- [ ] **Step 1: Write failing tests**
  - `normalizeUrl`: `lowercases scheme and host`; `drops the fragment`; `drops utm_*, fbclid, gclid, yclid`; `keeps other query params` (`https://www.russianfood.com/recipes/recipe.php?rid=136173` unchanged); `drops a trailing slash except at root` (`https://www.povarenok.ru/recipes/show/91134/` → `…/91134`); `keeps www`; `trims whitespace`; `adds https to scheme-less input` (`www.povarenok.ru/recipes/show/91134/` → `https://www.povarenok.ru/recipes/show/91134`); `rejects ftp: and javascript:`.
  - `decodeHtml`: `uses the header charset` (cp1251 bytes of `Кабачки` + `text/html; charset=windows-1251`); `falls back to <meta charset>` (header without charset); `falls back to http-equiv content-type meta`; `defaults to utf-8`.
  - `fetchPage` with a stub `Fetcher` returning `new Response(...)`: returns `finalUrl` = `response.url || url`; sends the Global-Constraints User-Agent; `throws on non-2xx` (`Page returned HTTP 404`); `throws on non-html content-type` (`application/pdf`); `throws when content-length exceeds 5 MB`; `throws when body exceeds 5 MB without content-length`; `maps an abort to 'Page took too long to load'`.
  - `downloadImage`: `returns the bytes of an image/* response`; `rejects a text/html response`; `rejects bodies over 15 MB`.
- [ ] **Step 2: Run** `npx vitest run src/main/web` — FAIL.
- [ ] **Step 3: Implement.** `fetchPage` passes `{ signal: AbortSignal.timeout(20_000), redirect: 'follow', headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' } }`; accepts `text/html` and `application/xhtml+xml`. `decodeHtml` sniffs the meta charset from the first 4096 bytes decoded as latin1, then `new TextDecoder(label)`; unknown label → utf-8.
- [ ] **Step 4: Run** `npx vitest run src/main/web` — PASS.
- [ ] **Step 5: Commit** `feat(web): normalise recipe urls and fetch pages with charset decoding`

---

### Task 5: Structured recipe extraction (JSON-LD, microdata)

**Files:**

- Modify: `package.json` (add `linkedom`, `@mozilla/readability` to `dependencies`)
- Create: `src/main/web/text.ts`, `src/main/web/structured.ts`, `src/main/web/__tests__/fixtures/{gastronom,iamcook,1001eda,povarenok,russianfood}.html`
- Test: `src/main/web/__tests__/structured.test.ts`

**Interfaces:**

- Produces:
  - `cleanText(s: string): string` — decodes HTML entities, turns `<br>`/block tags into `\n`, strips remaining tags, collapses runs of spaces, trims each line, drops empty lines.
  - `interface StructuredRecipe { name: string | null; image: string | null; ingredients: string[]; steps: string[] }`
  - `fromJsonLd(doc: Document): StructuredRecipe | null`
  - `fromMicrodata(doc: Document): StructuredRecipe | null`
  - `parseDocument(html: string): Document` in `text.ts` (linkedom `parseHTML(html).document`).
  - Test helper `loadFixture(name: string): string` in `src/main/web/__tests__/fixtures.ts` — reads raw bytes and runs `decodeHtml(bytes, null)`.

- [ ] **Step 1: Save fixtures** (raw bytes, no re-encoding):

```bash
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
D=src/main/web/__tests__/fixtures; mkdir -p $D
curl -sL -A "$UA" -o $D/gastronom.html   https://www.gastronom.ru/recipe/7843/ragu-po-provanski
curl -sL -A "$UA" -o $D/iamcook.html     https://www.iamcook.ru/showrecipe/14971
curl -sL -A "$UA" -o $D/1001eda.html     https://www.1001eda.com/tushenye-kabachki-s-myasom
curl -sL -A "$UA" -o $D/povarenok.html   https://www.povarenok.ru/recipes/show/91134/
curl -sL -A "$UA" -o $D/russianfood.html "https://www.russianfood.com/recipes/recipe.php?rid=136173"
```

Add `src/main/web/__tests__/fixtures/*.html -text` to `.gitattributes` so git never rewrites the cp1251 bytes, and exclude the folder from Prettier (`.prettierignore`).

- [ ] **Step 2: Install** `npm i linkedom@^0.18 @mozilla/readability@^0.6` (pure JS, no native rebuild). Run `npm run build` — expect success.

- [ ] **Step 3: Write failing tests**
  - `fromJsonLd` on gastronom: `name === 'Рагу по-провански'`, `image` starts with `https://images.gastronom.ru/`, `ingredients` length 14 with `[0] === 'Цукини'`, `steps` length 4, `steps[0]` starts with `Подготовьте все овощи для рагу`.
  - `fromJsonLd` on iamcook: `name === 'Тушеная говядина с кабачками'`, `image === 'https://img.iamcook.ru/2018/upl/recipes/zen/u-afccb5101ecc0e9b187e62634fe36de0.jpg'`, `ingredients` and `steps` empty.
  - `fromMicrodata` on 1001eda: `name === 'Тушеные кабачки с мясом'`, `image === 'https://www.1001eda.com/wp-content/uploads/2021/10/DSCN9252.jpg'`, `ingredients` length 10, `steps.length >= 1`.
  - `fromMicrodata` on povarenok: `name === 'Кабачки с мясом в мультиварке'`, `image === 'https://www.povarenok.ru/data/cache/2014jun/25/28/779859_92771-710x550x.jpg'`, `ingredients` length 12.
  - Both return `null` on russianfood.
  - Synthetic JSON-LD shapes: `@graph` wrapper; top-level array; `@type: ['Recipe','NewsArticle']`; `image` as `{ '@type': 'ImageObject', url }` and as `[{ url }]`; `recipeInstructions` as a string, as `HowToStep[]`, and as `HowToSection[]` whose `itemListElement` are `HowToStep`s (flattened in order); malformed JSON in one script does not stop a later valid one.
  - `strips markup and entities from JSON-LD strings` — ingredient `'Сахар&nbsp;— 2 <b>ст.</b> л.'` → `'Сахар — 2 ст. л.'`.
  - `cleanText` unit cases for `<br>`, `&amp;`, blank lines.
- [ ] **Step 4: Run** `npx vitest run src/main/web/__tests__/structured.test.ts` — FAIL.
- [ ] **Step 5: Implement.** Microdata: root = first element whose `itemtype` matches `/schema\.org\/Recipe$/i`; read `itemprop` descendants not inside a nested `itemscope` other than `HowToStep`; value of `image` = `src` | `content` | `href` (first one wins); ingredients from `recipeIngredient` or legacy `ingredients`; steps = `HowToStep` text / child `li`/`p` of `recipeInstructions` / its text split on newlines. Microdata counts: if the fixture count differs from 10/12 because of duplicated markup, investigate before changing the expectation.
- [ ] **Step 6: Run** — PASS.
- [ ] **Step 7: Commit** `feat(web): extract recipes from json-ld and microdata`

---

### Task 6: Readability fallback and `extractRecipe`

**Files:**

- Create: `src/main/web/extract.ts`
- Test: `src/main/web/__tests__/extract.test.ts`

**Interfaces:**

- Consumes: Task 5 functions, `decodeHtml` (Task 4, via `loadFixture`).
- Produces:
  - `interface ExtractedRecipe { title: string | null; imageUrl: string | null; text: string; ingredients: string[] | null; steps: string[] | null; canonicalUrl: string | null }`
  - `extractRecipe(html: string, pageUrl: string): ExtractedRecipe` — throws `Error('No recipe text found on this page')` when `text` is empty.

Composition rules (spec §6.3, refined for iamcook whose JSON-LD has name/image but no body):

- `structured` = `fromJsonLd(doc) ?? fromMicrodata(doc)`; if JSON-LD exists but has no ingredients and no steps, also try `fromMicrodata` for the body.
- **Body**: first structured result with `ingredients.length || steps.length` → `ingredients`/`steps` set (empty array → `null`), `text = 'Ингредиенты\n' + ingredients.map(i => '• ' + i).join('\n') + '\n\nПриготовление\n' + steps.map((s, n) => \`${n + 1}. ${s}\`).join('\n')`(omit an empty section). Otherwise Readability on a **fresh** parse of the page (Readability mutates the DOM) →`cleanText(article.content)`; `ingredients = steps = null`.
- **Title**: structured `name` → `meta[property="og:title"]` → first `h1` text → `<title>` with a trailing ` | …`, ` — …`, ` – …`, ` - …` segment removed. `cleanText`, single line.
- **Image**: structured `image` → `og:image` → first `img[src]` in the Readability content. Resolve with `new URL(src, pageUrl).href`; drop `data:` URLs.
- **canonicalUrl**: `link[rel="canonical"]` href resolved against `pageUrl`, else `null`.

- [ ] **Step 1: Write failing tests** (one per fixture, `pageUrl` = the fixture's original URL):
  - gastronom: title `Рагу по-провански`; `ingredients` length 14; `text` starts with `Ингредиенты\n• Цукини`; contains `\n\nПриготовление\n1. Подготовьте`.
  - iamcook: title `Тушеная говядина с кабачками`; image the iamcook URL from Task 5; `ingredients === null`; `text` contains `кабачк`.
  - 1001eda: image `https://www.1001eda.com/wp-content/uploads/2021/10/DSCN9252.jpg` (not the `-150x150` og:image).
  - povarenok: title `Кабачки с мясом в мультиварке`; ingredients length 12.
  - russianfood: title `Кабачки, запеченные в духовке, с фаршем и рисом`; `imageUrl === 'https://www.russianfood.com/dycontent/images_upl/146/big_145541.jpg'`; `ingredients === null`; `text` contains `фарш`.
  - For russianfood and iamcook, pick one string from each fixture's sidebar/related-recipes/comments block (inspect the HTML) and assert `text` does not contain it.
  - Synthetic: `<title>Борщ | Сайт</title>` only → title `Борщ`; page with no text at all → throws `No recipe text found on this page`; relative `og:image` `/img/a.jpg` → absolute.
- [ ] **Step 2: Run** `npx vitest run src/main/web/__tests__/extract.test.ts` — FAIL.
- [ ] **Step 3: Implement** `extractRecipe` per the rules above. If `@mozilla/readability` does not run on a linkedom document, switch `parseDocument` to jsdom (move it from devDependencies to dependencies) and note why in a one-line comment.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(web): fall back to readability and pick one dish image`

---

### Task 7: Save a web recipe + IPC

**Files:**

- Create: `src/main/web/save.ts`
- Modify: `src/main/ipc/recipes.ts`, `src/shared/types.ts`, `src/shared/api.d.ts`, `src/preload/index.ts`, `src/renderer/src/lib/ipc.ts`, `src/renderer/src/routes/gallery.tsx` (progress field rename only), `src/main/ingest/pipeline.ts` (progress field rename), `src/main/__tests__/electronMock.ts` (add `net: { fetch: vi.fn() }`), `src/renderer/src/__tests__/helpers.ts`
- Test: `src/main/web/__tests__/save.test.ts`, `src/main/ipc/__tests__/recipes.handlers.test.ts`

**Interfaces:**

- Consumes: `normalizeUrl`, `fetchPage`, `downloadImage`, `Fetcher` (Task 4); `extractRecipe` (Task 6); `makeThumbnail`; `extractTags`, `machineTagText`, `applyMachineTags`.
- Produces:
  - `IngestStatus` = `'hashing' | 'duplicate' | 'copying' | 'thumbnail' | 'ocr' | 'tagging' | 'fetching' | 'extracting' | 'image' | 'done' | 'error'`.
  - `IngestProgress { source: string; status: IngestStatus; recipeId?: string; error?: string }` (`filePath` renamed to `source` everywhere).
  - `saveWebRecipe(db: Database.Database, vaultPath: string, rawUrl: string, fetcher: Fetcher, onProgress: ProgressCallback): Promise<void>` — `source` in events is `rawUrl` as given.
  - IPC `recipes:addFromUrl(url: string): Promise<void>` → `saveWebRecipe(db, vault.path, url, net.fetch, send)`.
  - IPC `recipes:openSource(id: string): Promise<void>` → `shell.openExternal(source_url)` for a `type='web'` row whose URL is http/https; otherwise throws `Error('Recipe has no source link')`.

- [ ] **Step 1: Write failing tests** (temp vault; `Fetcher` stub serving `gastronom.html` with `content-type: text/html; charset=utf-8` and a sharp-generated 800×600 JPEG for any image URL):
  - `saves a web recipe` — events `fetching, extracting, image, tagging, done`; one row: `type='web'`, `source_url = normalizeUrl(url)`, `title='Рагу по-провански'`, `ext='jpg'`, `sha256 NULL`, `ingredients` JSON of 14, `pictures/<id>.jpg` and `thumbs/<id>.webp` exist; `recipe_tags` contains the `Баклажан` and `Кабачок` (via `цукини`) tags, both `source='ocr'`.
  - `reports duplicate before fetching` — second call with the same URL plus `?utm_source=x` → events `[duplicate]` with the first `recipeId`, fetcher called once in total.
  - `reports duplicate by canonical url` — page's `<link rel=canonical>` equals an existing row's `source_url`.
  - `maps a source_url UNIQUE conflict to duplicate` — insert the row between fetch and insert (stub fetcher inserts it) → `duplicate`, no orphan files in `pictures/`.
  - `saves without an image when the image download fails` — image stub 404 → `done`, `ext NULL`, no files.
  - `re-encodes non jpg/png/webp images` — image stub returns a GIF → stored `ext='jpg'`.
  - `reports an error for a non-html response` and `reports an error when fetch rejects` — single `error` event with the Task 4 message (or the rejection message), zero rows.
  - IPC: `recipes:addFromUrl` rejects non-string; `recipes:openSource` calls `shell.openExternal` with the stored URL and throws for an `ocr` recipe.
- [ ] **Step 2: Run** `npx vitest run src/main/web/__tests__/save.test.ts src/main/ipc` — FAIL.
- [ ] **Step 3: Implement** `saveWebRecipe`: normalise (an invalid URL → `error` event, return); dedupe lookup; `fetching` → `fetchPage`; `extracting` → `extractRecipe`; dedupe again on `normalizeUrl(finalUrl)` and `canonicalUrl`; `image` → `downloadImage` + `sharp(buf).metadata()` — `jpeg|png|webp` kept (`jpeg` → ext `jpg`), anything else `.jpeg()`; write file, `makeThumbnail`; image errors are logged and swallowed; `tagging` → one transaction inserting the row (`created_at = updated_at = Date.now()`) and `applyMachineTags`; a `SQLITE_CONSTRAINT_UNIQUE` on `source_url` → delete written files, look up the existing id, emit `duplicate`; any other failure → delete written files, `error`.
- [ ] **Step 4: Run** `npx vitest run` — PASS; `npm run typecheck` — clean.
- [ ] **Step 5: Commit** `feat(web): save recipes from a url into the vault`

---

### Task 8: Tabbed shell, Add screen, Search screen

**Files:**

- Create: `src/renderer/src/routes/layout.tsx`, `src/renderer/src/routes/add.tsx`, `src/renderer/src/stores/useIngestStore.ts`
- Rename: `src/renderer/src/routes/gallery.tsx` → `search.tsx` (`git mv`), `src/renderer/src/__tests__/gallery.test.tsx` → `search.test.tsx`
- Modify: `src/renderer/src/App.tsx`, `routes/root.tsx`, `routes/first-run.tsx`, `routes/settings.tsx`, `routes/detail.tsx` (back target), `src/main/ipc/recipes.ts` (`recipes:pickFolder`), `src/shared/api.d.ts`, `src/preload/index.ts`, `src/renderer/src/lib/ipc.ts`, `src/renderer/src/__tests__/helpers.ts`, `app.test.tsx`, `settings.test.tsx`
- Test: `src/renderer/src/__tests__/{layout,add,search}.test.tsx`, `src/renderer/src/__tests__/stores.test.ts`, `src/main/ipc/__tests__/recipes.handlers.test.ts`

**Interfaces:**

- Consumes: `recipes.addFromUrl`, `IngestProgress.source` (Task 7).
- Produces:
  - IPC `recipes:pickFolder(): Promise<string[]>` — `dialog.showOpenDialog({ properties: ['openDirectory'] })` → every `jpg|jpeg|png|webp` file under it, recursive (`fs.readdir(dir, { recursive: true })`), sorted; `[]` on cancel.
  - Routes: `/` Root, `/first-run`, and under `<Layout/>`: `/search`, `/add`, `/settings`, `/recipe/:id`. `Root` and `FirstRun` navigate to `/search`; detail back/delete navigate to `/search`.
  - `useIngestStore`: `{ items: ProgressItem[]; running: boolean; addFiles(paths: string[]): Promise<void>; addUrl(url: string): Promise<void>; dismiss(): void }`, `ProgressItem = IngestProgress & { label: string }` (label = file base name, or URL host + path). Subscribes to `window.api.recipes.onProgress` once, lazily on first add; upserts by `source`; after each add resolves calls `useRecipesStore.getState().load()`.

- [ ] **Step 1: Write failing tests**
  - layout: renders links `Search`, `Add`, `Settings`; the active one has `aria-current="page"`; on `/recipe/r1` the `Search` tab is current.
  - add: typing a URL and clicking `Add` calls `api.recipes.addFromUrl` with the trimmed text; `Add` disabled when the input is empty; `Add files` → `pickFiles` → `ingest(paths)`; `Add folder` → `pickFolder` → `ingest(paths)`; progress events render rows with label + status, a `done` row has an `Open` link to `/recipe/<id>`, a `duplicate` row too; summary `2 added` after two `done` events.
  - stores: ingest store upserts by `source`, keeps items when the Add screen unmounts, reloads recipes after `addFiles`.
  - search: no `My Recipes` text; no `+ Add Recipes`, `Switch vault` or `Settings` buttons; empty vault shows `No recipes yet.` and a link `Add recipes` to `/add`; no drop overlay on `dragenter`; a summary with `ext: null` renders a card showing its title and no `<img>`.
  - settings: no `← Back` button; `Switch vault…` still present.
  - app: cold start with a vault lands on `/search`.
  - ipc: `recipes:pickFolder` returns nested images sorted and ignores `.txt`; `[]` when cancelled.
- [ ] **Step 2: Run** `npx vitest run src/renderer src/main/ipc` — FAIL.
- [ ] **Step 3: Implement.** `layout.tsx`: header with three `NavLink`s (Search `end={false}` also active for `/recipe/*`), `<Outlet/>` filling the rest (`flex h-screen flex-col`; child screens drop their own `h-screen`). `search.tsx`: delete drag-and-drop handlers/overlay, `ElectronFile`, the progress panel, the header's `My Recipes`, `+ Add Recipes`, `Switch vault`, `Settings`; keep count, sort, tag bar, grid. `add.tsx`: sketch in spec §6.6; URL input `placeholder="https://…"`, buttons `Add`, `Add files`, `Add folder`; progress list with the existing `STATUS_LABEL`/`STATUS_COLOR` maps moved here and extended for `fetching: 'Fetching…'`, `extracting: 'Reading…'`, `image: 'Image…'`. `settings.tsx`: drop the header and back button.
- [ ] **Step 4: Run** `npx vitest run` — PASS; `npm run typecheck`, `npm run lint` — clean.
- [ ] **Step 5: Commit** `feat(ui): add search, add and settings tabs with an add-by-url screen`

---

### Task 9: Read-only recipe view per type

**Files:**

- Modify: `src/renderer/src/routes/detail.tsx`
- Test: `src/renderer/src/__tests__/detail.test.tsx`

**Interfaces:**

- Consumes: `RecipeFull` (Task 3), `recipes.openSource` (Task 7), `recipes.setTag`, `recipes.delete`, `TagCombobox`.

- [ ] **Step 1: Write failing tests**
  - photo (`type: 'ocr'`): `img` with `src` `recipe-thumb://full/r1` is inside the element with `data-testid="recipe-main"`; title heading; text shown; no `Open original`.
  - web with structured body: `recipe-main` contains heading `Ингредиенты` with one `listitem` per ingredient and heading `Приготовление` with an ordered list of steps; image `recipe-thumb://thumb/r1` sits outside `recipe-main`; `Open original` calls `api.recipes.openSource('r1')`.
  - web without structured body (`ingredients: null`): `recipe-main` shows `text` with line breaks preserved.
  - web with `ext: null`: no `<img>`.
  - no `textbox` other than the tag combobox; tag chip remove still calls `setTag(id, tagId, false)`; add via combobox calls `setTag(..., true)`; Delete → confirm → `delete` → navigates to `/search`.
- [ ] **Step 2: Run** `npx vitest run src/renderer/src/__tests__/detail.test.tsx` — FAIL.
- [ ] **Step 3: Implement.** Photo: two columns — `recipe-main` = large image (~60% width, `object-contain`), aside = title, chips, combobox, text (`whitespace-pre-wrap`). Web: `recipe-main` = title, chips, combobox, structured lists or text, readable width (`max-w-prose`, `text-base`, comfortable leading for cooking from the screen); aside = thumb image + `Open original`. Delete button and confirm as today.
- [ ] **Step 4: Run** `npx vitest run` — PASS.
- [ ] **Step 5: Commit** `feat(ui): show photo and web recipes read-only with type-specific layout`

---

### Task 10: End-to-end flows

**Files:**

- Modify: `e2e/happy-path.spec.ts`
- Create: `e2e/web-recipe.spec.ts`

**Interfaces:**

- Consumes: UI copy from Tasks 8–9 (`Search`, `Add`, `Add files`, `Add`, `https://…`, `2 added`, `Open`, `Ингредиенты`).

- [ ] **Step 1: Update happy path.** After `Choose folder` expect `No recipes yet.`; click `Add` tab, `Add files` (dialog answered with PORK, SOUP), expect `2 added`; click `Search` tab, expect `2 recipes`, two cards with loaded thumbs; tag search step unchanged.
- [ ] **Step 2: Write web flow.** In `beforeAll`, start `http.createServer` on `127.0.0.1:0` serving `/recipe` → HTML with a JSON-LD `Recipe` (`name: 'Свинина с черносливом'`, `image: '/dish.png'`, `recipeIngredient: ['Свинина — 500 г', 'Чернослив — 100 г']`, `recipeInstructions: ['Нарежьте мясо.', 'Тушите 40 минут.']`) and `/dish.png` → `PORK` bytes. Test: first run → `Add` tab → fill `https://…` input with `http://127.0.0.1:<port>/recipe` → `Add` → expect `Done` → `Open` → expect heading `Свинина с черносливом`, `Ингредиенты`, `Нарежьте мясо.`, an `img` with non-zero `naturalWidth`; back to `Search`, `Свинина` tag filter finds 1 recipe. Adding the same URL again shows `Duplicate`.
- [ ] **Step 3: Run** `npm run test:e2e` — PASS.
- [ ] **Step 4: Commit** `test(e2e): cover adding recipes from files and from a url`

---

### Task 11: Docs

**Files:**

- Modify: `CLAUDE.md`, `docs/SPECS.md` (recipes schema section, ingestion section), `src/main/tags/CLAUDE.md` if it references `ocr_text`

- [ ] **Step 1: Update CLAUDE.md**: data-flow cheatsheet (Add tab → `recipes.ingest` / `recipes.addFromUrl`; web path `web/fetch → web/extract → web/save`); schema cheatsheet (new `recipes` columns, `type`, uniqueness rules); replace the migration-v6 and migration-v3 pitfall references with: "Schema v7 recreated the DB from scratch; v2–v6 migrations no longer exist, their end state lives in `resources/seed-tags.yaml`"; keep the rules about not re-adding bare перец/масло/Соль and disable-don't-delete; add pitfalls: "Readability mutates the DOM — parse a fresh document for it", "web fixtures are raw cp1251 bytes — keep them `-text`".
- [ ] **Step 2: Update `docs/SPECS.md`** §6 schema and the ingestion/UI sections to match.
- [ ] **Step 3: Verify** `npm test -- --run`, `npm run coverage` (≥ 70% all four), `npm run test:e2e`, `npm run lint` — all green.
- [ ] **Step 4: Commit** `docs(claude): document web recipes and the v7 schema reset`
