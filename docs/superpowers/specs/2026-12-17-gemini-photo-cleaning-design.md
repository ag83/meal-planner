# Gemini cleaning for photo recipes — design

Date: 2026-12-17. Status: implemented in PR #9 (updated 2026-12-18 for LangChain and the review fixes).

## Intent

Stage 2 of the AI layer. Stage 1 (PR #8) moved OCR into the local Python service (`ai-service/`). OCR text
is still messy: Latin look-alikes, glued words, broken bullets, digits read as letters, blocks out of
order, magazine blurbs, and the author's name and city. This stage puts one cheap Gemini call after OCR
that cleans the text, removes personal names, pulls out the title and lists the products, and saves those
instead of the raw OCR.

Why: clean text and product tags are the foundation for semantic and similar-recipe search later, and
person and city names would skew those results. The project is also an AI-engineering showcase that will
get evals, so the output must be easy to score field by field. Start with the cheapest model and look at
the results before reaching for anything bigger.

## Goals

1. **Clean the OCR text** (one Gemini call per photo, text only — no image is sent):
   - restore missing spaces (`2томата`, `нежным,со`, `покрышкой`) and join lines broken inside a sentence
     (`обжарив до` / `мягкости` is one sentence, not two paragraphs);
   - fix Latin look-alikes in Russian words (`CYIC` → `суп`, `3иры` → `зиры`) and letters read as digits
     or digits read as letters (`1о` → `10`, `8о` → `80`, `2О` → `20`, `180r` → `180 г`, `/2` → `½`);
   - lower stray capitals (`КИНЗЫ`, `ВЛИТЬ 100-1 50 мл ВОДЫ` → `влить 100–150 мл воды`);
   - drop OCR debris (a stray `я` after `картофеля`);
   - write the text in the Markdown subset below (Output format): each ingredient on its own `- `
     line; the servings line (`На 2–4 порции`, `На 4 порции:`) on its own line before the list;
   - each numbered step its own paragraph, numbered `1.`, `2.`; circled or glued numbers (`③`,
     `2Куриное`) normalised; a lost first number restored when the rest are numbered;
   - put blocks in reading order, using the OCR block layout (label and bounding box per block);
   - drop supplementary blocks: rubric headings (`Национальная кухня`), blurbs and lead-ins
     (`Перед свадьбой турецкие невесты варят этот суп.`), photo credits (`Фото автора`), page furniture.
2. **Remove personal names**: names of people and places that identify the author or source
   (`Ярославазюзина, г.Саянск`, `ЕЛЕНА НЕКРАСОВА, Г. ВЛАДИВОСТОК`). Place words that describe the dish stay
   (`по-мексикански`, `турецкие`), and so do first-person cooking remarks (`У меня на это ушло 25 мин.`).
3. **Extract products** from the ingredient list only (never from the steps): nominative case, keep the
   product's identity, drop its state (`замороженный горошек` → `Горошек`, `Куриное филе`,
   `Томатная паста`, `Красная чечевица`), synonyms collapsed (`сладкий перец` → `Болгарский перец`,
   `томаты` → `Помидор`). Widely available products are left out, from an editable list: salt, sugar,
   flour, black pepper, water, vegetable oil.
4. **Extract the title**, corrected and in sentence case (`КУРИНЫЙ CYIC ФАСОЛЬЮ` →
   `Куриный суп с фасолью`), and remove it from the text.
5. **Save** to the recipe: the title, the cleaned text, and the products as ingredient tags. The raw OCR
   text is not saved.
6. **New products become tags right away, after a synonym check** (below).
7. **Rate limits are waited out**, never failed on, as long as waiting is reasonable (below).

## Output format (decided 2026-12-18)

The cleaned `text` is a small Markdown subset, chosen so it reads well as plain text too:

```
На 2–4 порции

## Ингредиенты
- 2 томата
- 300 г морепродуктов

## Для соуса
- 1 ст. л. сливочного масла

## Приготовление
1. Томаты нарезать…

2. Затем, обжарив до золотистого цвета, …
```

- **Allowed:** `## ` section headings, `- ` ingredient lines, `N. ` numbered steps, plain paragraphs, and
  a blank line between paragraphs. Nothing else.
- **Headings:** `## Ингредиенты` and `## Приготовление` are always written when the recipe has that
  part, even if the page has no such heading. Sub-parts the page names (`Для соуса`, `Для теста`) become
  their own `## ` headings, worded as on the page. The servings line comes before the first heading.
