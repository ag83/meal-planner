# Meal Planner AI service

A local Python service that Electron's main process starts and stops with the app. It reads
recipe photos (PaddleOCR) and later runs the AI recipe pipeline. It owns no data: Electron
keeps the database and the vault.

## Setup

```sh
python -m pip install --user uv     # once
cd ai-service
python -m uv sync                           # creates .venv with Python 3.12
python -m uv run python -m meal_ai.fetch_models   # downloads the OCR models into models/ (once, needs network)
python -m uv run pytest
```

After setup the service runs offline. The app finds it at `ai-service/.venv`; installed
builds do not bundle it yet.

## Gemini cleaning

After OCR, a photo recipe's text is cleaned by Gemini (`POST /clean`, `POST /synonyms`). Unlike OCR, this
needs the network. Settings come only from the environment, with no defaults in the code. In dev, copy
`.env.example` from the repo root to `.env` there and fill it in:

| Variable               | Meaning                                                        |
| ---------------------- | -------------------------------------------------------------- |
| `GEMINI_API_KEY`       | your Gemini API key                                            |
| `MEAL_AI_GEMINI_MODEL` | the model, e.g. `gemini-3.5-flash-lite`                        |
| `MEAL_AI_GEMINI_RPM`   | requests per minute your plan allows; requests are paced to it |

An existing environment variable wins over `.env`; an empty one counts as missing. If any is missing, OCR
still works and `/clean` answers `503` naming the variables to set. Rate limits are waited out (the
server's retry delay, else 2 s doubling) for at most 5 minutes per request; a daily-quota error fails at
once. The calls go through LangChain (`langchain-google-genai`), which also paces them to
`MEAL_AI_GEMINI_RPM`; its own retries are off, because it ignores the server's retry delay and cannot tell
a daily quota from a per-minute one, so `clean/retry.py` handles those. LangChain's tracing stays off unless
you set a `LANGSMITH_*` variable, so nothing is sent anywhere but Gemini. No test calls Gemini: `MEAL_AI_CLEANER=fake` selects a stand-in.

### Eval set

Hand-cleaned cases to compare prompts and models by number. They are whole cookbook pages, so
`ai-service/evals/` is git-ignored. Run these by hand: they call Gemini.

1. Copy photos into a folder outside any vault (never `data/pictures`).
2. `npm run eval:dump -- <photos> ai-service/evals/clean` writes one folder per photo: `raw.txt` and
   `blocks.json` (our real OCR output), `expected.md` (a copy to clean by hand) and `meta.json`.
   Existing cases are never overwritten.
3. Clean each `expected.md` by hand in the Markdown format of the design doc. In `meta.json` fill `title`,
   `products` (normalised, excluded products left out) and `names` (person and place names that must be
   removed), then set `"status": "done"`. Mark about a third `"split": "holdout"` and do not look at their
   results while tuning the prompt.
4. `npm run eval:clean -- ai-service/evals/clean [--split dev|holdout|all] [--tags FILE]` cleans every case
   marked done and writes one JSON per case plus `summary.json` under `ai-service/evals/clean/runs/`:
   title accuracy, product precision and recall, numbers lost or added, words mixing Latin and Cyrillic,
   names left, and text similarity. `--tags` is one existing ingredient tag label per line.
