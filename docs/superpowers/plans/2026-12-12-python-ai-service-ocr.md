# Python AI Service with OCR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move photo OCR out of Electron into a local Python service that Electron starts and stops on its own, keeping today's models and today's OCR quality.

**Architecture:** `ai-service/` is a FastAPI app on `127.0.0.1` with a per-launch token, running the official `paddleocr` 3.8 pipeline with the three current models. Electron main owns the child process (`src/main/ai/service.ts`) and calls it through `runOcr` (`src/main/ocr/client.ts`). Any OCR failure now fails the photo instead of saving it empty.

**Tech Stack:** Python 3.12, uv, paddlepaddle (CPU), paddleocr 3.8, FastAPI, uvicorn, pytest, httpx; Electron 34 (Node 20), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-12-python-ai-service-ocr-design.md`

## Global Constraints

- Python pinned `>=3.12,<3.13`; deps: `paddlepaddle>=3.3,<3.4`, `paddleocr>=3.8,<3.9`, `fastapi`, `uvicorn`; dev: `pytest`, `httpx`. No other new dependency (Python or npm) without asking the user. Python code uses stdlib `re` (no `regex` package).
- Models: `PP-DocLayout_plus-L`, `PP-OCRv5_server_det`, `eslav_PP-OCRv5_mobile_rec`. The service never downloads at run time; it must start with networking off.
- Service binds `127.0.0.1` only; every request needs `Authorization: Bearer <token>`; token comes from env `MEAL_AI_TOKEN`.
- The service reads the image into memory before decoding (Windows file locking).
- The service touches no database and builds no vault paths; the renderer never learns it exists.
- When OCR cannot run, the photo is reported as an error and **not saved**; its picture and thumbnail are removed. A photo read successfully with no text is still saved.
- 3 failed starts in a row: stop trying until app restart; calls fail fast with `AI service unavailable`.
- Installed (packaged) builds: no bundled Python; starting the service fails, so photos report `AI service unavailable`.
- TypeScript coverage stays ≥ 70%; unit, pytest and e2e green before push; never test on a real vault.
- Code comments explain WHY only. Commits: Conventional Commits, `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.

## Review Focus

1. **A photo added while the service is still starting** (models load for several seconds) waits for readiness and succeeds — Task 5 test `request before ready resolves after the ready line`.
2. **No venv or no Python** (`spawn` emits `error` ENOENT, or child exits before the ready line) gives a prompt `AI service unavailable`, never a hang — Task 5 tests `spawn error rejects with unavailable` and `exit before ready rejects with unavailable`.
3. **App quit while a photo is being read** leaves no Python process and rejects the pending call — Task 5 test `stop rejects a pending request and kills after grace`.
4. **Vault under a non-ASCII folder** (`C:\Users\Андрей\...`) — Task 4 test `test_ocr_reads_path_with_cyrillic_folder`.
5. **A file the thumbnailer accepted but the service cannot decode** returns `{"error"}` and the photo fails with its files removed — Task 4 test `test_ocr_undecodable_image_returns_400`, Task 6 test `fails the photo and removes its files when OCR fails`.

---

### Task 1: Record today's OCR baseline and move fixture photos

Baseline must come from the current TypeScript pipeline before anything else changes.

**Files:**

- Move: `src/main/ocr/__tests__/fixtures/images/*.png` → `ai-service/tests/fixtures/images/` (`git mv`)
- Modify: `src/main/ocr/__tests__/record-fixtures.record.ts`, `e2e/helpers.ts:7`
- Create: `ai-service/tests/fixtures/baseline.json` (generated)

**Interfaces:**

- Produces: `ai-service/tests/fixtures/images/{beef-three-column,pork-two-column,mexican-soup-boxed}.png`; `baseline.json` shaped `{ "<page>": { "text": string, "tags": string[] } }` where `tags` are sorted tag **labels**.

