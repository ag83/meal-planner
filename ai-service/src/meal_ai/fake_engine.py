"""A stand-in engine for process tests, which must not load the real models."""

import os
import time

from meal_ai.ocr.assemble import Block, Line


class FakeEngine:
    def read(self, image: bytes) -> list[Block]:
        # Lets a process test hold a request open, as a slow photo would.
        time.sleep(float(os.environ.get("MEAL_AI_FAKE_DELAY", "0")))
        return [Block("text", (Line("Тестовый рецепт", 0.99),), (0, 0, 1, 1))]
