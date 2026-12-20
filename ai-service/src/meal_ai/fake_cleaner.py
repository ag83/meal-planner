"""A stand-in cleaner for process and e2e tests, which must not call Gemini."""

from meal_ai.clean.pipeline import Block, CleanResult, Product


class FakeCleaner:
    def clean(
        self, text: str, blocks: list[Block] | None, ingredient_tags: list[str]
    ) -> CleanResult:
        lines = text.splitlines()
        first = next((i for i, line in enumerate(lines) if line.strip()), None)
        title = lines[first].strip() if first is not None else ""
        body = "\n".join(lines[first + 1 :]).strip() if first is not None else ""
        lowered = text.lower()
        products = [
            Product(name=label, tag=label)
            for label in ingredient_tags
            if label.lower()[:5] in lowered
        ]
        return CleanResult(title=title, text=body, products=products)

    def synonyms(self, names: list[str], ingredient_tags: list[str]) -> dict[str, str | None]:
        return {name: None for name in names}
