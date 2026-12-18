from meal_ai.clean.pipeline import CleanResult, Product
from meal_ai.evals.run import Case
from meal_ai.evals.scoring import (
    latin_in_cyrillic,
    names_left,
    numbers_kept,
    product_scores,
    score,
    similarity,
    title_match,
)


def test_title_match_ignores_case_yo_and_spaces() -> None:
    assert title_match("Суп  невесты", "суп невесты")
    assert title_match("Ёжики", "ежики")
    assert not title_match("Суп невесты", "Суп")


def test_product_scores() -> None:
    got = product_scores(["Помидор", "Чеснок"], ["помидор", "Кинза"])

    assert got == {"precision": 0.5, "recall": 0.5, "missing": ["Чеснок"], "extra": ["Кинза"]}


def test_product_scores_both_empty() -> None:
    got = product_scores([], [])

    assert got["precision"] == 1.0 and got["recall"] == 1.0


def test_numbers_kept() -> None:
    got = numbers_kept("- 180 г булгура\n- 1,5–2 л воды", "- 180 г булгура\n- 1,5 л воды\n- 3 ст. л.")

    assert got == {"missing": ["2"], "added": ["3"]}


def test_numbers_kept_counts_repeats() -> None:
    assert numbers_kept("2 яйца, 2 томата", "2 яйца")["missing"] == ["2"]


def test_latin_in_cyrillic() -> None:
    assert latin_in_cyrillic("KУРИНЫЙ суп Ezogelin") == ["KУРИНЫЙ"]


def test_names_left() -> None:
    got = names_left("Суп, г. ВЛАДИВОСТОК", ["Елена Некрасова", "Владивосток"])

    assert got == ["Владивосток"]


def test_similarity_bounds() -> None:
    assert similarity("суп", "суп") == 1.0
    assert similarity("", "суп") == 0.0


def test_score_collects_every_measure() -> None:
    case = Case(
        id="a",
        raw="r",
        blocks=None,
        expected="- 2 томата",
        title="Суп",
        products=["Помидор"],
        names=["Елена"],
        split="dev",
    )
    result = CleanResult(title="суп", text="- 2 томата", products=[Product(name="Помидор", tag=None)])

    got = score(case, result)

    assert got["title_match"] is True
    assert got["products"]["recall"] == 1.0
    assert got["numbers"] == {"missing": [], "added": []}
    assert got["latin_words"] == []
    assert got["names_left"] == []
    assert got["similarity"] == 1.0
