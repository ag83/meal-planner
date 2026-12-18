"""Gemini through LangChain: structured output from a Pydantic schema, paced to the plan's
requests per minute, with failures sorted by how to react."""

import re
from typing import Any, Protocol

import httpx
import httpx2
from google.genai import errors
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.rate_limiters import InMemoryRateLimiter
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import BaseModel

# One call, in seconds. RetryPolicy's cap plus this must stay under main's CLEAN_TIMEOUT_MS.
REQUEST_TIMEOUT = 60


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


def error_from(exc: BaseException) -> Exception:
    """Sorts a failure by how to react. LangChain wraps SDK errors, so the cause chain is searched."""
    link: BaseException | None = exc
    while link is not None:
        if isinstance(link, errors.APIError | httpx.TransportError | httpx2.TransportError):
            return _classify(link)
        link = link.__cause__
    return GeminiError(str(exc))


def _classify(exc: BaseException) -> Exception:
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
    def __init__(self, api_key: str, model: str, rpm: int, client: Any = None) -> None:
        # max_retries=1 means no library retries: RetryPolicy owns them, because the library
        # ignores the server's retry delay and cannot tell a daily quota from a per-minute one.
        self.chat = client or ChatGoogleGenerativeAI(
            model=model,
            google_api_key=api_key,
            temperature=0,
            max_retries=1,
            timeout=REQUEST_TIMEOUT,
            rate_limiter=InMemoryRateLimiter(
                requests_per_second=rpm / 60, check_every_n_seconds=0.1, max_bucket_size=1
            ),
        )

    def generate[T: BaseModel](self, system: str, prompt: str, schema: type[T]) -> T:
        try:
            result = self.chat.with_structured_output(schema).invoke(
                [SystemMessage(system), HumanMessage(prompt)]
            )
        except Exception as exc:  # noqa: BLE001 — every library and transport failure is sorted by error_from
            raise error_from(exc) from exc
        if not isinstance(result, schema):
            raise GeminiError("Gemini returned no structured result")
        return result