- [ ] **Step 1:** `git mv` the three PNGs; point `IMAGES` in `e2e/helpers.ts` and the image path in the record script at `ai-service/tests/fixtures/images`.
- [ ] **Step 2:** Add a second test to `record-fixtures.record.ts`, `records the OCR baseline`: for each page, `processImage(sessions, imagePath).text` (the text `runOcr` returns today); title via `titleFromOcr(text, '<page>.png')`; tags via an in-memory DB (`runMigrations`, `seedFromEntries(db, yaml.load(resources/seed-tags.yaml))`) and `extractTags(db, machineTagText(title, text))` mapped to labels; write `baseline.json` (2-space JSON, trailing newline).
- [ ] **Step 3:** Run `npm run ocr:record`. Expected: three `blocks.json` unchanged (`git diff --stat` shows only `baseline.json` new), baseline has non-empty text and tags (pork includes `Свинина`).
- [ ] **Step 4:** Run `npm test -- --run`. Expected: PASS.
- [ ] **Step 5:** Commit `test(ocr): record today's ocr text and tags as a baseline`.

### Task 2: Python project and ported text assembly

**Files:**

- Create: `ai-service/pyproject.toml`, `ai-service/.python-version` (`3.12`), `ai-service/README.md` (setup: install uv, `uv sync`, `uv run python -m meal_ai.fetch_models`, `uv run pytest`), `ai-service/src/meal_ai/__init__.py`, `ai-service/src/meal_ai/ocr/__init__.py`, `ai-service/src/meal_ai/ocr/assemble.py`, `ai-service/tests/test_assemble.py`
- Modify: `.gitignore` (add `ai-service/.venv/`, `ai-service/models/`, `__pycache__/`, `.pytest_cache/`), `.husky/pre-push` (run `uv run --directory ai-service pytest </dev/null` first), `.prettierignore` if it would touch Python files

**Interfaces:**

- Produces (`meal_ai.ocr.assemble`):
  - `@dataclass(frozen=True) class Line: text: str; score: float`
  - `@dataclass(frozen=True) class Block: label: str; lines: tuple[Line, ...]; bbox: tuple[float, float, float, float]`
  - `MIN_SCORE = 0.5`; `EXCLUDED_LABELS = frozenset({"image", "chart", "seal", "header_image", "footer_image"})`
  - `dehyphenate(text: str) -> str`, `repair_lookalikes(text: str) -> str`, `repair_case(text: str) -> str`, `repair_dashes(text: str) -> str`, `repair_stray_capitals(text: str) -> str`
  - `join_paragraphs(paragraphs: list[list[str]]) -> str` — port of `joinLines` taking paragraphs instead of blank-line separators
  - `assemble_text(blocks: list[Block]) -> str` — drops excluded labels and lines with `score < MIN_SCORE` or blank text, one paragraph per remaining non-empty block, then `join_paragraphs`

- [ ] **Step 1:** Install uv (`python -m pip install --user uv`), create the project (`uv init --package --name meal-ai` layout under `ai-service/`, `src/meal_ai`), add deps from Global Constraints, `uv sync`. Expected: `uv run python -c "import paddleocr, fastapi"` succeeds.
- [ ] **Step 2:** Write `test_assemble.py`: port every case of `src/main/ocr/__tests__/postprocess.test.ts` (33) and `blocks.test.ts` (10) with the same inputs and expected strings. `blocksToLines` cases become `assemble_text` cases: TS confidence 0–100 with threshold 50 maps to `score` 0–1 with `MIN_SCORE` 0.5. Add `test_assemble_drops_excluded_labels` (an `image` block with text contributes nothing).
- [ ] **Step 3:** Run `uv run --directory ai-service pytest tests/test_assemble.py -v`. Expected: FAIL, module not found.
- [ ] **Step 4:** Implement `assemble.py` as a port of `postprocess.ts`/`blocks.ts`, keeping their WHY comments. `\p{L}` / `\p{Ll}` / `\p{Lu}` / `\p{Script=Cyrillic}` become explicit classes over Cyrillic and Latin (`а-яё`, `А-ЯЁ`, `a-z`, `A-Z`); the recognizer emits no other scripts.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit `feat(ocr): add python ai service project with ported text assembly`.

### Task 3: Paddle engine, offline models and fixture-photo checks

**Files:**

- Create: `ai-service/src/meal_ai/ocr/engine.py`, `ai-service/src/meal_ai/fetch_models.py`, `ai-service/tests/test_fixture_photos.py`, `ai-service/tests/fixtures/output/*.txt` (generated)

**Interfaces:**

