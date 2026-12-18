# CLAUDE.md — OCR

OCR-specific guidance, split out of the root `CLAUDE.md`. Read that first for the overall picture.

## Engine

The official `paddleocr` 3.8 layout pipeline (`PPStructureV3`) on PaddlePaddle CPU, inside the Python AI service: `ai-service/src/meal_ai/ocr/`. Models: `PP-DocLayout_plus-L` (layout and reading order), `PP-OCRv5_server_det` (lines), `eslav_PP-OCRv5_mobile_rec` (Cyrillic and Latin). `python -m meal_ai.fetch_models` copies them into `ai-service/models/` once; the service never downloads. Design: `docs/superpowers/specs/2026-12-12-python-ai-service-ocr-design.md`.

What stays in TypeScript: `ocr/client.ts` (`runOcr`, a `POST /ocr` through `ai/service.ts`) and `ocr/title.ts`. After OCR, `ai/clean.ts` (`POST /clean`) sends the text and blocks to Gemini: the saved title and text are Gemini's, and the file name is the fallback when the cleaned title is empty (`titleFromOcr` is no longer used by ingest). Cleaning, its prompts and the eval set are in `ai-service/src/meal_ai/clean/` and `evals/`; its design is `docs/superpowers/specs/2026-12-17-gemini-photo-cleaning-design.md`.

## Pipeline

`engine.py`: decode bytes → upscale to a 1600 px long side if smaller → `predict` → `blocks_from_result` (each parsed layout block takes the line-level OCR pieces whose centre lies inside it, low-score pieces dropped, grouped into rows by vertical overlap, left to right) → `assemble.py` (excluded labels dropped, one paragraph per block, split words merged across blocks, de-hyphenation, look-alike, case, dash and stray-capital repairs).

## Pitfalls

- **PaddlePaddle is pinned to 3.2.** 3.3.1 fails on CPU in its oneDNN path (`ConvertPirAttribute2RuntimeAttribute not support`) and takes ~8× longer with oneDNN off.
- **Don't build text from `block_content`.** It glues a block's lines without a space and loses the line breaks de-hyphenation needs. Lines come from `overall_ocr_res`.
- **Detection order is not reading order,** and the detector can split one printed row into pieces whose tops differ by a few pixels. Group into rows before joining (`rows_of`); a plain top-to-bottom sort scrambles side-by-side pieces.
- **Drop low-score pieces before grouping.** Taking a row's minimum score after grouping let one stray mark discard a whole confident row.
- **Pages smaller than 1600 px on the long side are upscaled.** Below that, column gutters bridge and bold small words misread (the ONNX pipeline needed the same floor). Raising the detector's short-side limit instead upscaled the other pages too far and broke them; 2000–2800 px targets were no better.
- **Every pipeline stage the app does not use stays off** (`PIPELINE_OPTIONS`): their models are not fetched, so turning one on makes the service try to download it.
- **Read the image as bytes** (`cv2.imdecode`), never by path, so Windows can delete the vault copy afterwards.
- **The recognizer is Cyrillic-only by construction** (`eslav`); there is no language parameter, and no language or confidence is stored with a recipe.
- **Known OCR residue, deliberately not fixed** (accepted 2026-12-12): a dropped space after a full stop (`помешивая.После`); `melko` for `мелко` (a wholly Latin token with `l` is left alone, as it may be real Latin); `И3` for `ИЗ`; `4оо` for `400`; bullets `•` are kept in the text but dropped by `tokenize`.
- **Text repairs are tuned to this recognizer's mistakes.** `CAPS_SYLLABLE_BREAK` rejoins a carried syllable read as capitals (`мел-` / `КО нарезанные`). Add a repair only with a unit test and a fixture-photo reason; rules fitted to three photos misfire elsewhere.
- **Don't put OCR text repair in `tags/normalize.ts`.** Repairs live in `assemble.py`, upstream of display and matching, so the single-normalizer rule survives.
- **Don't verify OCR changes with unit tests alone.** `ai-service/tests/test_fixture_photos.py` runs the real models on the recorded photos. After any engine change run `npm run ocr:record` and commit the new `tests/fixtures/output/*.txt`: the TypeScript title and tag-parity tests read them, and parity requires every tag in `baseline.json` (recorded from the ONNX pipeline before the move).