- **Not allowed:** bold, italics, links, images, tables, code, block quotes, HTML, and `#` or `###`
  headings. The prompt forbids them. The service removes their markers after the call (`**`, `__`, a
  leading `>`, `#`/`###` turned into `## `, HTML tags removed) instead of failing the photo.
- **Why Markdown:** headings mark where the ingredients and steps start, so semantic search can later
  split a recipe on them, evals can score ingredients and steps separately, and the future web AI pipeline
  can produce the same format.
- **Display:** unchanged for now. The recipe view shows `text` as plain pre-wrapped text, where this subset
  reads fine. A Markdown renderer is a later change and a new dependency, which needs the user's approval.
- **Storage:** the `recipes.text` column, no schema change. Web recipes keep plain text until their own
  AI stage. Tag matching skips the Markdown symbols as punctuation.
- The hand-cleaned eval texts are written in this same format.

## Non-goals

- Dish type and cuisine: the classification stage. Photo recipes get **no** dish-type or cuisine tags in
  this stage (the dictionary is no longer run on them).
- Web recipes: unchanged, still dictionary-tagged. They move to this pipeline in a later stage, so the
  pieces below are built to be reused by them (see Ready for web recipes).
- Sending the photo to Gemini. Words the OCR dropped (`Т` of `Томатный`, `соль`, `Суп` of `Суп невесты`)
  stay missing; the model must not guess them.
- A review screen for AI-created tags; local models; evals beyond the eval run below (no dashboards,
  no automatic prompt tuning, no eval in tests or CI); re-cleaning recipes already in a vault.

## Anti-goals (a failure even if it runs)

- A quantity, unit or number changed other than a recognised OCR misread (`1о` → `10`).
- An ingredient, step or sentence that is not on the page appears in the text or the product list.
- Real foreign words turned Cyrillic (`Ezogelin orbas` stays).
- Duplicate tags for one product (`Красная чечевица` and `Чечевица красная`).
- A recipe saved with raw text because cleaning failed silently.
- A test, pre-push hook or CI run that calls the real Gemini API.

## Constraints

- **Provider and model**: Gemini free tier, `gemini-3.5-flash-lite` (decided 2026-12-12).
- **Configuration comes only from the environment, with no defaults in code** (user rule, 2026-12-17):
  `GEMINI_API_KEY`, `MEAL_AI_GEMINI_MODEL` and `MEAL_AI_GEMINI_RPM` are all required. In dev they live
  in the repo-root `.env` (git-ignored); every variable is listed in `.env.example`, and the user copies
  it to `.env` and fills in the real values. If any is missing or invalid, OCR still works and cleaning
  fails with a message naming the variables. Privacy is explicitly not a concern for this stage.
- **New Python dependencies approved by the user**: `google-genai` (official SDK) and `python-dotenv`
  (2026-12-17); `langchain-google-genai` (2026-12-18), which brings `langchain-core` and `langsmith`.
  LangChain's tracing stays off unless a `LANGSMITH_*` variable is set, so nothing leaves the machine
  but the Gemini requests.
- The service still owns no data: main sends it the text, blocks and current ingredient tag labels; main
  writes the database. All Russian stemming stays in `src/main/tags/normalize.ts` (single-normalizer rule).
- Photo batches already run one photo at a time; the service needs no request queue beyond that.
- Root and `ocr/` CLAUDE.md rules apply: Conventional Commits, no WHAT comments, coverage ≥ 70 %, tests
  green before push, never a real vault.

## Approaches considered

- **A. One Gemini call per photo, plus a synonym call only when needed — chosen by the user.** One request
  returns structured JSON with every field; separate fields still let evals score each stage. One request
  per photo keeps free-tier waits shortest.
- **B. Two calls (clean, then extract).** Simpler prompts, each swappable to a local model, at twice the
  requests. Splitting A into B later is a small change.
- **C. Four calls, one per stage.** Clearest per-stage evals, four times the requests, and early mistakes
  carry into later stages.

## Design

### Flow (photo ingest)

`ingest/pipeline.ts`, after OCR:

1. `POST /clean` to the service with `{ text, blocks, ingredient_tags }` — the OCR text, its blocks, and
   the labels of every enabled `kind='ingredient'` tag.
2. The service makes one Gemini call and returns
   `{ title, text, products: [{ name, tag }] }` where `tag` is the existing label the model matched, or
   `null` for a product it believes is new. Products on the excluded list are removed by the service after
   the call as well as by the prompt (case-insensitive, `ё`=`е`).
