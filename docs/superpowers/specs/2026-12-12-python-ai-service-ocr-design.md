# Python AI service, stage 1: move OCR into it

Date: 2026-12-12. Status: awaiting user approval.

## Intent

Meal Planner is getting an AI layer, built in stages:

1. **This stage:** a local Python service that Electron starts and stops on its own, with photo
   OCR moved into it.
2. Later: a recipe pipeline on Gemini (Clean, then Classify and Resolve for tags and tag
   suggestions), with evals. Dictionary tagging and "Retag all" are removed then, not now.
3. Later: local models compared against Gemini once the evals exist, embeddings, semantic and
   similar-recipe search (RAG), and a recipe-generation agent.

**Why Python.** TypeScript could build every planned feature. Python is chosen because the
project is a CV showcase for AI engineering and the user is refreshing Python, and because the
tools planned for later stages are strongest there: evaluation (Ragas, DeepEval), prompt
optimisation (DSPy), data analysis, and running local models. The service sits behind a typed
HTTP API and owns no data, so it could later run elsewhere: an advanced OCR model on a separate
MacBook is a stated future experiment.

**Why OCR first.** The user's call. It gives the service a real job from day one and puts all
model work in one place. OCR quality is expected to stay the same in this stage: it is a move,
not an upgrade.

## Goals

- A Python service under `ai-service/` in this repo, started by Electron's main process when the
  app starts and stopped when it quits, with no user action and no console window.
- Photo OCR runs in the service through the official `paddleocr` 3.8 package on PaddlePaddle
  (CPU), with the same three models the app uses today:
  `PP-OCRv5_server_det`, `eslav_PP-OCRv5_mobile_rec`, `PP-DocLayout_plus-L`.
- Reading order comes from Paddle's own layout and ordering, replacing the hand-ported
  TypeScript (`src/main/ocr/paddle/`, `blocks.ts`, `postprocess.ts`, worker pool).
- OCR text quality on the recorded fixture photos is at least as good as today.
- Python code has its own tests (pytest), run by the pre-push hook next to the existing suites.

## Non-goals

- No Gemini, no cleaning, classification or tag changes. `tags/matcher.ts`, `titleFromOcr` and
  Retag all keep working exactly as now.
- No PaddleOCR-VL or other new OCR models. The user will try advanced models on a separate
  machine later.
- No bundling of Python into the installer. In this stage the service runs only from a
  development checkout (see Constraints).
- No remote service, no settings UI for the service address.

## Anti-goals

- The renderer gaining any knowledge of the service. It stays behind `recipes.ingest` as today.
- The service touching the database or deciding vault paths. Electron main keeps both.
- Orphaned Python processes after the app quits or crashes.
- Photo adding hanging forever when the service is broken: it must fail per photo, with a
  readable reason, like an OCR failure today.

## Constraints

- Electron 34 ships Node 20; Python 3.12 is installed on the dev machine. PaddlePaddle 3.3.x
  ships Windows wheels for Python 3.11–3.13, and `paddleocr` 3.8 needs Python ≥ 3.9.
- Offline: OCR must work with no network. Models are stored in the repo (Git LFS, like today's
  `.onnx` files) or fetched once by a setup script into a git-ignored folder; never downloaded by
  the service at run time. Builder's call which, but the service must start with networking off.
- Windows file locking: the service must read the image into memory before decoding it, so a
  vault file can be deleted afterwards (same rule as `services/thumbnailer.ts`).
- The project rules in `CLAUDE.md` still hold: typed boundaries, 70% coverage for the TypeScript
  suite, unit and e2e green before push, no testing on a real vault.
- **Installed builds cannot read photos after this stage** until a later packaging stage bundles
  Python. Adding photos in an installed build reports an error per photo; web recipes are
  unaffected. The user accepted deferring packaging.

## Approaches considered

