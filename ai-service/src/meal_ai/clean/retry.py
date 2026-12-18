"""Retries Gemini calls that failed for a reason that passes: rate limits and brief outages."""

import time
from collections.abc import Callable

from meal_ai.clean.gemini import GeminiError, GeminiUnavailable, RateLimited

FIRST_BACKOFF = 2.0


class RetryPolicy:
    """Waits the server's retry delay, else 2 s doubling, until `max_wait` seconds have passed in all."""

    def __init__(
        self,
        max_wait: float = 300.0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.max_wait = max_wait
        self.clock = clock
        self.sleep = sleep

    def call[T](self, fn: Callable[[], T]) -> T:
        started = self.clock()
        backoff = FIRST_BACKOFF
        while True:
            try:
                return fn()
            except RateLimited as exc:
                if exc.daily:
                    raise GeminiError("Gemini daily limit reached") from exc
                delay = exc.retry_after
            except GeminiUnavailable:
                delay = None
            if delay is None:
                delay, backoff = backoff, backoff * 2
            if self.clock() - started + delay > self.max_wait:
                raise GeminiError(f"Gemini rate limit: gave up after {self.max_wait:.0f} s")
            self.sleep(delay)
