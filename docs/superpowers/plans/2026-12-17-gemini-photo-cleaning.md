# Gemini Photo Cleaning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After OCR, one Gemini call cleans a photo recipe's text, removes personal names, extracts the title and the products. Main saves those instead of the raw OCR, with the products as ingredient tags. A synonym check prevents duplicate tags. Retag all is removed.

**Architecture:**

- **Python service (`ai-service/`).** Gains a `meal_ai/clean/` package with these parts:
  - a Gemini client (`google-genai`, structured output)
  - a rate limiter
  - prompt files and an editable excluded-products list
  - the `POST /clean` and `POST /synonyms` endpoints
- **Electron main.** Gains these parts:
  - `ai/clean.ts`, which calls the endpoints
  - `tags/resolve.ts`, which turns products into tag ids through label, stem-set and synonym checks
  - a photo ingest that uses both
- **Unchanged:** web recipes stay on the dictionary matcher.

**Tech Stack:** Python 3.12, FastAPI, Pydantic, `google-genai`, `python-dotenv`, pytest; Electron main in TypeScript, better-sqlite3, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-gemini-photo-cleaning-design.md`

## Global Constraints

- **Configuration: env only, no defaults in code.**
  - Required: `GEMINI_API_KEY`, `MEAL_AI_GEMINI_MODEL` (the user's choice: `gemini-3.5-flash-lite`) and `MEAL_AI_GEMINI_RPM` (a positive integer).
  - In dev they live in the repo-root `.env`, loaded with `python-dotenv`; an existing env var wins. An empty value counts as missing.
  - Every variable is listed in `.env.example` (tracked). Never write `.env`; ask the user to copy new variables there and fill them in.
  - Missing or invalid settings → message `Gemini is not configured: set <NAME>, <NAME> in .env`, names in the order above.
  - Never read or print the `.env` file.
- **New Python dependencies (approved 2026-12-17):** `google-genai` and `python-dotenv`. Nothing else.
- **No test, hook or CI run calls the real Gemini API.** Python tests use fakes. E2E sets `MEAL_AI_CLEANER=fake`.
- **The service owns no data.** Main sends text, blocks and tag labels, and main writes the database. All Russian stemming goes through `src/main/tags/normalize.ts`.
- **No schema change.** Tags and aliases created by resolution are `source='user'`, `match_mode='stem'`.
- **Photo recipes get no dish-type or cuisine tags.** Web recipes are unchanged (`extractTags`).
- **Anti-goals:**
  - a changed quantity, other than an OCR misread
  - an invented ingredient
  - real foreign words turned Cyrillic
  - duplicate tags for one product
  - a recipe saved with raw OCR text because cleaning failed
- **Rate limits:**
  - Requests are paced to env `MEAL_AI_GEMINI_RPM`.
  - A `429` or `5xx` is retried after the server's retry delay, or with exponential backoff (2 s, doubling) when there is none.
  - Total wait per request is at most 300 s. This and the backoff are constants, not settings: main's timeout below depends on them.
  - A daily-quota `429` fails at once with `Gemini daily limit reached`.
- **Main's cleaning timeout:** `CLEAN_TIMEOUT_MS = 360_000`. It must exceed the 300 s service cap.
- **Excluded products** (`ai-service/src/meal_ai/clean/excluded_products.txt`), one per line:
  - соль
  - сахар
  - мука
  - черный перец
  - перец
  - вода
  - растительное масло
  - подсолнечное масло
  - масло

  Matching is on the whole name, case-insensitive, with `ё`=`е`.

- **Project conventions:**
  - Conventional Commits with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  - no WHAT comments
  - coverage ≥ 70 %
  - Python tests, `npm test -- --run` and `npm run test:e2e` green before push
  - never a real vault
- **`uv` is not on PATH.** Always use `python -m uv …`; Python commands run from `ai-service/`.

## Review Focus

1. **Case and `ё` variants:** Gemini returns a `tag` label that differs from the library only in case or `ё` (`чеснок`, `Чёрный…`). The existing tag must be reused, never duplicated. Task 6 test `reuses a tag whose label differs only in case or ё`.
2. **A 429 mid-batch:** the next photo waits, shows `Cleaning…`, and succeeds. Main must not time out before the service gives up. Task 2 test `test_retries_after_server_delay`; Task 5 test `cleaning timeout outlasts the service's rate-limit cap`.
3. **Excluded product in a different form:** `Чёрный перец` or `СОЛЬ` from the model must be filtered. Task 3 test `test_clean_drops_excluded_products_in_any_case`.
4. **One product new twice in a recipe:** `Красная чечевица` and `чечевица красная` must create one tag. Task 6 test `creates one tag for two new names with the same stems`.
5. **No Gemini settings:** a service started without the Gemini variables still does OCR. The photo fails with `Gemini is not configured: …` and its files are removed. Task 4 tests `test_clean_unconfigured_returns_503` and `test_load_cleaner_names_missing_settings`; Task 7 test `fails the photo and removes its files when cleaning fails`.

