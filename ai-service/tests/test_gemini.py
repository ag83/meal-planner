from types import SimpleNamespace

import pytest
import httpx2
from google.genai.errors import ClientError, ServerError
from pydantic import BaseModel

from meal_ai.clean.gemini import (
    GeminiError,
    GeminiGenerator,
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


class FakeClient:
    def __init__(self, parsed: object) -> None:
        self.calls: list[dict] = []
        self.models = SimpleNamespace(generate_content=self.generate_content)
        self.parsed = parsed

    def generate_content(self, **kwargs: object) -> object:
        self.calls.append(kwargs)
        return SimpleNamespace(parsed=self.parsed)


def test_generate_returns_parsed_schema() -> None:
    client = FakeClient(Answer(value="x"))
    generator = GeminiGenerator("key", "model-x", client=client)

    result = generator.generate("sys", "prompt", Answer)

    assert result == Answer(value="x")
    call = client.calls[0]
    assert call["model"] == "model-x"
    assert call["contents"] == "prompt"
    config = call["config"]
    assert config.temperature == 0
    assert config.response_mime_type == "application/json"
    assert config.response_schema is Answer
    assert config.system_instruction == "sys"


def test_generate_without_parsed_result_raises() -> None:
    generator = GeminiGenerator("key", "model-x", client=FakeClient(None))

    with pytest.raises(GeminiError):
        generator.generate("sys", "prompt", Answer)


def test_generate_maps_sdk_errors() -> None:
    client = FakeClient(None)

    def boom(**_: object) -> object:
        raise ServerError(503, body(503, "UNAVAILABLE", []))

    client.models.generate_content = boom
    generator = GeminiGenerator("key", "model-x", client=client)

    with pytest.raises(GeminiUnavailable):
        generator.generate("sys", "prompt", Answer)