- Consumes: `Block`, `Line`, `assemble_text` (Task 2).
- Produces:
  - `MODEL_NAMES: dict[str, str] = {"layout": "PP-DocLayout_plus-L", "det": "PP-OCRv5_server_det", "rec": "eslav_PP-OCRv5_mobile_rec"}`
  - `class OcrEngine(Protocol): def read(self, image: bytes) -> list[Block]`
  - `class PaddleEngine: def __init__(self, models_dir: Path) -> None; def read(self, image: bytes) -> list[Block]`
  - `DEFAULT_MODELS_DIR = <ai-service>/models`; `python -m meal_ai.fetch_models` fills `models/<model name>/`
  - `class ModelsMissingError(Exception)` raised by `PaddleEngine.__init__` with the message `models not found in <dir>; run: uv run python -m meal_ai.fetch_models`

- [ ] **Step 1:** Write `test_fixture_photos.py` with a module-scoped `PaddleEngine(DEFAULT_MODELS_DIR)` reading each PNG's bytes, `text = assemble_text(engine.read(png))`. Port every assertion of `src/main/ocr/__tests__/reconstruction.test.ts` with identical strings and order checks (three-column: contiguous left passage, no `После чего влить соку`, middle/right passages, hyphenation words, title regex `^Говядина .*лука-порея\n\n500 г мякоти`, no `\n\s+\n`; two-column: both; boxed: order, sidebar headings, repaired small words). When env `MEAL_AI_RECORD=1`, write `text` to `tests/fixtures/output/<page>.txt` (UTF-8, trailing newline). No skip when models are missing: let `ModelsMissingError` fail the test.
- [ ] **Step 2:** Run `uv run --directory ai-service pytest tests/test_fixture_photos.py`. Expected: FAIL (engine missing).
- [ ] **Step 3:** Implement `fetch_models.py`: build the pipeline once by model names so PaddleX downloads them, then copy each model folder from the PaddleX cache into `models/<name>/`; idempotent.
- [ ] **Step 4:** Implement `PaddleEngine`. Start from `PPStructureV3` with `layout_detection_model_name/dir`, `text_detection_model_name/dir`, `text_recognition_model_name/dir` set from `MODEL_NAMES` and `models_dir`, and table, formula, seal, chart recognition, doc orientation, unwarping and textline orientation off; set `PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True` before importing paddle so start-up makes no network call. Decode with `cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_COLOR)`; raise `ValueError("cannot decode image")` when it returns `None`. Map each `parsing_res_list` block to `Block` (label, bbox), with its lines and scores taken from the overall OCR result lines whose box centre lies inside the block's bbox, in their order. Hold a `threading.Lock` around `predict` (one pipeline, not thread-safe). If columns glue together, raise the detector input size: the TS pipeline needed ≥ 1600 px long side (see `src/main/ocr/CLAUDE.md`).
- [ ] **Step 5:** Run `uv run --directory ai-service python -m meal_ai.fetch_models`, then the fixture tests. Expected: PASS. If any assertion cannot be made to pass, stop and show the user the failing assertion with the old (`baseline.json`) and new text (spec, Parity check).
- [ ] **Step 6:** Run with `MEAL_AI_RECORD=1` to write the three outputs; run the full pytest suite with networking off (disable the adapter or set `HTTPS_PROXY=http://127.0.0.1:9`). Expected: PASS.
- [ ] **Step 7:** Commit `feat(ocr): read photos with the official paddleocr pipeline`.

### Task 4: HTTP API and process entry point

**Files:**

- Create: `ai-service/src/meal_ai/app.py`, `ai-service/src/meal_ai/__main__.py`, `ai-service/src/meal_ai/fake_engine.py`, `ai-service/tests/test_app.py`, `ai-service/tests/test_main.py`

**Interfaces:**