---

### Task 1: Remove Retag all

**Files:**

- Modify:
  - `src/main/ipc/tags.ts`: delete the `tags:retagAll` handler and its now-unused imports.
  - `src/preload/index.ts`
  - `src/shared/api.d.ts`
  - `src/renderer/src/lib/ipc.ts`
  - `src/renderer/src/routes/settings.tsx`: delete the "Re-tag all recipes" card, the `retagging`/`retagResult` state, and `handleRetagAll`. Delete the enclosing section if it becomes empty.
  - `src/renderer/src/__tests__/helpers.ts`
  - `src/main/tags/apply.ts`: the comment no longer names Retag all.
  - `docs/SPECS.md`: remove FR-T4 and the `retagAll` line in the API listing.
  - `CLAUDE.md`: lines naming Retag all.
  - `src/main/tags/CLAUDE.md`
- Test:
  - `src/main/ipc/__tests__/tags.handlers.test.ts`: delete the `describe('tags:retagAll')` block and the `retagAll` line in the no-vault test.
  - `src/preload/__tests__/index.test.ts`: delete the `retagAll` row.
  - `src/renderer/src/__tests__/settings.test.tsx`: replace the retag test.
  - `src/renderer/src/__tests__/stores.test.ts`: remove the `retagAll` call.

**Interfaces:**

- Produces: `window.api.tags` without `retagAll`; no `tags:retagAll` IPC channel.

- [ ] **Step 1: Write the failing test.** In `settings.test.tsx`, replace the retag test with:

```tsx
it('offers no re-tag action', async () => {
  renderSettings()
  await screen.findByText('Tag library')
  expect(screen.queryByRole('button', { name: /re-tag/i })).toBeNull()
})
```

Use the file's existing render helper and an existing heading. In `src/preload/__tests__/index.test.ts`, add:

```ts
it('does not expose retagAll', () => {
  expect('retagAll' in exposedApi().tags).toBe(false)
})
```

Use the file's existing way of reading the exposed API.

- [ ] **Step 2: Run it.** `npx vitest run src/renderer/src/__tests__/settings.test.tsx src/preload` → Expected: FAIL. The button and `retagAll` still exist.
- [ ] **Step 3: Remove the handler, the wiring, the UI, the old tests and the doc lines.** Rewrite the CLAUDE.md lines:
  - The `title`/`text` line ends "…are what tagging reads." with no mention of Retag all.
  - The suppressions line says they stop a removed machine tag from coming back when a recipe is tagged again.
  - The seed-edit pitfall says a rules change reaches only recipes added afterwards.
- [ ] **Step 4: Run.** `npm run typecheck && npx vitest run src/main/ipc src/preload src/renderer` → Expected: PASS. Then `rg -n "retagAll|Re-tag all|Retag all" src docs/SPECS.md CLAUDE.md` → Expected: no output.
- [ ] **Step 5: Commit.** `git commit -m "refactor(tags)!: remove retag all"`, with the footer `BREAKING CHANGE: the Re-tag all action and the tags:retagAll channel are gone.`

---

### Task 2: Gemini client and rate limiter (Python)

**Files:**

- Modify:
  - `ai-service/pyproject.toml`: add `google-genai` and `python-dotenv`, using `python -m uv add google-genai python-dotenv`.
  - `ai-service/uv.lock`
- Create:
  - `ai-service/src/meal_ai/clean/__init__.py`
  - `ai-service/src/meal_ai/clean/gemini.py`
  - `ai-service/src/meal_ai/clean/rate_limit.py`
- Test:
  - `ai-service/tests/test_gemini.py`
  - `ai-service/tests/test_rate_limit.py`

**Interfaces:**

- Produces, in `gemini.py`:

```python
class GeminiError(Exception): ...                # not retried; message is shown to the user
class GeminiUnavailable(Exception): ...          # 5xx or transport failure; retried
class RateLimited(Exception):
    def __init__(self, retry_after: float | None, daily: bool) -> None: ...
class Generator(Protocol):
    def generate(self, system: str, prompt: str, schema: type[T]) -> T: ...   # T bound to pydantic BaseModel
class GeminiGenerator:                            # implements Generator
    def __init__(self, api_key: str, model: str, client: object | None = None) -> None: ...
def error_from(exc: Exception) -> Exception       # maps google.genai / httpx errors to the three above
```

- Produces, in `rate_limit.py`:

```python
class RateLimiter:
    def __init__(self, rpm: int, max_wait: float = 300.0,
                 clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep) -> None: ...
    def call(self, fn: Callable[[], T]) -> T: ...
```

- [ ] **Step 1: Write the failing tests.**

`test_rate_limit.py` uses a fake clock whose `sleep` advances it and records each sleep:

- `test_paces_calls_to_rpm`: with `rpm=30`, three immediate calls sleep `[2.0, 2.0]` before the 2nd and 3rd calls.
- `test_retries_after_server_delay`: `fn` raises `RateLimited(37.0, daily=False)` once, then returns `"ok"`. The result is `"ok"` and `37.0` is among the sleeps.
- `test_backs_off_without_server_delay`: `GeminiUnavailable` twice, then success. The sleeps include `2.0` and then `4.0`.
- `test_daily_limit_fails_at_once`: `RateLimited(None, daily=True)` raises `GeminiError("Gemini daily limit reached")` after exactly one call.
- `test_gives_up_after_max_wait`: always `RateLimited(120.0, False)` with `max_wait=300`. It raises `GeminiError` whose message contains `rate limit`. The total slept is ≤ 300.

`test_gemini.py`:

- `test_maps_quota_429_with_retry_delay`: `error_from(ClientError(429, {"error": {"code": 429, "message": "quota", "status": "RESOURCE_EXHAUSTED", "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "37s"}]}}))` is `RateLimited` with `retry_after == 37.0` and `daily is False`.
- `test_maps_daily_quota`: same, with a `QuotaFailure` detail whose violation `quotaId` contains `PerDay`. The result has `daily is True`.
- `test_maps_server_error_to_unavailable`: `ServerError(503, {...})` maps to `GeminiUnavailable`.
- `test_maps_other_client_error_to_gemini_error`: `ClientError(400, {...})` maps to `GeminiError` carrying the API message.
- `test_generate_returns_parsed_schema`: the fake `client.models.generate_content` returns an object whose `.parsed` is a schema instance. `generate` returns it and passed `temperature=0`, `response_mime_type="application/json"`, `response_schema=schema` and `system_instruction=system`.
- `test_generate_without_parsed_result_raises`: `.parsed is None` raises `GeminiError`.

- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_rate_limit.py tests/test_gemini.py -q` → Expected: FAIL (ImportError).
- [ ] **Step 3: Implement.**
  - **Error mapping:** `error_from` walks `exc.details` recursively (dicts and lists) for a `retryDelay` value (`"37s"` → 37.0) and for any `quotaId` containing `PerDay`.
  - **Pacing:** keep the start time of the last call under a `threading.Lock`; the next call starts no sooner than `60 / rpm` s later.
  - **Retries:** sleep the given `retry_after`, or the backoff of 2, 4, 8 … s. Stop with `GeminiError("Gemini rate limit: gave up after 300 s")` when the next sleep would take the total past `max_wait`.
  - **Generator:** `GeminiGenerator` builds `google.genai.Client(api_key=…)` unless a client is injected. It wraps SDK and `httpx` exceptions through `error_from`.
- [ ] **Step 4: Run.** The same command → Expected: all PASS. Then `python -m uv run pytest -q` → Expected: all PASS.
- [ ] **Step 5: Commit.** `feat(ocr): add a rate-limited gemini client to the ai service`

---

### Task 3: Cleaning pipeline (Python)

**Files:**

- Create, in `ai-service/src/meal_ai/clean/`:
  - `prompt_clean.md`
  - `prompt_products.md`
  - `prompt_synonyms.md`
  - `excluded_products.txt`
  - `pipeline.py`
- Create: `ai-service/src/meal_ai/fake_cleaner.py`
- Test: `ai-service/tests/test_clean_pipeline.py`

**Interfaces:**

- Consumes: `Generator`, `RateLimiter`, `GeminiError` (Task 2).
- Produces, in `pipeline.py`:

```python
class Block(BaseModel): label: str; text: str; bbox: tuple[float, float, float, float]
class Product(BaseModel): name: str; tag: str | None
class CleanResult(BaseModel): title: str; text: str; products: list[Product]
class SynonymMatch(BaseModel): name: str; tag: str | None
class SynonymResult(BaseModel): matches: list[SynonymMatch]
class Cleaner(Protocol):
    def clean(self, text: str, blocks: list[Block] | None, ingredient_tags: list[str]) -> CleanResult: ...
    def synonyms(self, names: list[str], ingredient_tags: list[str]) -> dict[str, str | None]: ...
class GeminiCleaner:   # implements Cleaner
    def __init__(self, generator: Generator, limiter: RateLimiter, excluded: frozenset[str]) -> None: ...