|                | Approach                                                             | Trade-off                                                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (picked)** | Official `paddleocr` 3.8 pipeline on PaddlePaddle, same three models | Deletes the hand-ported TypeScript, upgrade to newer models becomes configuration, avoids the ONNX slowdown one benchmark reports for the server detector. Costs a ~200 MB runtime and a few seconds of start-up. |
| B              | Port the existing ONNX pipeline line by line to Python `onnxruntime` | Small and keeps today's exact behaviour, but is a pure rewrite with no gain.                                                                                                                                      |
| C              | Official pipeline on its ONNX backend                                | Smaller than A, but has the reported slowdown and fewer supported models.                                                                                                                                         |

The user picked A. PaddleOCR-VL was considered and dropped for this stage: Windows CPU support,
speed and Russian accuracy are unpublished.

Framework choices for later stages, recorded so this stage does not block them: LangGraph and
LangChain (Python) for the pipeline and agent, Gemini (`gemini-3.5-flash-lite`,
`gemini-decision-1`, `gemini-embedding-2`) as the cloud provider, LangSmith with pytest for evals.
None of these are installed in this stage.

## Decided design

### Repository layout

```
ai-service/
  pyproject.toml        # managed with uv; Python 3.12 pinned
  src/meal_ai/
    __main__.py         # entry: parse args, start server
    app.py              # FastAPI app, auth, routes
    ocr/                # Paddle pipeline wrapper, text assembly, de-hyphenation
  tests/                # pytest, including the fixture-photo checks
```

### Process lifecycle (Electron main)

A new main-side module (e.g. `src/main/ai/service.ts`) owns the child process.

- **Start:** at app start, non-blocking. Electron spawns the service's Python with `windowsHide`,
  passing a one-time random token through an environment variable and asking for port 0. The
  service binds to `127.0.0.1` only, picks a free port, and prints one line with the port on
  stdout once it is ready to serve.
- **Auth:** every request carries the token in a header; requests without it are refused. Other
  local programs cannot use the service.
- **Ready:** the app does not wait for the service at start. An OCR call made before it is ready
  waits for readiness, up to a start-up timeout.
- **Stop:** on `before-quit` (where `terminateOcrPool` is called today) Electron asks the service
  to exit, then kills it after a short grace period.
- **Parent death:** the service watches its stdin, which Electron holds open; when it closes,
  because Electron exited or crashed, the service exits. This works on Windows without job
  objects.
- **Crash:** if the service dies, the photo being read fails (see "OCR failure" below), and the
  next call starts a fresh service. After 3 failed starts in a row the module stops trying until
  the app restarts, and OCR calls fail fast with "AI service unavailable".

### OCR failure (changes FR-I5)

The user's decision: when OCR cannot run, the photo is **reported as an error and not saved**.
`ingest/pipeline.ts` removes the copied picture and thumbnail (as it does after a thumbnail
failure today) and emits an `error` progress with a readable reason, e.g. "AI service
unavailable". The user adds the photo again once the service works. A photo that OCR reads
successfully but finds no text on is still saved, with the file name as title.

_Assistant's call:_ this applies to every OCR failure, not only an unreachable service. A service
that answers with an error for one photo also fails that photo, so no recipe is ever saved
without the text it should have had. FR-I5 and the §9 "OCR worker crash" line in `SPECS.md` are
rewritten to match.

- **Logs:** service stdout/stderr go to `electron-log`.

Development: Electron runs `ai-service/.venv`'s Python. A missing venv is a start failure with
a clear log message, e.g. "run `uv sync` in ai-service/".

### OCR contract

`POST /ocr` with JSON `{ "path": "<absolute path of the vault copy>" }`.

- Electron main sends the path of the copy it has just written to `<vault>/pictures/`, and has
  already checked that it lies inside the current vault root. The service only reads the file.
- Response: `{ "text": str, "blocks": [{ "label": str, "text": str, "bbox": [x0,y0,x1,y1] }] }`,
  blocks in reading order. `text` is final machine text, already de-hyphenated and line-joined,
  ready for `recipes.text`. `blocks` is returned for later stages (titles, the photo-aware
  cleaning eval) and not stored now.