- Consumes: `OcrEngine`, `PaddleEngine`, `assemble_text` (Tasks 2–3).
- Produces (HTTP, consumed by Task 5–6):
  - `GET /health` → `200 {"status": "ok"}`
  - `POST /ocr` body `{"path": str}` → `200 {"text": str, "blocks": [{"label": str, "text": str, "bbox": [x0, y0, x1, y1]}]}`; block `text` is its kept lines joined by `\n`, excluded and empty blocks omitted.
  - Errors, all `{"error": str}`: missing/wrong token `401 {"error": "unauthorized"}`; bad body `400`; unreadable file or undecodable image `400 {"error": "cannot read image: <reason>"}`; engine exception `500 {"error": "<reason>"}`.
  - `create_app(engine: OcrEngine, token: str) -> FastAPI` (token compared with `secrets.compare_digest`)
  - `main(argv: list[str] | None = None) -> int`; run as `python -m meal_ai`. Env: `MEAL_AI_TOKEN` (required, else exit code 2), `MEAL_AI_MODELS` (default `DEFAULT_MODELS_DIR`), `MEAL_AI_ENGINE=fake` selects `FakeEngine` (tests only; returns one `text` block `["Тестовый рецепт"]`, score 0.99). Binds a socket to `127.0.0.1:0`, loads the engine, starts uvicorn on that socket, then prints exactly `MEAL_AI_READY <port>` to stdout (flushed). A daemon thread reads stdin to EOF, then sets `server.should_exit = True`.