def load_excluded(path: Path = EXCLUDED_PATH) -> frozenset[str]   # lower-cased, ё→е, blank and "#" lines skipped
def product_key(name: str) -> str                                   # strip, lower, ё→е, inner spaces collapsed
def build_clean_prompt(text: str, blocks: list[Block] | None, ingredient_tags: list[str]) -> str
def build_synonyms_prompt(names: list[str], ingredient_tags: list[str]) -> str
```

- Produces, in `fake_cleaner.py`: `FakeCleaner`, which implements `Cleaner` without the network.
  - `clean` returns `title` = the first non-blank line and `text` = the remaining lines, stripped.
  - `products` lists every ingredient tag whose first five letters, lower-cased, appear in the lower-cased text, as `Product(name=label, tag=label)`.
  - `synonyms` maps every name to `None`.

- [ ] **Step 1: Write the failing tests.** They use a `FakeGenerator` that records `(system, prompt, schema)` and returns a queued result. The limiter is `RateLimiter(rpm=6000)`.
  - `test_clean_prompt_lists_blocks_in_order_with_boxes`: two blocks. The prompt contains each block's label, its bbox and its text, in input order. It also contains the OCR text and every ingredient tag.
  - `test_clean_prompt_without_blocks`: `blocks=None` gives a prompt with the text and no block section.
  - `test_clean_system_joins_clean_and_product_rules`: the system text contains the text of both `prompt_clean.md` and `prompt_products.md`.
  - `test_clean_drops_excluded_products_in_any_case`: the model returns `Чёрный перец`, `СОЛЬ`, `масло`, `Сливочное масло` and `Томатная паста`. Only `Сливочное масло` and `Томатная паста` remain.
  - `test_clean_dedupes_products_by_key`: `Горошек` and `горошек ` collapse to one product (the first).
  - `test_clean_strips_title_and_text`: surrounding whitespace is removed.
  - `test_synonyms_drops_labels_not_in_list`: the model maps `Томаты` → `Помидор` and `Тыква` → `Кабачок`, with tags `["Помидор"]`. The result is `{"Томаты": "Помидор", "Тыква": None}`.
  - `test_synonyms_fills_missing_names_with_none`.
  - `test_synonyms_of_no_names_makes_no_call`: an empty `names` list gives `{}` and the generator is never called.
  - `test_load_excluded_reads_shipped_list`: it contains `соль`, `черный перец`, `перец` and `масло`.
  - `test_fake_cleaner_tags_by_prefix`: `FakeCleaner().clean("Свинина\n300 г свинины", None, ["Свинина", "Рис"])` returns the title `Свинина`, the text `300 г свинины`, and the one product `Свинина`.
- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_clean_pipeline.py -q` → Expected: FAIL (ImportError).
- [ ] **Step 3: Write the prompt files and `pipeline.py`.**

  `prompt_clean.md` covers the spec's Goals 1, 2 and 4: every listed fix and its example, plus the anti-goals as hard rules. The output format is:
  - the servings line on its own line
  - one ingredient per line, starting with `• `
  - section headings kept
  - each numbered step as its own `N. ` paragraph
  - a blank line between paragraphs

  It asks for the title to be returned separately, in sentence case, and left out of `text`. It also says that a word the OCR lost must not be guessed.

  `prompt_products.md` covers Goal 3:
  - take products from the ingredient list only, in the nominative case
  - keep the product's identity and drop its state
  - collapse synonyms
  - reuse an existing tag label in `tag` when it is the same product, otherwise `null`
  - qualify `перец`/`масло` (bare forms are left bare so the excluded list removes them)
  - leave out widely available products

  `prompt_synonyms.md` asks, for each name, whether it is the same product as one of the listed tags: return that exact label, or `null`.

  `clean` sends one request with `system = clean + "\n\n" + products` and `schema=CleanResult`, then post-filters. `synonyms` sends one request with `schema=SynonymResult`.

- [ ] **Step 4: Run.** The same command → Expected: PASS. Then `python -m uv run pytest -q` → Expected: all PASS.
- [ ] **Step 5: Commit.** `feat(ocr): clean ocr text and extract products with gemini`

---

### Task 4: `/clean` and `/synonyms` endpoints, env loading (Python)

**Files:**

- Modify:
  - `ai-service/src/meal_ai/app.py`
  - `ai-service/src/meal_ai/__main__.py`
  - `ai-service/README.md`
- Test:
  - `ai-service/tests/test_app.py`
  - `ai-service/tests/test_main.py`

**Interfaces:**

- Consumes: `Cleaner`, `Block`, `CleanResult`, `GeminiCleaner`, `load_excluded` (Task 3); `GeminiGenerator`, `RateLimiter`, `GeminiError` (Task 2); `FakeCleaner`.
- Produces:
  - `create_app(engine: OcrEngine, token: str, cleaner: Cleaner | None = None, cleaner_error: str = "Gemini is not configured") -> FastAPI`. The existing calls stay valid.
  - `POST /clean`, body `{ "text": str, "blocks": [Block] | null = null, "ingredient_tags": [str] }`:
    - `200` returns `{ "title", "text", "products": [{ "name", "tag" }] }`
    - `GeminiError` → `502 {"error": message}`
    - `cleaner is None` → `503 {"error": cleaner_error}`
  - `POST /synonyms`, body `{ "names": [str], "ingredient_tags": [str] }` → `200 { "matches": { name: label | null } }`, with the same error mapping.
  - In `__main__.py`:
    - `REPO_ROOT = Path(__file__).resolve().parents[3]`
    - `load_cleaner() -> tuple[Cleaner | None, str]`: returns `(FakeCleaner(), "")` when `MEAL_AI_CLEANER=fake`. If any required setting is missing or `MEAL_AI_GEMINI_RPM` is not a positive integer, returns `(None, "Gemini is not configured: set <names> in .env")`. Otherwise `(GeminiCleaner(GeminiGenerator(key, model), RateLimiter(rpm), load_excluded()), "")`. No fallback values.
    - `main()` calls `load_dotenv(REPO_ROOT / ".env", override=False)` before reading the env.

