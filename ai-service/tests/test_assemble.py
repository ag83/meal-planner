import pytest

from meal_ai.ocr.assemble import (
    Block,
    Line,
    assemble_text,
    dehyphenate,
    join_paragraphs,
    repair_case,
    repair_dashes,
    repair_lookalikes,
    repair_stray_capitals,
)


def block(*paragraph_lines: str, label: str = "text", score: float = 0.9) -> Block:
    return Block(label=label, lines=tuple(Line(t, score) for t in paragraph_lines), bbox=(0, 0, 1, 1))


def scored(label: str = "text", *lines: tuple[str, float]) -> Block:
    return Block(label=label, lines=tuple(Line(t, s) for t, s in lines), bbox=(0, 0, 1, 1))


# dehyphenate ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("поми-\nдоры", "помидоры"),
        ("кубиками ин-\nдейку, обжарьте", "кубиками индейку, обжарьте"),
        ("па-  \n  сту", "пасту"),
        ("что-\nТо", "что-\nТо"),
        ("соль - \nпо вкусу", "соль - \nпо вкусу"),
        ("первая строка\nвторая строка", "первая строка\nвторая строка"),
    ],
    ids=[
        "word broken across lines",
        "real magazine break",
        "trailing whitespace",
        "next line uppercase",
        "spaced hyphen",
        "no break",
    ],
)
def test_dehyphenate(text: str, expected: str) -> None:
    assert dehyphenate(text) == expected


# join_paragraphs (port of joinLines; blank-line separators become paragraphs) --


def test_join_collapses_lines_of_one_paragraph() -> None:
    assert join_paragraphs([["первая часть", "вторая часть"]]) == "первая часть вторая часть"


def test_join_preserves_paragraph_break() -> None:
    assert join_paragraphs([["абзац один"], ["абзац два"]]) == "абзац один\n\nабзац два"


def test_join_rejoins_hyphenated_line_break() -> None:
    assert join_paragraphs([["нарежьте ин-", "дейку кубиками"]]) == "нарежьте индейку кубиками"


def test_join_rejoins_word_hyphenated_across_column_break() -> None:
    assert join_paragraphs([["Добавьте мел-"], ["ко нарезанные перцы"]]) == "Добавьте мелко нарезанные перцы"


def test_join_keeps_break_when_next_block_starts_sentence() -> None:
    assert join_paragraphs([["абзац один-"], ["Абзац два"]]) == "абзац один-\n\nАбзац два"


def test_join_keeps_break_after_spaced_dash() -> None:
    assert (
        join_paragraphs([["перец черный молотый -"], ["соль - по вкусу"]])
        == "перец черный молотый -\n\nсоль - по вкусу"
    )


def test_join_skips_empty_paragraphs() -> None:
    assert join_paragraphs([["раз"], [], [], ["два"]]) == "раз\n\nдва"


def test_join_trims_whitespace() -> None:
    assert join_paragraphs([["  текст  "]]) == "текст"


def test_join_empty() -> None:
    assert join_paragraphs([]) == ""


# repair_lookalikes ----------------------------------------------------------


def test_lookalikes_latin_inside_cyrillic_word() -> None:
    assert repair_lookalikes("20 Г sveжego имбиря") == "20 Г свежего имбиря"
    assert repair_lookalikes("расtiтельного масла") == "растительного масла"
    assert repair_lookalikes("гпuбы") == "гпибы"


def test_lookalikes_units_glued_to_digits() -> None:
    assert repair_lookalikes("2CT.Л. меда ●100 MЛ") == "2СТ.Л. меда ●100 МЛ"


def test_lookalikes_leaves_latin_words_without_twins() -> None:
    assert repair_lookalikes("e-mail Wi-Fi") == "e-mail Wi-Fi"


def test_lookalikes_whole_latin_word_with_twins() -> None:
    assert repair_lookalikes("70 coyca барбекю") == "70 соуса барбекю"
    assert repair_lookalikes("Сложить B миску") == "Сложить В миску"


def test_lookalikes_caret_reads_as_l() -> None:
    assert repair_lookalikes("20 M^ масла") == "20 Мл масла"


def test_lookalikes_leaves_cyrillic_and_digits() -> None:
    assert repair_lookalikes("Свинина «Вишневая» 700 г (6%)") == "Свинина «Вишневая» 700 г (6%)"


def test_lookalikes_applied_after_dehyphenation() -> None:
    assert join_paragraphs([["2 ст. л. расti-", "тельного масла"]]) == "2 ст. л. растительного масла"


def test_lookalikes_latin_l_inside_cyrillic_word() -> None:
    assert repair_lookalikes("Добавьте меl-") == "Добавьте мел-"


