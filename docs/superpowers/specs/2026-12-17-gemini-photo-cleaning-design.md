# Gemini cleaning for photo recipes — design

Date: 2026-12-17. Status: draft for review.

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
   - one bullet format: each ingredient on its own line starting with `• `; the servings line
     (`На 2–4 порции`, `На 4 порции:`) on its own line before the list;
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

## Non-goals

- Dish type and cuisine: the classification stage. Photo recipes get **no** dish-type or cuisine tags in
  this stage (the dictionary is no longer run on them).
- Web recipes: unchanged, still dictionary-tagged.
- Sending the photo to Gemini. Words the OCR dropped (`Т` of `Томатный`, `соль`, `Суп` of `Суп невесты`)
  stay missing; the model must not guess them.
- A review screen for AI-created tags; removing Retag all; local models; evals tooling beyond saving
  reviewable outputs; re-cleaning recipes already in a vault.

## Anti-goals (a failure even if it runs)

- A quantity, unit or number changed other than a recognised OCR misread (`1о` → `10`).
- An ingredient, step or sentence that is not on the page appears in the text or the product list.
- Real foreign words turned Cyrillic (`Ezogelin orbas` stays).
- Duplicate tags for one product (`Красная чечевица` and `Чечевица красная`).
- A recipe saved with raw text because cleaning failed silently.
- A test, pre-push hook or CI run that calls the real Gemini API.

## Constraints

- **Provider and model**: Gemini free tier, `gemini-3.5-flash-lite` (decided 2026-12-12), overridable by
  env `MEAL_AI_GEMINI_MODEL` so other models can be compared. Key from env `GEMINI_API_KEY`; in dev it
  lives in the repo-root `.env` (git-ignored; `.env.example` documents it). Privacy is explicitly not a
  concern for this stage.
- **New Python dependencies approved by the user (2026-12-17)**: `google-genai` (official SDK) and
  `python-dotenv`.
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

Labels are compared case-insensitively with `ё`=`е`, against **all** tags, disabled and of any kind.
A product that lands on a disabled tag is dropped: the user turned that tag off, and creating a new one
would undo their choice. A product that lands on a tag of another kind (a user tag `Рис`) uses that tag
rather than creating a second one.

For each product name:

1. `tag` names an existing tag label → that tag.
2. Otherwise, normalise the name through `normalize.ts` and compare its stem set, ignoring word order,
   with the enabled aliases of enabled ingredient tags → that tag on a match (`Чечевица красная` ↔
   `Красная чечевица`; `Томаты` ↔ `Помидор` through its alias).
3. Names still unmatched go, in one batch, to `POST /synonyms` `{ names, ingredient_tags }`. The service
   asks Gemini whether each name means the same product as an existing tag and returns
   `{ name: label | null }`. A returned label that is not in the list counts as `null`.
4. A name mapped to an existing tag → that tag, and the name is added as a stemmed alias of it, so later
   photos match it in step 2 without a call. The alias is not added if another tag already owns that
   lemma (the matcher takes the first hit, so a shared lemma would make matching arbitrary).
5. A name still `null` → a new tag: `kind='ingredient'`, label as given (first letter upper case), slug
   from the existing `toSlug` (which is always unique), with its primary alias. Step 2's label check
   already ran, so this never duplicates an existing label.

**AI-made aliases are not used by the web dictionary matcher** (`tags/matcher.ts` skips
`source='ai'` aliases and tags). Web tagging stays exactly as today; an AI alias cannot revive the
retired bare `перец`/`масло` forms or add a stem homonym (`печень`/`печенье`) to web matching. Web recipes
move to the Gemini pipeline in their own stage.

**Unqualified pepper and oil**: the prompt requires `перец` and `масло` to be qualified
(`Болгарский перец`, `Оливковое масло`, `Сливочное масло`). A bare `перец` in an ingredient list means
black pepper and is excluded (`перец` is in the excluded list); a bare `масло` with nothing to qualify it
is dropped.

Tags and aliases created here are marked as AI-made (see Schema). Creation happens inside the same
transaction as the recipe insert; `/synonyms` is called before the transaction opens.

### Schema

