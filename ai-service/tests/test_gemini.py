import pytest
import httpx2
from google.genai.errors import ClientError, ServerError
from langchain_core.rate_limiters import InMemoryRateLimiter
from langchain_google_genai.chat_models import ChatGoogleGenerativeAIError
from pydantic import BaseModel

from meal_ai.clean.gemini import (
    GeminiError,
    GeminiGenerator,
    REQUEST_TIMEOUT,
    GeminiUnavailable,
    RateLimited,
    error_from,
)

RETRY_INFO = {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "37s"}


def body(code: int, status: str, details: list[dict]) -> dict:
    return {"error": {"code": code, "message": "quota", "status": status, "details": details}}


def test_maps_quota_429_with_retry_delay() -> None:
    mapped = error_from(ClientError(429, body(429, "RESOURCE_EXHAUSTED", [RETRY_INFO])))

    assert isinstance(mapped, RateLimited)
    assert mapped.retry_after == 37.0
    assert mapped.daily is False


def test_maps_daily_quota() -> None:
    quota = {
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        "violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}],
    }

    mapped = error_from(ClientError(429, body(429, "RESOURCE_EXHAUSTED", [quota])))

    assert isinstance(mapped, RateLimited)
    assert mapped.daily is True


def test_maps_server_error_to_unavailable() -> None:
    mapped = error_from(ServerError(503, body(503, "UNAVAILABLE", [])))

    assert isinstance(mapped, GeminiUnavailable)


@pytest.mark.parametrize("raised", [httpx2.ConnectError("down"), httpx2.ReadTimeout("slow")])
def test_maps_the_sdk_transport_errors_to_unavailable(raised: Exception) -> None:
    # The SDK's default HTTP backend is httpx2, whose errors are not httpx's.
    assert isinstance(error_from(raised), GeminiUnavailable)


def test_maps_other_client_error_to_gemini_error() -> None:
    mapped = error_from(ClientError(400, body(400, "INVALID_ARGUMENT", [])))

    assert type(mapped) is GeminiError
    assert "quota" in str(mapped)


class Answer(BaseModel):
    value: str


class FakeStructured:
    def __init__(self, outcome: object, calls: list) -> None:
        self.outcome = outcome
        self.calls = calls

    def invoke(self, messages: list) -> object:
        self.calls.append(messages)
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


class FakeChat:
    def __init__(self, outcome: object) -> None:
        self.outcome = outcome
        self.schemas: list[type] = []
        self.calls: list[list] = []

    def with_structured_output(self, schema: type) -> FakeStructured:
        self.schemas.append(schema)
        return FakeStructured(self.outcome, self.calls)


def test_generate_returns_parsed_schema() -> None:
    chat = FakeChat(Answer(value="x"))

    result = GeminiGenerator("key", "model-x", 10, client=chat).generate("sys", "prompt", Answer)

    assert result == Answer(value="x")
    assert chat.schemas == [Answer]
    system, human = chat.calls[0]
    assert (system.type, system.content) == ("system", "sys")
    assert (human.type, human.content) == ("human", "prompt")


def test_generate_without_a_parsed_result_raises() -> None:
    generator = GeminiGenerator("key", "model-x", 10, client=FakeChat(None))

    with pytest.raises(GeminiError):
        generator.generate("sys", "prompt", Answer)


def test_generate_maps_the_cause_of_a_langchain_error() -> None:
    try:
        raise ChatGoogleGenerativeAIError("429") from ClientError(
            429, body(429, "RESOURCE_EXHAUSTED", [RETRY_INFO])
        )
    except ChatGoogleGenerativeAIError as wrapped:
        generator = GeminiGenerator("key", "model-x", 10, client=FakeChat(wrapped))

    with pytest.raises(RateLimited) as caught:
        generator.generate("sys", "prompt", Answer)
    assert caught.value.retry_after == 37.0


def test_generate_maps_an_unknown_error_to_gemini_error() -> None:
    generator = GeminiGenerator("key", "model-x", 10, client=FakeChat(ValueError("odd")))

    with pytest.raises(GeminiError, match="odd"):
        generator.generate("sys", "prompt", Answer)


def test_builds_the_chat_model_with_pacing_a_timeout_and_no_library_retries() -> None:
    chat = GeminiGenerator("key", "gemini-x", 30).chat

    assert "gemini-x" in chat.model
    assert chat.temperature == 0
    # Our RetryPolicy owns retries: the library ignores the server's delay and the daily quota.
    assert chat.max_retries == 1
    assert chat.timeout == REQUEST_TIMEOUT
    assert isinstance(chat.rate_limiter, InMemoryRateLimiter)
    assert chat.rate_limiter.requests_per_second == 0.5
