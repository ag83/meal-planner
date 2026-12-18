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
- **Eval set.** A dump command writes our real OCR output for a folder of photos, for the user to clean by hand. An eval run scores the cleaner against those hand-cleaned cases. Both live in `meal_ai/evals/` and call Gemini only when run by hand.
- **Unchanged:** web recipes stay on the dictionary matcher.

**Tech Stack:** Python 3.12, FastAPI, Pydantic, `google-genai`, `python-dotenv`, pytest; Electron main in TypeScript, better-sqlite3, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-gemini-photo-cleaning-design.md`

> **Execution notes (2026-12-18).** The plan below is kept as written; the code differs in these places:
>
> - **LangChain replaced the hand-written Gemini client** (user decision, `langchain-google-genai` approved).
>   `GeminiGenerator(api_key, model, rpm, client=None)` builds a `ChatGoogleGenerativeAI` with
>   `InMemoryRateLimiter` pacing, a 60 s timeout and `max_retries=1`; `with_structured_output(schema)` does
>   the parsing. `rate_limit.py` / `RateLimiter(rpm, …)` became `retry.py` / `RetryPolicy(max_wait, clock,
sleep)`, which only retries (server delay, else backoff, daily quota fails fast) and counts elapsed time
>   including calls. `error_from` walks the exception's cause chain. `CLEAN_TIMEOUT_MS` is `420_000`, not
>   `360_000`.
> - **After the whole-branch review:** SDK transport errors are `httpx2`, so `error_from` also matches them;
>   Task 7's stem step uses only ingredient aliases (not all tags), labels are compared unstemmed, and a name
>   equal to an exact-mode alias skips the stem step and the model's `tag`; Task 8 keeps a non-empty Gemini
>   title as is (no `titleFromOcr`, which ingest no longer uses).
> - **Task 6's eval run** and the `.gitignore`d case folders are as planned; `npm run eval:dump` /
>   `eval:clean` are the commands.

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
- **Output format of `text`:** the spec's Markdown subset: `## ` headings, `- ` ingredient lines, `N. ` steps, plain paragraphs, blank lines between paragraphs. `## Ингредиенты` and `## Приготовление` are always written when the recipe has that part. Anything else is tidied by the service, never a failure.
- **Eval data stays out of git.** The repo is public and the cases are whole cookbook pages, so `ai-service/evals/` is git-ignored. Code lives in `ai-service/src/meal_ai/evals/`. Photos for the eval set are copies, never `data/pictures`.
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

1. **Case and `ё` variants:** Gemini returns a `tag` label that differs from the library only in case or `ё` (`чеснок`, `Чёрный…`). The existing tag must be reused, never duplicated. Task 7 test `reuses a tag whose label differs only in case or ё`.
2. **A 429 mid-batch:** the next photo waits, shows `Cleaning…`, and succeeds. Main must not time out before the service gives up. Task 3 test `test_retries_after_server_delay`; Task 6 test `cleaning timeout outlasts the service's rate-limit cap`.
3. **Excluded product in a different form:** `Чёрный перец` or `СОЛЬ` from the model must be filtered. Task 4 test `test_clean_drops_excluded_products_in_any_case`.
4. **One product new twice in a recipe:** `Красная чечевица` and `чечевица красная` must create one tag. Task 7 test `creates one tag for two new names with the same stems`.
5. **No Gemini settings:** a service started without the Gemini variables still does OCR. The photo fails with `Gemini is not configured: …` and its files are removed. Task 5 tests `test_clean_unconfigured_returns_503` and `test_load_cleaner_names_missing_settings`; Task 8 test `fails the photo and removes its files when cleaning fails`.

---

### Task 1: Raw OCR dump for the eval set (Python)

First, so the user can start hand-cleaning while the rest is built. It needs only stage 1's OCR.

**Files:**

- Create:
  - `ai-service/src/meal_ai/ocr/result.py`: `OcrBlock`, `OcrResponse` and `ocr_result`, moved out of `app.py`.
  - `ai-service/src/meal_ai/evals/__init__.py`
  - `ai-service/src/meal_ai/evals/dump_ocr.py`
- Modify:
  - `ai-service/src/meal_ai/app.py`: import from `ocr/result.py`; `/ocr` returns `ocr_result(engine.read(image))`.
  - `package.json`: `"eval:dump": "python -m uv run --project ai-service python -m meal_ai.evals.dump_ocr"`. `--project`, not `--directory`, so paths stay relative to where the user runs it.
  - `.gitignore`: `ai-service/evals/`.