`tags.source` and `tag_aliases.source` gain the value `'ai'`. This needs a migration (the `CHECK`
constraint changes), so `CURRENT_SCHEMA_VERSION` 7 → 8 and `user_version` 1 → 2; `OLDEST_KEPT` stays 7.
Changing a `CHECK` in SQLite means rebuilding the table, which with `foreign_keys=ON` cascade-deletes
`recipe_tags` and `recipe_tag_suppressions` (root CLAUDE.md pitfall), so the migration must run with
foreign keys off and verify `foreign_key_check` before committing. Tag-library UI shows AI tags like user
tags for now. This is a breaking change (`feat(db)!`).

### Service (`ai-service/`)

- New package `meal_ai/clean/`:
  - `gemini.py` — a thin client over `google-genai`: structured output from a Pydantic schema,
    temperature 0, model from env. Raises a `GeminiError` the API maps to `{"error"}`.
  - `rate_limit.py` — paces requests to a configured requests-per-minute (env `MEAL_AI_GEMINI_RPM`,
    default set to the model's free-tier limit) and retries `429`/`503` using the server's retry delay
    when given, else exponential backoff, up to a total wait of 5 minutes per request. A response that
    says the **daily** quota is exhausted is not retried: the photo fails with
    `Gemini daily limit reached`.
  - `prompt.md` — the cleaning instructions, built from the goals above; loaded at start.
  - `excluded_products.txt` — one name per line (`соль`, `сахар`, `мука`, `черный перец`, `вода`,
    `растительное масло`, `подсолнечное масло`, `перец`); editable without code changes.
  - `pipeline.py` — `clean(text, blocks, ingredient_tags) -> CleanResult` and
    `synonyms(names, ingredient_tags) -> dict`.
- `app.py`: `POST /clean` and `POST /synonyms`, same token, same error shape.
- `__main__.py`: loads the repo-root `.env` with `python-dotenv` if present (an existing env var wins).
  A missing key does not stop the service (OCR still works); `/clean` returns
  `{"error": "GEMINI_API_KEY is not set"}`.
- A review script, `python -m meal_ai.clean.review <folder>`: runs OCR and cleaning on every photo (or
  `.txt` of OCR text) in a folder and writes one JSON per input (`raw_text`, `text`, `title`, `products`,
  `model`) to an output folder, for reading by eye now and as eval data later. Exposed as
  `npm run clean:review`.

### Main (`src/main/`)

- `ai/clean.ts` (or beside `ocr/client.ts`): `cleanRecipe` and `findSynonyms` over `aiService.post`, with a
  timeout that covers the rate-limit waits (≥ 6 minutes).
- `tags/resolve.ts`: product resolution above; writes through prepared statements.
- `ingest/pipeline.ts`: drops `titleFromOcr` and `extractTags` for photos; uses the flow above.
- `tags:retagAll` skips photo recipes (`type='ocr'`): their tags now come from Gemini, and re-running the
  dictionary on them would bring back dish-type and cuisine tags. Removing Retag all is a later stage.

### Testing

- No test calls Gemini. Python tests use a fake Gemini client; the e2e flow uses `MEAL_AI_ENGINE=fake`
  plus a fake cleaner that returns a fixed result.
- Python: schema and prompt assembly, excluded-product filtering, rate limiter (pacing, retry delay
  honoured, backoff, daily-limit fails fast, 5-minute cap) with a fake clock, `/clean` and `/synonyms`
  error mapping, missing key.
- TypeScript: product resolution (label match, stem-set match regardless of order, synonym call only for
  leftovers, alias added, alias refused when another tag owns the lemma, new tag created, unknown label
  from the model treated as null, disabled tag dropped, other-kind tag reused, matcher skips AI aliases),
  empty Gemini text fails the photo, empty OCR text skips Gemini,
  migration 1 → 2 on a fixture vault keeps `recipe_tags`, pipeline fails and removes files when cleaning
  fails, Retag all skips photo recipes.
- Fixtures for review: the six OCR texts we have (three recorded, three pasted by the user on
  2026-12-17). The review script is run by hand on them and on the user's larger set.

## Left to the builder

- Prompt wording, whether to include worked examples in it, and the exact JSON schema field names.
- The block-layout format given to the model (labels plus coordinates normalised to the page).
- Default RPM value and backoff constants.
- File names inside `ai-service/src/meal_ai/clean/` and `src/main/`.