- [ ] **Step 1: Write the failing tests** in `test_app.py`, with a `StubCleaner` that records calls or raises:
  - `test_clean_returns_result`, which also checks that the cleaner received `blocks=None` when the body omits them.
  - `test_clean_passes_blocks_and_tags`.
  - `test_clean_requires_token` → 401.
  - `test_clean_gemini_error_returns_502_with_message`.
  - `test_clean_unconfigured_returns_503`, using `create_app(FakeEngine(), "t", None, "Gemini is not configured: set GEMINI_API_KEY in .env")` → that error.
  - `test_synonyms_returns_matches`.
  - `test_synonyms_unconfigured_returns_503`.

  In `test_main.py`:
  - `test_ocr_works_without_gemini_settings`: start the service with `MEAL_AI_ENGINE=fake`, no `MEAL_AI_CLEANER`, and the three Gemini variables set to `""` (so the real `.env` cannot fill them). `/health` is 200 and `/clean` is 503.
  - `test_load_cleaner_names_missing_settings` (monkeypatched env, no subprocess): with only `GEMINI_API_KEY` set, the message is `Gemini is not configured: set MEAL_AI_GEMINI_MODEL, MEAL_AI_GEMINI_RPM in .env`; with `MEAL_AI_GEMINI_RPM=abc` it names `MEAL_AI_GEMINI_RPM`; with all three valid it returns a `GeminiCleaner` and `""`.
  - `test_fake_cleaner_selected_by_env`: with `MEAL_AI_CLEANER=fake`, `/clean` returns 200.

- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_app.py tests/test_main.py -q` → Expected: the new tests FAIL with 404.
- [ ] **Step 3: Implement.**
  - Both endpoints are plain `def`, like `/ocr`.
  - In `README.md`, document the three required variables and point to `.env.example`: copy it to `.env` and fill it in.
  - Commit `.env.example` (it already lists all three).
- [ ] **Step 4: Run.** `python -m uv run pytest -q` → Expected: all PASS.
- [ ] **Step 5: Commit.** `feat(ocr): serve gemini cleaning and synonym checks`

---

### Task 5: Review script and the main-side client

**Files:**

- Create:
  - `ai-service/src/meal_ai/clean/review.py`
  - `ai-service/tests/fixtures/clean/*.txt`: the six inputs below.
  - `src/main/ai/clean.ts`
- Modify: `package.json`, adding the script `"clean:review": "python -m uv run --directory ai-service python -m meal_ai.clean.review"`.
- Test:
  - `ai-service/tests/test_review.py`
  - `src/main/ai/__tests__/clean.test.ts`

**Interfaces:**

- Consumes: `Cleaner`, `Block` (Task 3); `load_cleaner` (Task 4); `PaddleEngine`, `assemble_text`, `kept_lines` (stage 1); `aiService`, `AiServiceError` (`src/main/ai/service.ts`); `OcrBlock` (`src/main/ocr/client.ts`).
- Produces:
  - `review.run(inputs: Path, output: Path, cleaner: Cleaner, read_image: Callable[[Path], tuple[str, list[Block]]], ingredient_tags: list[str], model: str) -> list[Path]`.
    - For every `.txt` input, the text is the file and there are no blocks. For every `.jpg/.jpeg/.png/.webp`, `read_image` is used.
    - It writes `<output>/<stem>.json` with `{source, raw_text, title, text, products, model}` (UTF-8, `ensure_ascii=False`, indent 2) and returns the written paths.
  - CLI: `python -m meal_ai.clean.review INPUT_DIR [--out DIR] [--tags FILE]`. `--out` defaults to `INPUT_DIR/cleaned`; `--tags` is one label per line.
  - In `src/main/ai/clean.ts`:

```ts
export interface CleanProduct {
  name: string
  tag: string | null
}
export interface CleanResult {
  title: string
  text: string
  products: CleanProduct[]
}
export const CLEAN_TIMEOUT_MS = 360_000
export const cleanRecipe: (input: {
  text: string
  blocks?: OcrBlock[]
  ingredientTags: string[]
}) => Promise<CleanResult>
export const findSynonyms: (
  names: string[],
  ingredientTags: string[]
) => Promise<Record<string, string | null>>
```

The request bodies use `ingredient_tags`. `AiServiceError` becomes `Error('Cleaning failed: <message>')`; other errors pass through.

- [ ] **Step 1: Write the fixture inputs.**
  - Copy `ai-service/tests/fixtures/output/{beef-three-column,pork-two-column,mexican-soup-boxed}.txt` into `ai-service/tests/fixtures/clean/`.
  - Add the three texts the user pasted on 2026-12-17 as `tomato-seafood.txt`, `chicken-bean-soup.txt` and `bride-soup.txt`, exactly as below.
  - Add `ai-service/tests/fixtures/clean/cleaned/` to `.gitignore`.

`tomato-seafood.txt`:

```
оматный с морепродуктами

На 2-4 порции 500 г замороженного морского коктейля 1 стакан томатной пасты 2томата 1 болгарский перец 1морковь 1 луковица растительное масло 2ч.ложки паприки

Готовим:

1. Очистите и нарежьте кубиками лук с морковью. Затем, обжарив до

мягкости, добавьте томатную пасту и паприку. Тушите все 5 мин. За 1-2 мин. до готовности добавьте томаты, нарезанные кубиками. 2. В кастрюлю выложите морепродукты и овощи в томате. Посолите по вкусу, залейте 6 стаканами воды и варите 15-20 мин. 3. Перец нарежьте соломкой и припустите на растительном масле. Вам нужно, чтобы он лишь слегка стал мягким. 4. Перед подачей в горячий суп положите перец.
```

`chicken-bean-soup.txt`:

```
КУРИНЫЙ CYIC ФАСОЛЬЮ

НА 4 Порции: • 400 г картофеля я • 2 моркови • 1 луковица 400 г куриного филе • 1 стручок сладкого перца • 1 л куриного бульона • 150 г замороженного горошка • 150 г замороженной фасоли  4 ст. л. соевого соуса • молотый черный перец

ПРИГОТОВЛЕНИЕ:

Картофель и морковь очистить,нарезать небольшими ломтиками. Лук очистить и порубить.

2Куриное филе вымыть и нарезать кубиками.Стручок сладкого перца разрезать пополам и удалить плодоножку с семенами.Мякоть нарезать соломкой.

③ В кастрюле довести до кипения бульон на сильном огне. Положить куриное филе и варить 15 мин. Добавить морковь, лук и картофель. Варить 10 мин.

Добавить сладкий перец, горошек и фасоль.Приправить соевым соусом и перцем. Довести до кипения. Варить 10 мин на слабом огне, прикрыв крышкой.
```

`bride-soup.txt`:

```
Национальнаякухня

Перед свадьбой турецкие невесты варят этот суп. ЕЛЕНА НЕКРАСОВА, Г. ВЛАДИВОСТОК

невесты Ezogelin orbas

180r булгура • 8о г красной чечевицы 100 г лука •банка (425 мл) помидоров в соб. соку • 1,5-2 л бульона ИЛИ Воды • 2О г СЛИВ. масла•по 1ч.л. сухой мяты и паприки 2 ст.л томатной пасты 1ст.л.измельченной КИНЗЫ /2 ч. Л МОЛОТОЙ 3иры 2 зубчика чеснока Соль перец паприка

1.Лук нарезать кубиками и обжарить в кастрюле с толстым дном на сливочном масле до легкой золотистости.Туда же добавить томата-пасту, булгур и чечевицу, измельченные помидоры вместе с соком и все приправы,кроме чеснока и кинзы. Потушить несколько минут и разбавить бульоном или водой.

2.Оставить вариться до готовности круп. У меня на это ушло 25 мин.

3.В конце добавить пропущенный через пресс чеснок и кинзу.

4.Перемешать, выключить и дать 1о мин настояться под крышкой. Посыпать паприкой при подаче.
```

- [ ] **Step 2: Write the failing tests.**

  `test_review.py`:
  - `test_review_writes_one_json_per_input`: a tmp dir with `a.txt` and `b.txt`, run with `FakeCleaner`. Two JSON files are written, each with all six keys, `raw_text` equal to the input and `model` as given.
  - `test_review_uses_read_image_for_photos`: a dummy `x.png` and a stub `read_image`. The JSON `raw_text` comes from the stub.

  `clean.test.ts`, mocking `../service` as `client.test.ts` does:
  - `posts text, blocks and ingredient_tags to /clean with the cleaning timeout`
  - `posts names to /synonyms and returns the matches map`
  - `wraps a service error as Cleaning failed`
  - `cleaning timeout outlasts the service's rate-limit cap`: `expect(CLEAN_TIMEOUT_MS).toBeGreaterThan(300_000)`

- [ ] **Step 3: Run.** `python -m uv run pytest tests/test_review.py -q` and `npx vitest run src/main/ai` → Expected: FAIL.
- [ ] **Step 4: Implement.** The CLI's `read_image` builds one `PaddleEngine`, lazily, and returns `(assemble_text(blocks), [Block(label, "\n".join(kept_lines(b)), bbox) for kept blocks])`. The cleaner comes from `load_cleaner()`, after `load_dotenv`. When `load_cleaner()` returns no cleaner, the CLI exits 2 and prints its message.
- [ ] **Step 5: Run.** The same commands → Expected: PASS.
- [ ] **Step 6: Commit.** `feat(ocr): add a review run for gemini cleaning and its main-side client`

---

### Task 6: Product resolution (`tags/resolve.ts`)

**Files:**

- Create:
  - `src/main/tags/slug.ts`: move `toSlug` here from `ipc/tags.ts` and export it.
  - `src/main/tags/resolve.ts`
- Modify: `src/main/ipc/tags.ts`, importing `toSlug`.
- Test: `src/main/tags/__tests__/resolve.test.ts`, using a real in-memory DB with migrations and seed, as the other tag tests do.

**Interfaces:**

- Consumes: `normalizeTokens`, `normalizeSurface` (`normalize.ts`); `CleanProduct` (Task 5).
- Produces:

```ts
export type FindSynonyms = (
  names: string[],
  ingredientTags: string[]
) => Promise<Record<string, string | null>>
export interface ProductPlan {
  tagIds: number[] // existing enabled tags to attach
  aliases: { tagId: number; lemma: string }[] // synonym aliases to add
  create: string[] // labels of new ingredient tags
}
export const ingredientTagLabels: (db: Database.Database) => string[] // enabled kind='ingredient', by label
export const resolveProducts: (
  db,
  products: CleanProduct[],
  findSynonyms: FindSynonyms
) => Promise<ProductPlan>
export const applyProductPlan: (db, plan: ProductPlan) => number[] // caller owns the transaction; returns all tag ids, deduped
```

**Rules** (spec "Product resolution", with one ruling). The spec's step 2 says "enabled aliases of enabled ingredient tags", but its preceding paragraph says labels are checked against all tags, so that a disabled or other-kind tag is never duplicated. Step 2 therefore checks the enabled aliases of **all** tags, and a hit on a disabled tag drops the product.

- **Label key:** `normalizeSurface(label)` compared to `normalizeSurface(name)`.
- **Stem-set key:** `normalizeTokens(name).sort().join(' ')` against each alias lemma split, sorted and joined.
- **Order:**
  1. The `tag` label, then the `name` label.
  2. Then the stem set.
  3. Then one `findSynonyms` call for all leftovers. It is skipped when nothing is left over. A returned label is resolved by label key among enabled ingredient tags; an unknown label counts as `null`.
  4. A synonym hit attaches that tag and adds the alias `normalizeTokens(name).join(' ')`, unless that lemma is empty or exists on any tag.
  5. Still `null` → `create`, with the label's first letter upper-cased, deduped by stem-set key.
- **Disabled tags:** a match at any step on a disabled tag drops the product.
- **Applying the plan:** `applyProductPlan` inserts:
  - each alias as `(tag_id, lemma, 0, 'user')`
  - each new tag as `kind='ingredient'`, `source='user'`, with slug `toSlug(label)`
  - the new tag's primary alias `normalizeTokens(label).join(' ')`, using `INSERT OR IGNORE`

  It returns `plan.tagIds` plus the new ids, deduped.

- [ ] **Step 1: Write the failing tests:**
  - `reuses a tag whose label differs only in case or ё`
  - `matches a name to an alias regardless of word order` (seed `Болгарский перец` against `Перец болгарский`)
  - `matches a name through an existing alias` (`Томаты` → `Помидор`)
  - `drops a product whose tag is disabled`
  - `uses a tag of another kind with the same label`
  - `asks for synonyms only for leftovers, in one call`
  - `makes no synonym call when every product matched`
  - `adds a synonym as an alias of the matched tag`
  - `adds no alias when another tag owns the lemma`
  - `treats a synonym label not in the library as new`
  - `creates one tag for two new names with the same stems`
  - `creates a new ingredient tag with its primary alias and a user source`
  - `applyProductPlan returns existing and new ids without duplicates`
- [ ] **Step 2: Run.** `npx vitest run src/main/tags` → Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `slug.ts` and `resolve.ts`, and update `ipc/tags.ts`.
- [ ] **Step 4: Run.** `npx vitest run src/main/tags src/main/ipc` → Expected: PASS.
- [ ] **Step 5: Commit.** `feat(tags): resolve gemini products to tags with a synonym check`

---

### Task 7: Photo ingest uses cleaning

**Files:**

- Modify:
  - `src/main/ingest/pipeline.ts`
  - `src/shared/types.ts`: add `'cleaning'` to `IngestStatus`, after `'ocr'`.
  - `src/renderer/src/routes/add.tsx`: `cleaning: 'Cleaning…'`, with a colour like `ocr`'s.
  - `e2e/helpers.ts`: `launchApp` passes `env: { ...process.env, MEAL_AI_CLEANER: 'fake' }`.
- Test:
  - `src/main/ingest/__tests__/pipeline.test.ts`: mock `../../ai/clean`.
  - `src/renderer/src/__tests__/add.test.tsx`: add `['cleaning', 'Cleaning…']` to the status table.
  - `e2e/happy-path.spec.ts`: unchanged; it must still pass.

**Interfaces:**

- Consumes:
  - `runOcr` → `{ text, blocks }`
  - `cleanRecipe`, `findSynonyms` (Task 5)
  - `ingredientTagLabels`, `resolveProducts`, `applyProductPlan` (Task 6)
  - `applyMachineTags`
  - `titleFromOcr(text, fileName)`, kept and used on Gemini's title so an empty or junk title falls back to the file name

**Flow after OCR** (spec "Flow" and "Empty results"):

- **Empty OCR text:** no status `cleaning` and no calls. Save with `title = titleFromOcr('', basename)`, `text = ''` and no tags.
- **Otherwise:**
  1. Emit `cleaning`.
  2. `cleanRecipe({ text, blocks, ingredientTags: ingredientTagLabels(db) })`.
  3. An empty `result.text.trim()` is an error: `Cleaning returned no recipe text`.
  4. `plan = await resolveProducts(db, result.products, findSynonyms)`.
  5. Any error in steps 2–4 removes the picture and the thumbnail and emits `error` with the message, just like the OCR failure branch.
  6. Emit `tagging`.
  7. In one transaction: insert the recipe with `title = titleFromOcr(result.title, basename)` and `text = result.text`, then `applyMachineTags(db, id, applyProductPlan(db, plan).map((tagId) => ({ tagId, confidence: 1 })))`.
- **Imports:** `extractTags` and `machineTagText` are no longer imported here.

- [ ] **Step 1: Write the failing tests** in `pipeline.test.ts`:
  - `saves the cleaned title, text and product tags, not the raw OCR`: OCR returns `RAW`; clean returns title `Свинина со сливами`, text `• 300 г свинины` and products `[{name:'Свинина', tag:'Свинина'}]`. The row has that title and text, one `recipe_tags` row for Свинина with `source='ocr'` and `confidence=1`, and no dish-type or cuisine tags.
  - `reports cleaning between ocr and tagging`
  - `fails the photo and removes its files when cleaning fails`: `cleanRecipe` rejects with `Error('Cleaning failed: Gemini is not configured: set GEMINI_API_KEY in .env')`. That error is emitted, both files are gone and there is no row.
  - `fails the photo when cleaning returns no text`
  - `fails the photo and removes its files when the synonym check fails`
  - `saves an empty OCR read without calling the cleaner`
  - `falls back to the file name when the cleaned title is empty`
  - `creates a tag for a new product`: a product name not in the library becomes a new tag attached to the recipe.

  In `add.test.tsx`, add the status row.

- [ ] **Step 2: Run.** `npx vitest run src/main/ingest src/renderer/src/__tests__/add.test.tsx` → Expected: FAIL.
- [ ] **Step 3: Implement** the flow, the status and the e2e env.
- [ ] **Step 4: Run.**
  - `npm run typecheck && npm run lint && npm test -- --run` → Expected: PASS.
  - `npm run test:e2e` → Expected: 2 passed. The photo flow runs through the fake cleaner and still finds pork by `Свинина`.
  - Then `Get-Process python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*meal-planner*' }` → Expected: nothing.
- [ ] **Step 5: Commit.** `feat(ocr)!: clean photo recipes with gemini before saving`, with the footer `BREAKING CHANGE: photo recipes store gemini-cleaned text and title and are tagged only with gemini products; adding a photo needs GEMINI_API_KEY, MEAL_AI_GEMINI_MODEL and MEAL_AI_GEMINI_RPM in .env.`

---

### Task 8: Documentation

**Files:**

- Modify:
  - `docs/SPECS.md`:
    - FR-I3: the step after OCR is Gemini cleaning; the title is Gemini's; tags are products only.
    - FR-I5: a cleaning failure is handled like an OCR failure.
    - §4: Privacy notes that photo text goes to Gemini; Offline notes that adding a photo needs the network.
  - `CLAUDE.md`:
    - Data-flow step 2.
    - The "What this is" paragraph: the app now also calls Gemini for photos.
    - The Testing note: e2e uses the fake cleaner, and no test calls Gemini.
  - `src/main/ocr/CLAUDE.md`: the title now comes from Gemini, with `titleFromOcr` as the fallback.
  - `src/main/tags/CLAUDE.md`: photo tags come from `resolve.ts`; resolution-created tags are ordinary `user` rows that web matching also uses; the alias-ownership guard.
  - `ai-service/README.md`: running `npm run clean:review <folder>`.

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Check.**
  - `npx prettier --check docs CLAUDE.md src/main/ocr/CLAUDE.md src/main/tags/CLAUDE.md` → Expected: clean.
  - `rg -n "titleFromOcr\(text|extractTags\(db, machineTagText\(title, text\)\)" src/main/ingest` → Expected: no output.
- [ ] **Step 3: Commit.** `docs(ocr): document gemini cleaning of photo recipes`