3. Main resolves products to tag ids (below), creating tags and aliases as needed.
4. Main inserts the recipe with Gemini's title (file name if the title is empty) and cleaned text, and its
   tags with `source='ocr'`, `confidence=1.0`, through `applyMachineTags`, in one transaction.

**Empty results.** If OCR found no text, Gemini is not called and the photo is saved as today: empty
text, file name as title, no tags (FR-I5). If OCR found text but Gemini returns empty cleaned text, the
photo fails with `Cleaning returned no recipe text`; a recipe cannot be edited or re-cleaned, so saving it
would leave it unreadable for good. Zero products with non-empty text is saved: some recipes use only
excluded products.

Any failure of `/clean` or `/synonyms` after retries fails the photo exactly like an OCR failure: files
removed, error row with the reason, nothing saved. A new ingest status `cleaning` (UI text `Cleaning…`)
sits between `ocr` and `tagging`.

### Product resolution and the synonym check (main)

Labels are compared as written, case-insensitively with `ё`=`е` and **never by stems** (`печень` and
`печенье` stem alike), against **all** tags, disabled and of any kind.
A product that lands on a disabled tag is dropped: the user turned that tag off, and creating a new one
would undo their choice. A product that lands on a tag of another kind (a user tag `Рис`) uses that tag
rather than creating a second one.

For each product name:

1. `tag` names an existing tag label → that tag.
2. Otherwise, normalise the name through `normalize.ts` and compare its stem set, ignoring word order,
   with the enabled stem-mode aliases of **ingredient** tags (disabled ones included, so a hit on a
   disabled tag drops the product) → that tag on a match (`Чечевица красная` ↔ `Красная чечевица`;
   `Томаты` ↔ `Помидор` through its alias). Dish-type and cuisine aliases never match here, so `бульон`
   does not tag `Суп`. A name that equals an exact-mode alias (`печенье`) is a stemmer homonym: it skips
   this step and the model's `tag`, and goes on to step 3.
3. Names still unmatched go, in one batch, to `POST /synonyms` `{ names, ingredient_tags }`. The service
   asks Gemini whether each name means the same product as an existing tag and returns
   `{ name: label | null }`. A returned label that is not in the list counts as `null`.
4. A name mapped to an existing tag → that tag, and the name is added as a stemmed alias of it, so later
   photos match it in step 2 without a call. The alias is not added if another tag already owns that
   lemma (the matcher takes the first hit, so a shared lemma would make matching arbitrary).
5. A name still `null` → a new tag: `kind='ingredient'`, label as given (first letter upper case), slug
   from the existing `toSlug` (which is always unique), with its primary alias. Step 2's label check
   already ran, so this never duplicates an existing label.

**Web recipes see these tags too.** Tags and aliases created here are ordinary `user` rows (no schema
change, decided by the user), so the web dictionary matcher uses them: a web recipe that mentions
`томатная паста` gets the tag a photo created. The guards in step 4, the bare-word rules below and the
excluded list keep a bad name from swallowing other products on web pages.

**Unqualified pepper and oil**: the prompt requires `перец` and `масло` to be qualified
(`Болгарский перец`, `Оливковое масло`, `Сливочное масло`). A bare `перец` in an ingredient list means
black pepper and is excluded (`перец` is in the excluded list); a bare `масло` with nothing to qualify it
is dropped.

Tags and aliases created here get `source='user'` (aliases `match_mode='stem'`). Creation happens inside
the same transaction as the recipe insert; `/synonyms` is called before the transaction opens.

### Retag all is removed

The Settings action, `tags:retagAll`, its preload and renderer wiring, and their tests go. Photo tags now
come from Gemini, and re-running the dictionary over them would bring back dish-type and cuisine tags.
`machineTagText` stays for web save. SPECS FR-T4 is removed; the root and tags CLAUDE.md mentions of
Retag all are updated (a seed change now reaches only recipes added afterwards).

### Ready for web recipes

Web recipes join this pipeline later. So that the later stage adds a call rather than reworking this one:

- `/clean` takes `blocks` as optional (a web page has none) and treats the input as text to clean
  whatever its source; a web stage may add a products-only request, which the prompt files allow by
  keeping the cleaning rules and the product rules in separate files (`prompt_clean.md`,
  `prompt_products.md`) joined for the photo call.
- `tags/resolve.ts` exposes `resolveProducts(db, products, findSynonyms)` that knows nothing of photos;
  ingest calls it, and `web/save.ts` can call it later in place of `extractTags`.
