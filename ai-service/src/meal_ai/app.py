"""HTTP API of the AI service. Electron main is its only client."""

import secrets
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from meal_ai.clean.gemini import GeminiError
from meal_ai.clean.pipeline import Cleaner, CleanResult
from meal_ai.ocr.engine import OcrEngine
from meal_ai.ocr.result import OcrBlock, OcrResponse, ocr_result


class OcrRequest(BaseModel):
    path: str


class CleanRequest(BaseModel):
    text: str
    blocks: list[OcrBlock] | None = None
    ingredient_tags: list[str]


class SynonymsRequest(BaseModel):
    names: list[str]
    ingredient_tags: list[str]


class SynonymsResponse(BaseModel):
    matches: dict[str, str | None]


def error(status: int, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": message})


def create_app(
    engine: OcrEngine,
    token: str,
    cleaner: Cleaner | None = None,
    cleaner_error: str = "Gemini is not configured",
) -> FastAPI:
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
        return ocr_result(blocks)

    def cleaning[T](work: Callable[[Cleaner], T]) -> T | JSONResponse:
        if cleaner is None:
            return error(503, cleaner_error)
        try:
            return work(cleaner)
        except GeminiError as exc:
            return error(502, str(exc))
        except Exception as exc:  # noqa: BLE001 — any cleaner failure is reported, never a crash
            return error(500, str(exc))

    # Plain defs, like /ocr: a request waiting out a rate limit must not block /health.
    @app.post("/clean", response_model=CleanResult)
    def clean(body: CleanRequest) -> CleanResult | JSONResponse:
        return cleaning(lambda c: c.clean(body.text, body.blocks, body.ingredient_tags))

    @app.post("/synonyms", response_model=SynonymsResponse)
    def synonyms(body: SynonymsRequest) -> SynonymsResponse | JSONResponse:
        return cleaning(
            lambda c: SynonymsResponse(matches=c.synonyms(body.names, body.ingredient_tags))
        )

    return app