- Test: `ai-service/tests/test_dump_ocr.py`. `test_app.py` must pass unchanged.

**Interfaces:**

- Consumes: `assemble_text`, `kept_lines`, `Block` (`meal_ai/ocr/assemble.py`); `load_engine` (`__main__.py`).
- Produces, in `ocr/result.py`:

```python
class OcrBlock(BaseModel): label: str; text: str; bbox: tuple[float, float, float, float]
class OcrResponse(BaseModel): text: str; blocks: list[OcrBlock]
def ocr_result(blocks: list[Block]) -> OcrResponse   # the body of today's /ocr return, unchanged
```

- Produces, in `evals/dump_ocr.py`:

```python
PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
@dataclass
class DumpReport: written: list[str]; skipped: list[str]   # case ids; skipped entries are "<id>: <reason>"
def dump(photos: Path, cases: Path, read: Callable[[bytes], OcrResponse]) -> DumpReport
```

- One case per photo directly in `photos` (not recursive, sorted by name). The case id is the file stem.
- It writes `cases/<id>/`:
  - `raw.txt`: `OcrResponse.text`
  - `blocks.json`: the blocks as a JSON list (UTF-8, `ensure_ascii=False`, indent 2)
  - `source.txt`: the photo's file name only
  - `expected.md`: a copy of the raw text, for the user to clean by hand
  - `meta.json`: `{"status": "todo", "split": "dev", "title": "", "products": [], "names": [], "notes": ""}`
- **A case folder that already exists is skipped, never overwritten,** so hand-cleaned work is safe to re-run over.
- A photo that fails to read is skipped with its error, and the run goes on.
- CLI: `python -m meal_ai.evals.dump_ocr PHOTOS_DIR CASES_DIR`. `read` is `lambda b: ocr_result(load_engine().read(b))`, with one engine built once. It prints one line per case, `written` or `skipped: <reason>`. It exits 1 if `PHOTOS_DIR` is missing.

- [ ] **Step 1: Write the failing tests** in `test_dump_ocr.py`, with a stub `read` returning `OcrResponse(text="Суп\n- 2 томата", blocks=[OcrBlock(label="text", text="Суп", bbox=(0, 0, 1, 1))])`:
  - `test_dump_writes_case_files`: `a.jpg` and `b.png` in a tmp folder (any bytes). Both case folders hold the five files; `expected.md` equals `raw.txt`; `meta.json` has `"status": "todo"`; `blocks.json` round-trips to the stub's blocks; `source.txt` is `a.jpg`.
  - `test_dump_ignores_other_files_and_subfolders`: `notes.txt` and `sub/c.jpg` produce no case.
  - `test_dump_never_overwrites_an_existing_case`: an existing `cases/a/expected.md` containing `hand cleaned` is unchanged, and `a` is in `skipped`.
  - `test_dump_skips_unreadable_photo`: `read` raises `ValueError("bad image")` for `b.png`. `a` is written and the skipped list has `b: bad image`.
  - `test_cli_with_fake_engine`: run `python -m meal_ai.evals.dump_ocr` as a subprocess with `MEAL_AI_ENGINE=fake` on a tmp folder holding one `.png`. Exit 0 and the case folder exists.
- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_dump_ocr.py -q` → Expected: FAIL (ImportError).
- [ ] **Step 3: Implement** `ocr/result.py` and switch `app.py` to it, then `dump_ocr.py`, the npm script and the `.gitignore` line.
- [ ] **Step 4: Run.** `python -m uv run pytest -q` → Expected: all PASS, `test_app.py` included.
- [ ] **Step 5: Commit.** `feat(ocr): dump raw ocr of a photo folder for the eval set`
- [ ] **Step 6: Tell the user** it is ready: copy photos to a folder outside `data/`, run `npm run eval:dump -- <that folder> ai-service/evals/clean`, then for each case clean `expected.md` by hand in the spec's Markdown format, fill `title`, `products` (normalised, excluded products left out) and `names` (the person and place names that must be removed), and set `"status": "done"`. Mark about a third `"split": "holdout"`. Then continue with Task 2.

---

### Task 2: Remove Retag all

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

### Task 3: Gemini client and rate limiter (Python)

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

### Task 4: Cleaning pipeline (Python)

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

- Consumes: `Generator`, `RateLimiter`, `GeminiError` (Task 3); `OcrBlock` (Task 1).
- Produces, in `pipeline.py`:

```python
Block = OcrBlock   # from meal_ai.ocr.result (Task 1); same fields: label, text, bbox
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
def tidy_markdown(text: str) -> str   # keeps the allowed subset, rewrites the rest (see Step 3)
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
  - `test_tidy_markdown_keeps_allowed_subset`: the spec's example text comes back unchanged.
  - `test_tidy_markdown_rewrites_the_rest`: `**Соус**` → `Соус`; `__а__` → `а`; `# Ингредиенты` and `### Для соуса` → `## …`; `> совет` → `совет`; `<b>x</b>` → `x`; lines starting `• ` or `* ` → `- `; three or more blank lines → one.
  - `test_clean_tidies_markdown`: the model's text `# Ингредиенты\n• 2 томата` comes back as `## Ингредиенты\n- 2 томата`.
  - `test_synonyms_drops_labels_not_in_list`: the model maps `Томаты` → `Помидор` and `Тыква` → `Кабачок`, with tags `["Помидор"]`. The result is `{"Томаты": "Помидор", "Тыква": None}`.
  - `test_synonyms_fills_missing_names_with_none`.
  - `test_synonyms_of_no_names_makes_no_call`: an empty `names` list gives `{}` and the generator is never called.
  - `test_load_excluded_reads_shipped_list`: it contains `соль`, `черный перец`, `перец` and `масло`.
  - `test_fake_cleaner_tags_by_prefix`: `FakeCleaner().clean("Свинина\n300 г свинины", None, ["Свинина", "Рис"])` returns the title `Свинина`, the text `300 г свинины`, and the one product `Свинина`.
- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_clean_pipeline.py -q` → Expected: FAIL (ImportError).
- [ ] **Step 3: Write the prompt files and `pipeline.py`.**

  `prompt_clean.md` covers the spec's Goals 1, 2 and 4: every listed fix and its example, plus the anti-goals as hard rules. The output format is:
  - the spec's Markdown subset (section "Output format"), with its example
  - the servings line on its own line, before the first heading
  - `## Ингредиенты` and `## Приготовление` always present when the recipe has that part; page-named sub-parts (`Для соуса`) as their own `## ` headings
  - one ingredient per `- ` line
  - each numbered step as its own `N. ` paragraph
  - a blank line between paragraphs
  - no bold, links, tables, HTML, or other heading levels

  It asks for the title to be returned separately, in sentence case, and left out of `text`. It also says that a word the OCR lost must not be guessed.

  `prompt_products.md` covers Goal 3:
  - take products from the ingredient list only, in the nominative case
  - keep the product's identity and drop its state
  - collapse synonyms
  - reuse an existing tag label in `tag` when it is the same product, otherwise `null`
  - qualify `перец`/`масло` (bare forms are left bare so the excluded list removes them)
  - leave out widely available products

  `prompt_synonyms.md` asks, for each name, whether it is the same product as one of the listed tags: return that exact label, or `null`.

  `clean` sends one request with `system = clean + "\n\n" + products` and `schema=CleanResult`, then post-filters the products and runs `tidy_markdown` on `text`. `tidy_markdown` works line by line with plain regexes; a numbered line (`1. `) is never touched. `synonyms` sends one request with `schema=SynonymResult`.

- [ ] **Step 4: Run.** The same command → Expected: PASS. Then `python -m uv run pytest -q` → Expected: all PASS.
- [ ] **Step 5: Commit.** `feat(ocr): clean ocr text and extract products with gemini`

---

### Task 5: `/clean` and `/synonyms` endpoints, env loading (Python)

**Files:**

- Modify:
  - `ai-service/src/meal_ai/app.py`
  - `ai-service/src/meal_ai/__main__.py`
  - `ai-service/README.md`
- Test:
  - `ai-service/tests/test_app.py`
  - `ai-service/tests/test_main.py`

**Interfaces:**

- Consumes: `Cleaner`, `Block`, `CleanResult`, `GeminiCleaner`, `load_excluded` (Task 4); `GeminiGenerator`, `RateLimiter`, `GeminiError` (Task 3); `FakeCleaner`.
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

### Task 6: Eval run and the main-side client

**Files:**

- Create:
  - `ai-service/src/meal_ai/evals/scoring.py`
  - `ai-service/src/meal_ai/evals/run.py`
  - `src/main/ai/clean.ts`