- The cleaning client lives in `src/main/ai/`, not under `ocr/`.

### Service (`ai-service/`)

- New package `meal_ai/clean/`:
  - `gemini.py` — Gemini through LangChain (`langchain-google-genai`, decided 2026-12-18): structured
    output from a Pydantic schema, temperature 0, model from env, requests paced to
    `MEAL_AI_GEMINI_RPM` by LangChain's rate limiter, a 60 s call timeout. Failures are sorted into
    `GeminiError` (shown to the user), `GeminiUnavailable` (retried) and `RateLimited`.
  - `retry.py` — retries `429`/`503` using the server's retry delay when given, else exponential backoff,
    until 5 minutes have passed in all (calls included). A response that says the **daily** quota is
    exhausted is not retried: the photo fails with `Gemini daily limit reached`. LangChain's own retries
    are off because it ignores the retry delay and cannot tell a daily quota.
  - `prompt_clean.md` and `prompt_products.md` — the instructions, built from the goals above; loaded at
    start.
  - `excluded_products.txt` — one name per line (`соль`, `сахар`, `мука`, `черный перец`, `вода`,
    `растительное масло`, `подсолнечное масло`, `перец`); editable without code changes.
  - `pipeline.py` — `clean(text, blocks, ingredient_tags) -> CleanResult` and
    `synonyms(names, ingredient_tags) -> dict`.
- `app.py`: `POST /clean` and `POST /synonyms`, same token, same error shape.
- `__main__.py`: loads the repo-root `.env` with `python-dotenv` if present (an existing env var wins).
  Missing or invalid Gemini settings do not stop the service (OCR still works); `/clean` and
  `/synonyms` return `503 {"error": "Gemini is not configured: set <names> in .env"}`.
- An eval set and an eval run (decided 2026-12-18), in `meal_ai/evals/`:
  - `npm run eval:dump -- <photos> <cases>` writes our real OCR output (`raw.txt`, `blocks.json`) for each
    photo into its own case folder, with `expected.md` (a copy of the raw text to clean by hand) and
    `meta.json` (`status`, `split`, `title`, `products`, `names`). It never overwrites an existing case.
  - `npm run eval:clean -- <cases>` runs the cleaner on every case marked done and scores it: title match,
    product precision and recall, numbers lost or added, words mixing Latin and Cyrillic, names left, and
    text similarity. It writes one JSON per case and a summary per run.
  - About 30 cases, chosen to cover every problem in Goals 1–4 at least three times; about a third are
    held out and not looked at while tuning the prompt.
  - The case data is git-ignored (`ai-service/evals/`): the repo is public and the cases are cookbook
    pages. It calls Gemini only when run by hand.

### Main (`src/main/`)

- `ai/clean.ts` (or beside `ocr/client.ts`): `cleanRecipe` and `findSynonyms` over `aiService.post`, with a
  timeout that covers the retry waits and one more call (420 s: 300 s of retries plus a 60 s call).
- `tags/resolve.ts`: product resolution above; writes through prepared statements.
- `ingest/pipeline.ts`: drops `titleFromOcr` and `extractTags` for photos; uses the flow above.
- Retag all removed (above).

### Testing

- No test calls Gemini. Python tests use a fake Gemini client; the e2e flow uses `MEAL_AI_ENGINE=fake`
  plus a fake cleaner that returns a fixed result.
- Python: schema and prompt assembly, excluded-product filtering, the retry policy (retry delay
  honoured, backoff, daily-limit fails fast, 5-minute cap counting call time) with a fake clock, the
  LangChain model built with pacing, a timeout and no library retries, `/clean` and `/synonyms`
  error mapping, missing key.
- TypeScript: product resolution (label match, stem-set match regardless of order, synonym call only for
  leftovers, alias added, alias refused when another tag owns the lemma, new tag created, unknown label
  from the model treated as null, disabled tag dropped, other-kind tag reused),
  empty Gemini text fails the photo, empty OCR text skips Gemini,
  pipeline fails and removes files when cleaning fails.
- Eval cases: the user's hand-cleaned set (above), built from copies of their photos, including the
  three pasted on 2026-12-17. The eval run is by hand only.

## Left to the builder

- Prompt wording, whether to include worked examples in it, and the exact JSON schema field names.
- The block-layout format given to the model (labels plus coordinates normalised to the page).
- Backoff constants.
- File names inside `ai-service/src/meal_ai/clean/` and `src/main/`.