- [ ] **Step 1:** Write `test_app.py` with `fastapi.testclient.TestClient(create_app(FakeEngine(), "t"))`: `test_health_requires_token` (401 without, 200 with), `test_ocr_wrong_token_401`, `test_ocr_returns_text_and_blocks`, `test_ocr_missing_file_returns_400`, `test_ocr_undecodable_image_returns_400` (use a stub engine raising `ValueError`), `test_ocr_engine_failure_returns_500`, `test_ocr_bad_body_returns_400`, `test_ocr_reads_path_with_cyrillic_folder` (image in `tmp_path / "Андрей"`; stub engine asserts it received the file's bytes).
- [ ] **Step 2:** Write `test_main.py` using `subprocess.Popen([sys.executable, "-m", "meal_ai"], env={..., "MEAL_AI_ENGINE": "fake", "MEAL_AI_TOKEN": "t"}, stdin=PIPE, stdout=PIPE)`: `test_prints_ready_line_and_serves` (reads `MEAL_AI_READY <port>`, then `GET /health` with token via httpx → 200); `test_exits_when_stdin_closes` (close stdin, `wait(timeout=10) == 0`); `test_missing_token_exits_2`.
- [ ] **Step 3:** Run `uv run --directory ai-service pytest tests/test_app.py tests/test_main.py -v`. Expected: FAIL.
- [ ] **Step 4:** Implement `app.py` (sync `def` route so FastAPI runs OCR in its thread pool; file read as bytes before `engine.read`; `RequestValidationError` handler → 400), `fake_engine.py`, `__main__.py`.
- [ ] **Step 5:** Run the full suite. Expected: PASS.
- [ ] **Step 6:** Commit `feat(ocr): serve ocr over a token-protected local http api`.

### Task 5: Electron service lifecycle

**Files:**

- Create: `src/main/ai/service.ts`, `src/main/ai/__tests__/service.test.ts`

**Interfaces:**

- Consumes: the CLI and HTTP contract of Task 4.
- Produces:
  ```ts
  export interface SpawnSpec {
    command: string
    args: string[]
    cwd: string
  }
  export interface AiServiceDeps {
    resolveSpawn: () => SpawnSpec // may throw: counts as a failed start
    spawn: (spec: SpawnSpec, env: NodeJS.ProcessEnv) => ChildProcess
    fetch: typeof fetch
    log: (line: string) => void
    startupTimeoutMs?: number // default 60_000
    stopGraceMs?: number // default 3_000
    maxFailedStarts?: number // default 3
  }
  export class AiServiceUnavailableError extends Error {} // message 'AI service unavailable'
  export class AiServiceError extends Error {} // service answered non-2xx; message = body.error
  export interface AiService {
    start(): Promise<void> // idempotent; resolves when ready
    post<T>(route: string, body: unknown, timeoutMs: number): Promise<T> // starts if needed
    stop(): Promise<void>
  }
  export const createAiService: (deps: AiServiceDeps) => AiService
  export const devSpawnSpec: (appPath: string, platform: NodeJS.Platform) => SpawnSpec
  export const aiService: AiService
  ```
  `devSpawnSpec`: command `<appPath>/ai-service/.venv/Scripts/python.exe` on win32, `<appPath>/ai-service/.venv/bin/python` elsewhere; args `['-m', 'meal_ai']`; cwd `<appPath>/ai-service`. `aiService` uses `child_process.spawn(command, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })`, global `fetch`, `console.info` with prefix `[ai-service]` (the codebase logs with `console`; `electron-log` is unused), and `resolveSpawn` that throws `'AI service is not bundled in this build'` when `app.isPackaged`, or a message naming `uv sync` when the python file is missing.

Behaviour: new random token (`crypto.randomBytes(32).toString('hex')`) per start, passed as `MEAL_AI_TOKEN` on top of `process.env`. Ready when a stdout **line** matches `/^MEAL_AI_READY (\d+)$/` (buffer partial chunks). stdout/stderr lines go to `log`. Failed start = resolveSpawn throws, `error` event, exit before ready, or timeout (then kill). Failed starts count consecutively and reset on ready; at `maxFailedStarts` every call rejects with `AiServiceUnavailableError` without spawning. An exit after ready marks the service stopped, and the next call starts a new one. `post` sends JSON to `http://127.0.0.1:<port><route>` with `Authorization: Bearer <token>` and `AbortSignal.timeout(timeoutMs)`; network failure or abort → `AiServiceUnavailableError`; non-2xx → `AiServiceError(body.error)`. `stop` ends the child's stdin, rejects pending calls with `AiServiceUnavailableError`, and kills the child if it has not exited after `stopGraceMs`.

- [ ] **Step 1:** Write `service.test.ts` with a fake `ChildProcess` (EventEmitter with `stdin`/`stdout`/`stderr` PassThroughs, `kill` spy, `exitCode`) and a fake `fetch`; fake timers for timeouts. Tests: `request before ready resolves after the ready line`; `ready line split across chunks is recognised`; `sends bearer token and json body to the ready port`; `token differs between starts`; `spawn error rejects with unavailable`; `exit before ready rejects with unavailable`; `startup timeout kills the child and rejects`; `gives up after 3 failed starts and stops spawning`; `successful start resets the failure count`; `exit after ready restarts on the next call`; `non-2xx rejects with AiServiceError carrying body.error`; `fetch failure rejects with unavailable`; `stop rejects a pending request and kills after grace`; `stop does not kill a child that exits within grace`; `resolveSpawn throwing counts as a failed start`; `devSpawnSpec picks Scripts/python.exe on win32 and bin/python elsewhere`.
- [ ] **Step 2:** Run `npx vitest run src/main/ai`. Expected: FAIL.
- [ ] **Step 3:** Implement `service.ts`.
- [ ] **Step 4:** Run the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(ipc): start and stop the ai service with the app`.

### Task 6: Switch photo ingest to the service

ONNX code stays in place but unused in this commit (spec: switch first, delete after parity).

**Files:**

- Create: `src/main/ocr/client.ts`, `src/main/ocr/__tests__/client.test.ts`, `src/main/ocr/__tests__/parity.test.ts`
- Modify: `src/main/ingest/pipeline.ts:77-84`, `src/main/index.ts` (start/stop), `src/main/ingest/__tests__/pipeline.test.ts`, `src/main/ipc/__tests__/recipes.handlers.test.ts:19,24`, `src/main/__tests__/index.test.ts:46`

**Interfaces:**

- Consumes: `aiService`, `AiServiceUnavailableError`, `AiServiceError` (Task 5); `baseline.json` (Task 1); `tests/fixtures/output/*.txt` (Task 3).
- Produces:

  ```ts
  export interface OcrBlock {
    label: string
    text: string
    bbox: [number, number, number, number]
  }
  export interface OcrResult {
    text: string
    blocks: OcrBlock[]
  }
  export const OCR_TIMEOUT_MS = 120_000
  export const runOcr: (imagePath: string) => Promise<OcrResult> // aiService.post('/ocr', { path }, OCR_TIMEOUT_MS)
  ```

  `AiServiceError` from `/ocr` is rethrown as `Error('OCR failed: <message>')`; `AiServiceUnavailableError` passes through unchanged (`AI service unavailable`).

- [ ] **Step 1:** Write `client.test.ts` (mock `../../ai/service`): posts `{ path }` to `/ocr` with `OCR_TIMEOUT_MS`; maps `AiServiceError('x')` to `'OCR failed: x'`; passes unavailable through.
- [ ] **Step 2:** In `pipeline.test.ts` switch the mock to `../../ocr/client` and replace `still saves the recipe when OCR fails` with `fails the photo and removes its files when OCR fails`: `runOcr` rejects `new Error('AI service unavailable')` → last event `{ status: 'error', error: 'AI service unavailable' }`, no `recipes` row, `pictures/` and `thumbs/` empty. Keep `saves a photo whose OCR finds no text` (text `''` → saved, title is the file name). Replace the `prepareImage` import in the Windows-lock test with reading the file through `sharp` from a Buffer the same way, or drop that test if it only guarded the ONNX worker (it guarded `paddle/image.ts`; the service now reads bytes itself, covered by Task 4).
- [ ] **Step 3:** Write `parity.test.ts`: for each page in `baseline.json`, read `ai-service/tests/fixtures/output/<page>.txt`, compute tag labels exactly as Task 1 Step 2 does, and `expect(labels).toEqual(expect.arrayContaining(baseline[page].tags))`.
- [ ] **Step 4:** Run `npx vitest run src/main/ocr src/main/ingest`. Expected: FAIL.
- [ ] **Step 5:** Implement `client.ts`; in `pipeline.ts` replace the OCR try/catch: on rejection `await removeFiles([destPath, path.join(thumbsDir, `${id}.webp`)])`, report `error` with the error's message, return. Update the other mocks to `../ocr/client`. In `index.ts`: after `registerThumbProtocol()` call `aiService.start().catch((e) => console.warn('[ai-service]', e))` without awaiting; in `before-quit` replace `terminateOcrPool()` with `aiService.stop()`.
- [ ] **Step 6:** Run `npm test -- --run`, then `npm run test:e2e` (the happy path now OCRs through the real service; the venv and models from Tasks 2–3 must exist). Expected: PASS, including `Свинина` on the pork recipe.
- [ ] **Step 7:** Commit `feat(ocr)!: read photos through the python ai service` with footer `BREAKING CHANGE: photo OCR needs the ai-service venv and models; installed builds report "AI service unavailable" and do not save photos.`

### Task 7: Delete the TypeScript OCR and update docs

**Files:**

- Delete: `src/main/ocr/paddle/`, `src/main/ocr/blocks.ts`, `src/main/ocr/postprocess.ts`, `src/main/ocr/preprocess.ts`, `src/main/ocr/workerPool.ts`, `src/main/ocr/worker.ts`, their tests (`blocks`, `postprocess`, `preprocess`, `reconstruction`, `worker`, `workerPool`, `record-fixtures.record.ts`), `src/main/ocr/__tests__/fixtures/*.blocks.json`, `vitest.record.config.ts`, `resources/models/`, `resources/eslav-dict.txt`
- Modify: `package.json` (remove `onnxruntime-node`, its `asarUnpack` line, the `models` and `eslav-dict.txt` `extraResources`; `ocr:record` → `uv run --directory ai-service env MEAL_AI_RECORD=1 pytest tests/test_fixture_photos.py` or a portable equivalent), `electron.vite.config.ts` (drop `ocrWorkerThread` input), `.gitattributes` (drop the `.onnx` and `eslav-dict.txt` lines), `src/main/ocr/CLAUDE.md` (rewrite: engine in `ai-service/`, models, assembly, pitfalls that still apply: detector size, layout-based reading order, the repairs and why), root `CLAUDE.md` (data-flow step 2, OCR pointer, Testing: pytest in pre-push, Python setup), `docs/SPECS.md` (FR-I3 step 5, FR-I4, FR-I5, §4 Offline/Security, §9 OCR crash line)

- [ ] **Step 1:** Delete and edit as listed; `npm install` to update the lockfile.
- [ ] **Step 2:** Run `npm run typecheck && npm run lint && npm run coverage`. Expected: PASS, all four coverage figures ≥ 70%.
- [ ] **Step 3:** Run `uv run --directory ai-service pytest` and `npm run test:e2e`. Expected: PASS.
- [ ] **Step 4:** Grep for leftovers: `rg -n "onnxruntime|ocrWorkerThread|terminateOcrPool|eslav-dict|blocksToLines" --glob '!docs/superpowers/**'`. Expected: no matches.
- [ ] **Step 5:** Commit `refactor(ocr): remove the typescript onnx pipeline` (code) and `docs(ocr): document the python ai service` (docs) as two commits.
