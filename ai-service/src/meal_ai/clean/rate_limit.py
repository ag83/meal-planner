"""Paces Gemini requests to a requests-per-minute and waits out rate limits and brief outages."""

import threading
import time
from collections.abc import Callable

from meal_ai.clean.gemini import GeminiError, GeminiUnavailable, RateLimited

FIRST_BACKOFF = 2.0


class RateLimiter:
    def __init__(
        self,
        rpm: int,
        max_wait: float = 300.0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.interval = 60.0 / rpm
        self.max_wait = max_wait
        self.clock = clock
        self.sleep = sleep
        self.lock = threading.Lock()
        self.last_start = float("-inf")

    def pace(self) -> None:
        with self.lock:
            now = self.clock()
            start = max(now, self.last_start + self.interval)
            self.last_start = start
        if start > now:
            self.sleep(start - now)

    def call[T](self, fn: Callable[[], T]) -> T:
        waited = 0.0
        backoff = FIRST_BACKOFF
        while True:
            self.pace()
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
            if waited + delay > self.max_wait:
                raise GeminiError(f"Gemini rate limit: gave up after {self.max_wait:.0f} s")
            self.sleep(delay)
            waited += delay
