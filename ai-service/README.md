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
