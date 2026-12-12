"""HTTP API of the AI service. Electron main is its only client."""

import secrets
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from meal_ai.ocr.assemble import assemble_text, kept_lines
from meal_ai.ocr.engine import OcrEngine


class OcrRequest(BaseModel):
    path: str


class OcrBlock(BaseModel):
    label: str
    text: str
    bbox: tuple[float, float, float, float]


class OcrResponse(BaseModel):
    text: str
    blocks: list[OcrBlock]


def error(status: int, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": message})


def create_app(engine: OcrEngine, token: str) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    expected = f"Bearer {token}"

    # The port is reachable by every program on this machine; the per-launch token is what
    # limits the service to the Electron process that started it.
    @app.middleware("http")
    async def require_token(request: Request, call_next):
        if not secrets.compare_digest(request.headers.get("authorization", ""), expected):
            return error(401, "unauthorized")
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_: Request, exc: RequestValidationError) -> JSONResponse:
        return error(400, f"invalid request: {exc.errors()}")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    # A plain def: FastAPI runs it in a worker thread, so a slow photo does not block /health.
    @app.post("/ocr", response_model=OcrResponse)
    def ocr(body: OcrRequest) -> OcrResponse | JSONResponse:
        try:
            image = Path(body.path).read_bytes()
        except OSError as exc:
            return error(400, f"cannot read image: {exc.strerror or exc}")
        try:
            blocks = engine.read(image)
        except ValueError as exc:
            return error(400, f"cannot read image: {exc}")
        except Exception as exc:  # noqa: BLE001 — any engine failure is reported, never a crash
            return error(500, str(exc))
        return OcrResponse(
            text=assemble_text(blocks),
            blocks=[
                OcrBlock(label=b.label, text="\n".join(lines), bbox=b.bbox)
                for b in blocks
                if (lines := kept_lines(b))
            ],
        )

    return app
