"""A stand-in engine for process tests, which must not load the real models."""

from meal_ai.ocr.assemble import Block, Line


class FakeEngine:
    def read(self, image: bytes) -> list[Block]:
        return [Block("text", (Line("Тестовый рецепт", 0.99),), (0, 0, 1, 1))]