- Modify: `package.json`, adding `"eval:clean": "python -m uv run --project ai-service python -m meal_ai.evals.run"`.
- Test:
  - `ai-service/tests/test_eval_scoring.py`
  - `ai-service/tests/test_eval_run.py`
  - `src/main/ai/__tests__/clean.test.ts`

**Interfaces:**

- Consumes: `Cleaner`, `Block`, `CleanResult`, `product_key` (Task 4); `load_cleaner` (Task 5); the case layout written by `dump` (Task 1); `aiService`, `AiServiceError` (`src/main/ai/service.ts`); `OcrBlock` (`src/main/ocr/client.ts`).
- Produces, in `evals/scoring.py` (pure functions, no Gemini):

```python
def title_match(expected: str, got: str) -> bool            # equal after strip, lower-case, ё→е, inner spaces collapsed
def product_scores(expected: list[str], got: list[str]) -> dict
    # by product_key: {"precision": float, "recall": float, "missing": [..], "extra": [..]}; both empty → 1.0 and 1.0
def numbers_kept(expected: str, got: str) -> dict
    # number tokens compared as multisets: {"missing": [..], "added": [..]}
def latin_in_cyrillic(text: str) -> list[str]               # words mixing Latin and Cyrillic letters
def names_left(text: str, names: list[str]) -> list[str]    # names found in text, case-insensitive, ё=е
def similarity(expected: str, got: str) -> float            # difflib.SequenceMatcher ratio, 0..1
def score(case: "Case", result: CleanResult) -> dict        # all of the above under their names
```

A number token is `\d+(?:[.,]\d+)?` or one of `½ ¼ ¾ ⅓ ⅔`; a range `2–3` gives two tokens.

- Produces, in `evals/run.py`:

```python
@dataclass
class Case: id: str; raw: str; blocks: list[Block] | None; expected: str; title: str; products: list[str]; names: list[str]; split: str
def load_cases(root: Path, split: str) -> list[Case]          # split: "dev" | "holdout" | "all"
def run(root: Path, out: Path, cleaner: Cleaner, ingredient_tags: list[str], split: str, model: str) -> Path
```

- `load_cases` reads every `root/<id>/` whose `meta.json` has `"status": "done"`, sorted by id. A missing `blocks.json` gives `blocks=None`.
- `run` makes `out/<YYYYMMDD-HHMMSS>-<model>/`, writes one `<id>.json` per case (`{id, title, text, products, scores}`, UTF-8, `ensure_ascii=False`, indent 2) and `summary.json`, and returns that folder. A case whose cleaning raises is recorded with `{"error": message}` and counted, not fatal.
- `summary.json`: `{model, split, cases, errors, title_accuracy, product_precision, product_recall, numbers_missing, numbers_added, latin_words, names_left, similarity}`; rates are means over cases without errors, the counts are totals.
- CLI: `python -m meal_ai.evals.run CASES_DIR [--split dev] [--tags FILE] [--out DIR]`. `--out` defaults to `CASES_DIR/runs`; `--tags` is one ingredient label per line, otherwise no labels are sent. It loads `.env` like `main()` and gets the cleaner from `load_cleaner()`; with none it prints the message and exits 2. `model` is `MEAL_AI_GEMINI_MODEL`, or `fake` with `MEAL_AI_CLEANER=fake`. It prints the summary as `name: value` lines and the run folder.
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

