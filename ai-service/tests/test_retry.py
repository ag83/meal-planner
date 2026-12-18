import pytest

from meal_ai.clean.gemini import GeminiError, GeminiUnavailable, RateLimited
from meal_ai.clean.retry import RetryPolicy


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.sleeps: list[float] = []

    def time(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def policy(clock: Clock, max_wait: float = 300.0) -> RetryPolicy:
    return RetryPolicy(max_wait, clock=clock.time, sleep=clock.sleep)


def test_retries_after_server_delay() -> None:
    clock = Clock()
    calls = iter([RateLimited(37.0, False), "ok"])

    def fn() -> str:
        item = next(calls)
        if isinstance(item, Exception):
            raise item
        return item

    assert policy(clock).call(fn) == "ok"
    assert clock.sleeps == [37.0]


def test_backs_off_without_server_delay() -> None:
    clock = Clock()
    failures = [GeminiUnavailable("503"), GeminiUnavailable("503")]

    def fn() -> str:
        if failures:
            raise failures.pop()
        return "ok"

    assert policy(clock).call(fn) == "ok"
    assert clock.sleeps == [2.0, 4.0]


def test_daily_limit_fails_at_once() -> None:
    clock = Clock()
    calls = 0

    def fn() -> str:
        nonlocal calls
        calls += 1
        raise RateLimited(None, True)

    with pytest.raises(GeminiError, match="Gemini daily limit reached"):
        policy(clock).call(fn)
    assert calls == 1


def test_gives_up_after_max_wait() -> None:
    clock = Clock()

    def fn() -> str:
        raise RateLimited(120.0, False)

    with pytest.raises(GeminiError, match="rate limit"):
        policy(clock, max_wait=300).call(fn)
    assert sum(clock.sleeps) <= 300


def test_counts_the_time_the_calls_take() -> None:
    clock = Clock()
    calls = 0

    def fn() -> str:
        nonlocal calls
        calls += 1
        clock.now += 100
        raise GeminiUnavailable("503")

    with pytest.raises(GeminiError, match="gave up after 300 s"):
        policy(clock, max_wait=300).call(fn)
    assert calls == 3


def test_other_errors_are_not_retried() -> None:
    clock = Clock()
    calls = 0

    def fn() -> str:
        nonlocal calls
        calls += 1
        raise GeminiError("bad request")

    with pytest.raises(GeminiError, match="bad request"):
        policy(clock).call(fn)
    assert calls == 1
