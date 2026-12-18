"""A thin Gemini client: structured output from a Pydantic schema, and errors sorted by how to react."""

import re
from typing import Any, Protocol

import httpx
import httpx2
from google import genai
from google.genai import errors, types
from pydantic import BaseModel


class GeminiError(Exception):
    """Not retried; the message is shown to the user."""


class GeminiUnavailable(Exception):
    """A 5xx or transport failure; retried."""


class RateLimited(Exception):
    def __init__(self, retry_after: float | None, daily: bool) -> None:
        super().__init__("Gemini rate limit")
        self.retry_after = retry_after
        self.daily = daily


class Generator(Protocol):
    def generate[T: BaseModel](self, system: str, prompt: str, schema: type[T]) -> T: ...


def _walk(node: Any):
    if isinstance(node, dict):
        for key, value in node.items():
            yield key, value
            yield from _walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def _retry_after(details: Any) -> float | None:
    for key, value in _walk(details):
        if key == "retryDelay" and isinstance(value, str):
            found = re.fullmatch(r"(\d+(?:\.\d+)?)s", value)
            if found:
                return float(found.group(1))
    return None


def _is_daily(details: Any) -> bool:
    return any(key == "quotaId" and "PerDay" in str(value) for key, value in _walk(details))


def error_from(exc: Exception) -> Exception:
    if isinstance(exc, errors.ClientError):
        if exc.code == 429:
            return RateLimited(_retry_after(exc.details), _is_daily(exc.details))
        return GeminiError(exc.message or str(exc))
    if isinstance(exc, errors.ServerError):
        return GeminiUnavailable(exc.message or str(exc))
    # The SDK's default HTTP backend is httpx2, whose errors are not httpx's.
    if isinstance(exc, (httpx.TransportError, httpx2.TransportError)):
        return GeminiUnavailable(str(exc))
    return GeminiError(str(exc))


class GeminiGenerator:
    def __init__(self, api_key: str, model: str, client: object | None = None) -> None:
        self.model = model
        self.client: Any = client or genai.Client(api_key=api_key)

    def generate[T: BaseModel](self, system: str, prompt: str, schema: type[T]) -> T:
        config = types.GenerateContentConfig(
            system_instruction=system,
            temperature=0,
            response_mime_type="application/json",
            response_schema=schema,
        )
        try:
            response = self.client.models.generate_content(
                model=self.model, contents=prompt, config=config
            )
        except Exception as exc:  # noqa: BLE001 — every SDK and transport failure is sorted by error_from
            raise error_from(exc) from exc
        if not isinstance(response.parsed, schema):
            raise GeminiError("Gemini returned no structured result")
        return response.parsed