- [ ] **Step 1: Write the failing tests.**

  `test_eval_scoring.py`:
  - `test_title_match_ignores_case_yo_and_spaces`: `Суп  невесты` matches `суп невесты`; `Ёжики` matches `ежики`; `Суп` does not match `Суп невесты`.
  - `test_product_scores`: expected `["Помидор", "Чеснок"]`, got `["помидор", "Кинза"]` → precision 0.5, recall 0.5, missing `["Чеснок"]`, extra `["Кинза"]`.
  - `test_product_scores_both_empty`: 1.0 and 1.0.
  - `test_numbers_kept`: expected `- 180 г булгура\n- 1,5–2 л воды`, got `- 180 г булгура\n- 1,5 л воды\n- 3 ст. л.` → missing `["2"]`, added `["3"]`.
  - `test_numbers_kept_counts_repeats`: `2 яйца, 2 томата` against `2 яйца` → missing `["2"]`.
  - `test_latin_in_cyrillic`: `KУРИНЫЙ суп Ezogelin` → `["KУРИНЫЙ"]` (Latin K); pure `Ezogelin` and pure Cyrillic words are not listed.
  - `test_names_left`: names `["Елена Некрасова", "Владивосток"]`, text containing `г. ВЛАДИВОСТОК` → `["Владивосток"]`.
  - `test_similarity_bounds`: identical texts → 1.0; empty against non-empty → 0.0.

  `test_eval_run.py`, on a tmp case folder built by hand:
  - `test_load_cases_reads_done_cases_only`: cases `a` (done, dev), `b` (todo) and `c` (done, holdout). `dev` → `[a]`, `holdout` → `[c]`, `all` → `[a, c]`.
  - `test_load_cases_without_blocks`: no `blocks.json` → `blocks is None`; with one → a list of `Block`.
  - `test_run_writes_cases_and_summary`: two done cases, `FakeCleaner`. The run folder holds `a.json`, `b.json` and `summary.json` with `cases == 2` and `errors == 0`.
  - `test_run_records_cleaner_errors`: a stub cleaner raising `GeminiError("boom")` on case `b`. `b.json` has `"error": "boom"` and `summary.json` has `errors == 1`.
  - `test_cli_exits_2_without_cleaner`: subprocess with the three Gemini variables set to `""` and no `MEAL_AI_CLEANER` → exit 2, and stderr or stdout contains `Gemini is not configured`.

  `clean.test.ts`, mocking `../service` as `client.test.ts` does:
  - `posts text, blocks and ingredient_tags to /clean with the cleaning timeout`
  - `posts names to /synonyms and returns the matches map`
  - `wraps a service error as Cleaning failed`
  - `cleaning timeout outlasts the service's rate-limit cap`: `expect(CLEAN_TIMEOUT_MS).toBeGreaterThan(300_000)`

- [ ] **Step 2: Run.** `python -m uv run pytest tests/test_eval_scoring.py tests/test_eval_run.py -q` and `npx vitest run src/main/ai` → Expected: FAIL.
- [ ] **Step 3: Implement** `scoring.py`, `run.py`, the npm script and `clean.ts`.
- [ ] **Step 4: Run.** The same commands, then `python -m uv run pytest -q` → Expected: all PASS.
- [ ] **Step 5: Commit.** `feat(ocr): score gemini cleaning against hand-cleaned cases and add its main-side client`

---

### Task 7: Product resolution (`tags/resolve.ts`)

**Files:**

- Create:
  - `src/main/tags/slug.ts`: move `toSlug` here from `ipc/tags.ts` and export it.
  - `src/main/tags/resolve.ts`
- Modify: `src/main/ipc/tags.ts`, importing `toSlug`.
- Test: `src/main/tags/__tests__/resolve.test.ts`, using a real in-memory DB with migrations and seed, as the other tag tests do.

**Interfaces:**

- Consumes: `normalizeTokens`, `normalizeSurface` (`normalize.ts`); `CleanProduct` (Task 6).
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

### Task 8: Photo ingest uses cleaning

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
  - `cleanRecipe`, `findSynonyms` (Task 6)
  - `ingredientTagLabels`, `resolveProducts`, `applyProductPlan` (Task 7)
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
  - `saves the cleaned title, text and product tags, not the raw OCR`: OCR returns `RAW`; clean returns title `Свинина со сливами`, text `## Ингредиенты\n- 300 г свинины` and products `[{name:'Свинина', tag:'Свинина'}]`. The row has that title and text, one `recipe_tags` row for Свинина with `source='ocr'` and `confidence=1`, and no dish-type or cuisine tags.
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

### Task 9: Documentation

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
  - `ai-service/README.md`: the eval workflow — copy photos to a folder, `npm run eval:dump -- <photos> ai-service/evals/clean`, clean each `expected.md` by hand, fill `meta.json` and set `"status": "done"`, then `npm run eval:clean -- ai-service/evals/clean`; mark about a third of the cases `"split": "holdout"` and do not look at their results while tuning the prompt.

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Check.**
  - `npx prettier --check docs CLAUDE.md src/main/ocr/CLAUDE.md src/main/tags/CLAUDE.md` → Expected: clean.
  - `rg -n "titleFromOcr\(text|extractTags\(db, machineTagText\(title, text\)\)" src/main/ingest` → Expected: no output.
- [ ] **Step 3: Commit.** `docs(ocr): document gemini cleaning of photo recipes`
