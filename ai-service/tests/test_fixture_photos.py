"""The three recorded recipe photos read through the real models.

Ported from the TypeScript `reconstruction.test.ts`: these assertions are the bar the OCR
move must meet. Run with --record (npm run ocr:record) to write each page's text to
fixtures/output/, which the TypeScript tag-parity test reads.
"""

import re
from pathlib import Path

import pytest

from meal_ai.ocr.assemble import assemble_text
from meal_ai.ocr.engine import DEFAULT_MODELS_DIR, PaddleEngine

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def engine() -> PaddleEngine:
    return PaddleEngine(DEFAULT_MODELS_DIR)


@pytest.fixture(scope="module")
def read(engine: PaddleEngine, request: pytest.FixtureRequest):
    cache: dict[str, str] = {}

    def text_of(page: str) -> str:
        if page not in cache:
            image = (FIXTURES / "images" / f"{page}.png").read_bytes()
            cache[page] = assemble_text(engine.read(image))
            if request.config.getoption("--record"):
                out = FIXTURES / "output" / f"{page}.txt"
                out.parent.mkdir(exist_ok=True)
                out.write_text(cache[page] + "\n", encoding="utf-8", newline="\n")
        return cache[page]

    return text_of


# three-column page -----------------------------------------------------------


# Known residue accepted by the user (2026-12-12): the recognizer can drop the space after a
# full stop (помешивая.После). Contiguity of the column is what this guards.
def test_three_column_left_column_is_contiguous(read) -> None:
    assert re.search(
        r"Готовить 5 минут, помешивая\. ?После чего влить 1 стакан кипятка или бульона и тушить до готовности",
        read("beef-three-column"),
    )


def test_three_column_next_column_not_glued_on(read) -> None:
    assert "После чего влить соку" not in read("beef-three-column")


def test_three_column_middle_and_right_columns_are_passages(read) -> None:
    text = read("beef-three-column")
    assert "соку измельчить в блендере" in text
    assert "Тушить все вместе 15 минут" in text


def test_three_column_rejoins_hyphenated_words(read) -> None:
    text = read("beef-three-column")
    for word in ["кусочками", "полукольцами", "бульона", "блендере", "вместе"]:
        assert word in text
    assert "бульо-" not in text
    assert "блен-" not in text


def test_three_column_title_first_then_ingredients(read) -> None:
    assert re.match(r"^Говядина .*лука-порея\n\n500 г мякоти", read("beef-three-column"))


def test_three_column_excludes_photograph(read) -> None:
    assert not re.search(r"\n\s+\n", read("beef-three-column"))


# two-column page ---------------------------------------------------------------


def test_two_column_rejoins_hyphenated_words(read) -> None:
    text = read("pork-two-column")
    for word in ["консервированных", "обжарить", "полукольцами", "разрезать"]:
        assert word in text


def test_two_column_ingredient_sentence_contiguous(read) -> None:
    assert "300 г свинины, луковица, 3 зубчика чеснока" in read("pork-two-column")


# boxed page with a photograph under both columns -------------------------------


def test_boxed_left_column_before_right(read) -> None:
    text = read("mexican-soup-boxed")
    order = ["ПО-МЕКСИКАНСКИ", "фарш говяжий", "В казане на 5 л", "нарезанные сладкие", "Отварите"]
    positions = [text.find(n) for n in order]
    assert -1 not in positions, dict(zip(order, positions))
    assert positions == sorted(positions)


def test_boxed_sidebar_headings_before_bodies(read) -> None:
    text = read("mexican-soup-boxed")
    for heading, body in [("От шеф-повара", "Для этого супа"), ("Комментарий", "Польза томатов")]:
        assert -1 < text.find(heading) < text.find(body)


def test_boxed_repairs_small_words_and_units(read) -> None:
    text = read("mexican-soup-boxed")
    # Known residue accepted by the user (2026-12-12): мелко can come back in Latin (melko),
    # which the look-alike repair spares because a wholly Latin token with l may be real Latin.
    assert re.search(r"обжарьте +(мелко|melko) нарезанные лук с морковкой", text)
    assert "томатами и пастой, тушите 2-3 мин. Добавьте мелко нарезанные сладкие и острый перцы" in text
