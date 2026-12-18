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
once. No test calls Gemini: `MEAL_AI_CLEANER=fake` selects a stand-in.
