import pytest

from meal_ai.clean.gemini import GeminiError, GeminiUnavailable, RateLimited
from meal_ai.clean.rate_limit import RateLimiter


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.sleeps: list[float] = []

    def time(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def limiter(clock: Clock, rpm: int = 6000, max_wait: float = 300.0) -> RateLimiter:
    return RateLimiter(rpm, max_wait, clock=clock.time, sleep=clock.sleep)


def test_paces_calls_to_rpm() -> None:
    clock = Clock()
    lim = limiter(clock, rpm=30)

    for _ in range(3):
        lim.call(lambda: "ok")

    assert clock.sleeps == [2.0, 2.0]


def test_retries_after_server_delay() -> None:
    clock = Clock()
    calls = iter([RateLimited(37.0, False), "ok"])

    def fn() -> str:
        item = next(calls)
        if isinstance(item, Exception):
            raise item
        return item

    assert limiter(clock).call(fn) == "ok"
    assert 37.0 in clock.sleeps


def test_backs_off_without_server_delay() -> None:
    clock = Clock()
    failures = [GeminiUnavailable("503"), GeminiUnavailable("503")]

    def fn() -> str:
        if failures:
            raise failures.pop()
        return "ok"

    assert limiter(clock).call(fn) == "ok"
    backoffs = [s for s in clock.sleeps if s >= 2.0]
    assert backoffs[:2] == [2.0, 4.0]


def test_daily_limit_fails_at_once() -> None:
    clock = Clock()
    calls = 0

    def fn() -> str:
        nonlocal calls
        calls += 1
        raise RateLimited(None, True)

    with pytest.raises(GeminiError, match="Gemini daily limit reached"):
        limiter(clock).call(fn)
    assert calls == 1


def test_gives_up_after_max_wait() -> None:
    clock = Clock()

    def fn() -> str:
        raise RateLimited(120.0, False)

    with pytest.raises(GeminiError, match="rate limit"):
        limiter(clock, max_wait=300).call(fn)
    assert sum(clock.sleeps) <= 300


def test_other_errors_are_not_retried() -> None:
    clock = Clock()
    calls = 0

    def fn() -> str:
        nonlocal calls
        calls += 1
        raise GeminiError("bad request")

    with pytest.raises(GeminiError, match="bad request"):
        limiter(clock).call(fn)
    assert calls == 1