- Errors: non-2xx with `{ "error": str }`; Electron treats it as an OCR failure (above).
- One photo at a time, as now (photo batches already run sequentially).
- `GET /health` for readiness checks and tests.

`ingest/pipeline.ts` keeps its shape: `runOcr(destPath)` now calls the service and returns
`{ text }`. Title, tags and the insert stay as they are.

### What moves and what goes

- **Moves to Python:** reading order (from Paddle's layout output), dropping low-confidence and
  single-character noise, line joining and de-hyphenation (today `blocks.ts` and
  `postprocess.ts`). The recognizer-error repairs in `postprocess.ts` (`repairLookalikes`,
  `repairCase`, `repairStrayCapitals`, `repairDashes`) are ported as they are, with their unit
  tests. _Builder's call (assistant):_ a repair may be dropped only if the fixture checks pass
  without it and no unit case shows the new output still needs it.
- **Deleted from TypeScript once parity holds:** `src/main/ocr/paddle/`, `blocks.ts`,
  `postprocess.ts`, `preprocess.ts`, `workerPool.ts`, the worker thread entry in
  `electron.vite.config.ts`, the ONNX models and `eslav-dict.txt` in `resources/`, their
  `extraResources` and `asarUnpack` entries, and the `onnxruntime-node` dependency.
- **Stays in TypeScript:** `ocr/title.ts` and everything after OCR.
- `src/main/ocr/CLAUDE.md` is rewritten for the new home; root `CLAUDE.md` and `SPECS.md` (FR-I3,
  FR-I4, §4 offline and security) are updated.

### Parity check

Before the TypeScript OCR is deleted, the three fixture photos in
`src/main/ocr/__tests__/fixtures/images/` (pork two-column, beef three-column, Mexican soup
boxed) are read by the Python service. The assertions in `reconstruction.test.ts` (columns read
as contiguous passages, no gluing across columns, hyphenated words rejoined) become pytest
checks against the service output and must pass. Any assertion that fails is shown to the user
with both outputs before deciding.

_Assistant's call:_ the bar is (1) every existing `reconstruction.test.ts` assertion passes on the
real photos, and (2) each fixture gets at least the tags it gets today from `extractTags`. Before
switching, record today's full text and tags of the three fixtures as a baseline file so the
comparison is concrete. The old `*.blocks.json` recordings and `ocr:record` are deleted with the
TypeScript pipeline; the photos stay as the fixtures.

_Assistant's call:_ one branch and one PR, in separate commits: first `runOcr` switches to the
service with the ONNX path still present, then parity is checked, then the ONNX path is deleted.

### Testing

- **Python:** pytest for the API (auth, errors, health), text assembly and de-hyphenation units,
  and the fixture-photo checks (slow, real models). The pre-push hook runs pytest next to
  `npm test` and `npm run test:e2e`.
- **TypeScript:** unit tests for the service module with a fake child process: start, ready line,
  token header, start-up timeout, crash and restart, give-up after 3 starts, kill on quit.
  `pipeline.test.ts` mocks the client as it mocks `runOcr` today.
- **E2E:** `happy-path.spec.ts` adds photos, so it now exercises the real service end to end.

### New dependencies (user approval required before install)

- Tool: `uv` (Python environment and lockfile manager).
- Python: `paddlepaddle` (CPU), `paddleocr` 3.8, `fastapi`, `uvicorn`; dev: `pytest`,
  `httpx` (FastAPI test client).
- npm: none added; `onnxruntime-node` removed.

## Left to the builder

- Exact Paddle pipeline and options that reproduce today's behaviour with these three models
  (e.g. PP-StructureV3 with table, formula, seal and chart recognition off, or the layout model
  plus the OCR pipeline), and how text, title and image regions map to blocks.
- Whether models live in Git LFS or are fetched by a setup script.
- Grace period, start-up timeout and HTTP client details, within the behaviour above.
- Whether to keep a Python coverage threshold; if so, match the 70% rule.
