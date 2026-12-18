"""Entry point: python -m meal_ai

Electron starts this process, reads `MEAL_AI_READY <port>` from its stdout, and holds its
stdin open; the service exits when stdin closes, so it never outlives the app, even when
Electron crashes.
"""

import os
import socket
import sys
import threading
from pathlib import Path

import uvicorn
from dotenv import load_dotenv

from meal_ai.app import create_app
from meal_ai.clean.gemini import GeminiGenerator
from meal_ai.clean.pipeline import Cleaner, GeminiCleaner, load_excluded
from meal_ai.clean.retry import RetryPolicy
from meal_ai.ocr.engine import DEFAULT_MODELS_DIR, OcrEngine

READY = "MEAL_AI_READY"
REPO_ROOT = Path(__file__).resolve().parents[3]
KEY, MODEL, RPM = "GEMINI_API_KEY", "MEAL_AI_GEMINI_MODEL", "MEAL_AI_GEMINI_RPM"


def load_engine() -> OcrEngine:
    if os.environ.get("MEAL_AI_ENGINE") == "fake":
        from meal_ai.fake_engine import FakeEngine

        return FakeEngine()
    from meal_ai.ocr.engine import PaddleEngine

    return PaddleEngine(Path(os.environ.get("MEAL_AI_MODELS", DEFAULT_MODELS_DIR)))


def load_cleaner() -> tuple[Cleaner | None, str]:
    """The Gemini cleaner, or why there is none. Settings come only from the environment."""
    if os.environ.get("MEAL_AI_CLEANER") == "fake":
        from meal_ai.fake_cleaner import FakeCleaner

        return FakeCleaner(), ""
    values = {name: os.environ.get(name, "").strip() for name in (KEY, MODEL, RPM)}
    rpm_valid = values[RPM].isdecimal() and int(values[RPM]) > 0
    missing = [name for name, value in values.items() if not value or (name == RPM and not rpm_valid)]
    if missing:
        return None, f"Gemini is not configured: set {', '.join(missing)} in .env"
    generator = GeminiGenerator(values[KEY], values[MODEL], int(values[RPM]))
    return GeminiCleaner(generator, RetryPolicy(), load_excluded()), ""


class ReadyServer(uvicorn.Server):
    def __init__(self, config: uvicorn.Config, port: int) -> None:
        super().__init__(config)
        self.port = port

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets)
        print(f"{READY} {self.port}", flush=True)


def watch_stdin() -> None:
    sys.stdin.buffer.read()
    # A graceful uvicorn shutdown waits for the photo being read, with no time limit, and
    # Electron has already gone. The service owns no data, so a hard exit loses nothing.
    os._exit(0)


def main() -> int:
    token = os.environ.get("MEAL_AI_TOKEN")
    if not token:
        print("MEAL_AI_TOKEN is not set", file=sys.stderr)
        return 2
    # Logs may carry Cyrillic; the Windows console code page cannot encode it.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]

    # An existing variable wins over the file, so a launcher or a test can override it.
    load_dotenv(REPO_ROOT / ".env", override=False)
    cleaner, cleaner_error = load_cleaner()
    app = create_app(load_engine(), token, cleaner, cleaner_error)
    server = ReadyServer(uvicorn.Config(app, log_level="warning"), port)
    threading.Thread(target=watch_stdin, daemon=True).start()
    server.run(sockets=[sock])
    return 0


if __name__ == "__main__":
    sys.exit(main())
