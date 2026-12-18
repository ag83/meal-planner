from pathlib import Path

import pytest

from meal_ai.clean import pipeline
from meal_ai.clean.pipeline import (
    Block,
    CleanResult,
    GeminiCleaner,
    Product,
    SynonymMatch,
    SynonymResult,
    build_clean_prompt,
    build_synonyms_prompt,
    load_excluded,
    product_key,
    tidy_markdown,
)
from meal_ai.clean.rate_limit import RateLimiter
from meal_ai.fake_cleaner import FakeCleaner

SPEC_EXAMPLE = """На 2–4 порции

## Ингредиенты
- 2 томата
- 300 г морепродуктов

## Для соуса
- 1 ст. л. сливочного масла

## Приготовление
1. Томаты нарезать.

2. Затем, обжарив до золотистого цвета, добавить соус."""


class FakeGenerator:
    def __init__(self, *results: object) -> None:
        self.results = list(results)
        self.calls: list[tuple[str, str, type]] = []

    def generate(self, system: str, prompt: str, schema: type):
        self.calls.append((system, prompt, schema))
        return self.results.pop(0)


def cleaner(generator: FakeGenerator) -> GeminiCleaner:
    return GeminiCleaner(generator, RateLimiter(rpm=6000), load_excluded())


def result(text: str = "x", title: str = "t", products: list[Product] | None = None) -> CleanResult:
    return CleanResult(title=title, text=text, products=products or [])


def test_clean_prompt_lists_blocks_in_order_with_boxes() -> None:
    blocks = [
        Block(label="text", text="Первый блок", bbox=(0, 10, 100, 20)),
        Block(label="doc_title", text="Второй блок", bbox=(0, 0, 100, 10)),
    ]

    prompt = build_clean_prompt("OCR ТЕКСТ", blocks, ["Помидор", "Чеснок"])

    assert prompt.index("Первый блок") < prompt.index("Второй блок")
    assert "bbox=(0, 10, 100, 20)" in prompt
    assert "doc_title" in prompt
    assert "OCR ТЕКСТ" in prompt
    assert "Помидор" in prompt and "Чеснок" in prompt


def test_clean_prompt_without_blocks() -> None:
    prompt = build_clean_prompt("OCR ТЕКСТ", None, ["Помидор"])

    assert "OCR ТЕКСТ" in prompt
    assert "bbox" not in prompt


def test_clean_system_joins_clean_and_product_rules() -> None:
    generator = FakeGenerator(result())

    cleaner(generator).clean("t", None, [])

    system = generator.calls[0][0]
    assert pipeline.PROMPT_CLEAN in system
    assert pipeline.PROMPT_PRODUCTS in system
    assert generator.calls[0][2] is CleanResult


def test_clean_drops_excluded_products_in_any_case() -> None:
    products = [
        Product(name="Чёрный перец", tag=None),
        Product(name="СОЛЬ", tag=None),
        Product(name="масло", tag=None),
        Product(name="Сливочное масло", tag=None),
        Product(name="Томатная паста", tag=None),
    ]

    got = cleaner(FakeGenerator(result(products=products))).clean("t", None, [])

    assert [p.name for p in got.products] == ["Сливочное масло", "Томатная паста"]


def test_clean_dedupes_products_by_key() -> None:
    products = [Product(name="Горошек", tag="Горошек"), Product(name="горошек ", tag=None)]

    got = cleaner(FakeGenerator(result(products=products))).clean("t", None, [])

    assert got.products == [Product(name="Горошек", tag="Горошек")]


def test_clean_strips_title_and_text() -> None:
    got = cleaner(FakeGenerator(result(text="  \n- а\n ", title="  Суп \n"))).clean("t", None, [])

    assert got.title == "Суп"
    assert got.text == "- а"


def test_clean_tidies_markdown() -> None:
    got = cleaner(FakeGenerator(result(text="# Ингредиенты\n• 2 томата"))).clean("t", None, [])

    assert got.text == "## Ингредиенты\n- 2 томата"


def test_tidy_markdown_keeps_allowed_subset() -> None:
    assert tidy_markdown(SPEC_EXAMPLE) == SPEC_EXAMPLE


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("**Соус**", "Соус"),
        ("__а__", "а"),
        ("# Ингредиенты", "## Ингредиенты"),
        ("### Для соуса", "## Для соуса"),
        ("> совет", "совет"),
        ("<b>x</b>", "x"),
        ("• 2 томата", "- 2 томата"),
        ("* 2 томата", "- 2 томата"),
        ("а\n\n\n\nб", "а\n\nб"),
        ("1. 2*3 штуки", "1. 2*3 штуки"),
    ],
)
def test_tidy_markdown_rewrites_the_rest(raw: str, expected: str) -> None:
    assert tidy_markdown(raw) == expected


def test_synonyms_drops_labels_not_in_list() -> None:
    reply = SynonymResult(
        matches=[SynonymMatch(name="Томаты", tag="Помидор"), SynonymMatch(name="Тыква", tag="Кабачок")]
    )
    generator = FakeGenerator(reply)

    got = cleaner(generator).synonyms(["Томаты", "Тыква"], ["Помидор"])

    assert got == {"Томаты": "Помидор", "Тыква": None}
    assert generator.calls[0][2] is SynonymResult
    assert "Томаты" in generator.calls[0][1] and "Помидор" in generator.calls[0][1]


def test_synonyms_fills_missing_names_with_none() -> None:
    reply = SynonymResult(matches=[SynonymMatch(name="томаты", tag="помидор")])

    got = cleaner(FakeGenerator(reply)).synonyms(["Томаты", "Тыква"], ["Помидор"])

    assert got == {"Томаты": "Помидор", "Тыква": None}


def test_synonyms_of_no_names_makes_no_call() -> None:
    generator = FakeGenerator()

    assert cleaner(generator).synonyms([], ["Помидор"]) == {}
    assert generator.calls == []


def test_synonyms_prompt_lists_names_and_tags() -> None:
    prompt = build_synonyms_prompt(["Томаты"], ["Помидор", "Чеснок"])

    assert "Томаты" in prompt and "Помидор" in prompt and "Чеснок" in prompt


def test_product_key_ignores_case_yo_and_spacing() -> None:
    assert product_key("  Чёрный   ПЕРЕЦ ") == "черный перец"


def test_load_excluded_reads_shipped_list() -> None:
    excluded = load_excluded()

    assert {"соль", "черный перец", "перец", "масло"} <= excluded


def test_load_excluded_skips_blank_and_comment_lines(tmp_path: Path) -> None:
    path = tmp_path / "x.txt"
    path.write_text("# note\n\nСоль\nЧёрный перец\n", encoding="utf-8")

    assert load_excluded(path) == frozenset({"соль", "черный перец"})


def test_fake_cleaner_tags_by_prefix() -> None:
    got = FakeCleaner().clean("Свинина\n300 г свинины", None, ["Свинина", "Рис"])

    assert got == CleanResult(
        title="Свинина", text="300 г свинины", products=[Product(name="Свинина", tag="Свинина")]
    )


def test_fake_cleaner_synonyms_are_none() -> None:
    assert FakeCleaner().synonyms(["a", "b"], ["Рис"]) == {"a": None, "b": None}
