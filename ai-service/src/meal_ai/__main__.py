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

from meal_ai.app import create_app
from meal_ai.ocr.engine import DEFAULT_MODELS_DIR, OcrEngine

READY = "MEAL_AI_READY"


def load_engine() -> OcrEngine:
    if os.environ.get("MEAL_AI_ENGINE") == "fake":
        from meal_ai.fake_engine import FakeEngine

        return FakeEngine()
    from meal_ai.ocr.engine import PaddleEngine

    return PaddleEngine(Path(os.environ.get("MEAL_AI_MODELS", DEFAULT_MODELS_DIR)))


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

    app = create_app(load_engine(), token)
    server = ReadyServer(uvicorn.Config(app, log_level="warning"), port)
    threading.Thread(target=watch_stdin, daemon=True).start()
    server.run(sockets=[sock])
    return 0


if __name__ == "__main__":
    sys.exit(main())