def test_lookalikes_leaves_latin_token_with_l() -> None:
    assert repair_lookalikes("mail@all.ru") == "mail@all.ru"
    assert repair_lookalikes("all") == "all"


# repair_stray_capitals ------------------------------------------------------


def test_stray_capitals_one_letter_word_mid_sentence() -> None:
    assert (
        repair_stray_capitals("лук С морковкой, добавьте. Залейте томатами И пастой")
        == "лук с морковкой, добавьте. Залейте томатами и пастой"
    )


def test_stray_capitals_keeps_initials_and_sentence_start() -> None:
    text = "густым. И. С. Митянина. В казане на 5 л"
    assert repair_stray_capitals(text) == text


def test_stray_capitals_units_after_number() -> None:
    assert (
        repair_stray_capitals("тушите 2-3 МИН. Добавьте, 10 МИН, 500 Г муки")
        == "тушите 2-3 мин. Добавьте, 10 мин, 500 г муки"
    )


def test_stray_capitals_keeps_non_unit_word() -> None:
    assert repair_stray_capitals("2 ГОСТ СВЧ") == "2 ГОСТ СВЧ"


def test_stray_capitals_applied_by_join() -> None:
    assert (
        join_paragraphs([["обжарьте лук C морковкой", "и пастой, 2-3 МИН."]])
        == "обжарьте лук с морковкой и пастой, 2-3 мин."
    )


# repair_case / repair_dashes ------------------------------------------------


def test_case_lowercases_capitals_after_lowercase() -> None:
    assert (
        repair_case("2 луКовицы, 45-60 миН, 15-20 мИн сВИНИНЫ")
        == "2 луковицы, 45-60 мин, 15-20 мин свинины"
    )


def test_case_keeps_leading_capital_and_all_caps() -> None:
    assert repair_case("Ребра КГ СВИНЫХ МяКОТИ") == "Ребра КГ СВИНЫХ Мякоти"


def test_dashes_underscore_run() -> None:
    assert repair_dashes("сверху __ подготовленные ребра") == "сверху — подготовленные ребра"


def test_dashes_single_underscore() -> None:
    assert repair_dashes("a_b") == "a_b"


# assemble_text (port of blocksToLines + joinLines) --------------------------


def test_assemble_empty() -> None:
    assert assemble_text([]) == ""


def test_assemble_lines_of_block_join_into_one_paragraph() -> None:
    assert assemble_text([block("первая", "вторая")]) == "первая вторая"


def test_assemble_blocks_are_paragraphs() -> None:
    assert assemble_text([block("блок"), block("другой")]) == "блок\n\nдругой"


def test_assemble_drops_low_score_lines() -> None:
    assert assemble_text([scored("text", ("хорошо", 0.9), ("мусор", 0.2))]) == "хорошо"


def test_assemble_keeps_line_at_threshold() -> None:
    assert assemble_text([scored("text", ("да", 0.5), ("нет", 0.49))]) == "да"


# The photo region can come back as whitespace with a high score, so emptiness — not the
# score — is what must exclude it.
def test_assemble_drops_whitespace_line_even_at_high_score() -> None:
    assert assemble_text([scored("text", (" ", 0.95))]) == ""


def test_assemble_filtered_block_adds_no_separator() -> None:
    assert assemble_text([block("текст"), scored("text", (" ", 0.95)), block("дальше")]) == "текст\n\nдальше"


def test_assemble_drops_empty_line_inside_block() -> None:
    assert assemble_text([scored("text", ("до", 0.9), (" ", 0.95), ("после", 0.9))]) == "до после"


def test_assemble_drops_excluded_labels() -> None:
    assert assemble_text([block("текст"), block("подпись", label="image")]) == "текст"


# Bold type reads the small carried-over syllable as capitals (мел- / КО нарезанные).
def test_dehyphenate_rejoins_capitalised_syllable_before_lowercase_word() -> None:
    assert dehyphenate("обжарьте мел-\nКО нарезанные лук") == "обжарьте мелко нарезанные лук"


def test_dehyphenate_keeps_capitalised_word_that_starts_a_sentence() -> None:
    assert dehyphenate("что-\nТо") == "что-\nТо"
    assert dehyphenate("мел-\nКО") == "мел-\nКО"
    assert dehyphenate("ГОСТ-\nСВЧ нормы") == "ГОСТ-\nСВЧ нормы"


def test_join_rejoins_capitalised_syllable_across_column_break() -> None:
    assert join_paragraphs([["Добавьте мел-"], ["КО нарезанные перцы"]]) == "Добавьте мелко нарезанные перцы"
