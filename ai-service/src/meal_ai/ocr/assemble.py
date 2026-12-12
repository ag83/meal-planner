"""Turn OCR blocks into the machine text stored as `recipes.text`.

Ported from the TypeScript `blocks.ts` and `postprocess.ts`. The recognizer's dictionary
(`eslav`) holds only Cyrillic and Latin, so letter classes are spelled out for those two
scripts instead of pulling in a Unicode-property regex package.
"""

import re
from dataclasses import dataclass

LETTER = r"[^\W\d_]"
LOWER = "a-zа-яё"
CYRILLIC = "Ѐ-ӿ"


@dataclass(frozen=True)
class Line:
    text: str
    score: float


@dataclass(frozen=True)
class Block:
    label: str
    lines: tuple[Line, ...]
    bbox: tuple[float, float, float, float]


MIN_SCORE = 0.5
EXCLUDED_LABELS = frozenset({"image", "chart", "seal", "header_image", "footer_image"})

# A hyphen ending a line, preceded by a letter and followed by a lowercase letter, is
# typesetting hyphenation rather than a real hyphen — rejoin it.
HYPHEN_BREAK = re.compile(rf"({LETTER})-[ \t]*\n[ \t]*([{LOWER}])")


# Bold type reads the short syllable carried to the next line as capitals (мел- / КО
# нарезанные), often in Latin look-alikes since this runs before their repair. A capital run
# of up to three letters counts as a carried syllable only between a lowercase fragment and a
# lowercase word, which spares abbreviations and a capitalised word opening a sentence.
CAPS_SYLLABLE_BREAK = re.compile(f"([{LOWER}])-[ \t]*\n[ \t]*([A-ZА-ЯЁ]{{1,3}})(?= [{LOWER}])")


def dehyphenate(text: str) -> str:
    text = CAPS_SYLLABLE_BREAK.sub(lambda m: m.group(1) + m.group(2).lower(), text)
    return HYPHEN_BREAK.sub(r"\1\2", text)


# The recognizer's dictionary carries Latin letters, and on stretched or stylised words it
# picks them for the Cyrillic they resemble (sveжego, расtiтельного, coyca). A token that
# already has Cyrillic in it is Russian, so its Latin letters are misreads. A token written
# wholly in Latin is repaired only when every letter has a Cyrillic twin, which spares e-mail.
# The display font draws л as a caret, so ^ reads as л in a token being repaired.
LATIN_TO_CYRILLIC = {
    "a": "а", "c": "с", "e": "е", "g": "г", "i": "и", "k": "к", "m": "м", "o": "о",
    "p": "р", "s": "с", "t": "т", "u": "и", "v": "в", "x": "х", "y": "у",
    "A": "А", "B": "В", "C": "С", "E": "Е", "H": "Н", "K": "К", "M": "М", "O": "О",
    "P": "Р", "T": "Т", "X": "Х", "Y": "У",
    "^": "л",
}  # fmt: skip

# Latin l has no look-alike among Cyrillic capitals, but inside a Cyrillic word it is the
# rounded foot of л (меl-). A wholly Latin token with an l is left alone.
LATIN_IN_CYRILLIC_ONLY = {"l": "л"}

LATIN_OR_CARET = re.compile(r"[A-Za-z^]")
HAS_CYRILLIC = re.compile(f"[{CYRILLIC}]")


def _repair_token(match: re.Match[str]) -> str:
    token = match.group(0)
    marks = LATIN_OR_CARET.findall(token)
    if not any(ch != "^" for ch in marks):
        return token
    has_cyrillic = bool(HAS_CYRILLIC.search(token))
    if not has_cyrillic and not all(ch in LATIN_TO_CYRILLIC for ch in marks):
        return token

    def swap(m: re.Match[str]) -> str:
        ch = m.group(0)
        if ch in LATIN_TO_CYRILLIC:
            return LATIN_TO_CYRILLIC[ch]
        return LATIN_IN_CYRILLIC_ONLY.get(ch, ch) if has_cyrillic else ch

    return LATIN_OR_CARET.sub(swap, token)


def repair_lookalikes(text: str) -> str:
    return re.sub(r"\S+", _repair_token, text)


# Bold type with a tall x-height reads as capitals, and the recognizer sometimes flips only
# some letters of a word (луКовицы, миН). A capital after a lowercase letter inside one word
# is never Russian spelling, so the word is lowercased after its first letter.
def _repair_word_case(match: re.Match[str]) -> str:
    word = match.group(0)
    flipped = any(a.islower() and b.isupper() for a, b in zip(word, word[1:]))
    return word[0] + word[1:].lower() if flipped else word


def repair_case(text: str) -> str:
    return re.sub(f"[{CYRILLIC}]+", _repair_word_case, text)


def repair_dashes(text: str) -> str:
    return re.sub(r"_{2,}", "—", text)


# A bold face reads small words as capitals too: С, И in the middle of a sentence and МИН
# after a number. A one-letter capital counts only after a lowercase word or a comma and
# before a lowercase word, which spares initials (И. С. Митянина) and a sentence-opening В.
STRAY_LETTER = re.compile(f"(?<=[{LOWER},;] )[АВИКОСУЯ](?= [{LOWER}])")
CAPITAL_UNIT = re.compile(rf"(?:(?<=[0-9])|(?<=[0-9]\s))(?:МИН|ЧАС|ШТ|КГ|МЛ|Г|Л)(?!{LETTER})")


def repair_stray_capitals(text: str) -> str:
    text = STRAY_LETTER.sub(lambda m: m.group(0).lower(), text)
    return CAPITAL_UNIT.sub(lambda m: m.group(0).lower(), text)


def _repair_text(text: str) -> str:
    return repair_stray_capitals(repair_dashes(repair_case(repair_lookalikes(text))))


ENDS_WITH_HYPHEN = re.compile(rf"{LETTER}-$")
STARTS_LOWER = re.compile(f"^[{LOWER}]")


def _continues(last_line: str, next_line: str) -> bool:
    if not ENDS_WITH_HYPHEN.search(last_line):
        return False
    return bool(STARTS_LOWER.match(next_line) or CAPS_SYLLABLE_BREAK.search(f"{last_line}\n{next_line}"))


# A word broken at the foot of one column carries on at the top of the next block, which the
# layout makes a paragraph of its own. Same tests as dehyphenate uses within a block.
def _merge_split_words(paragraphs: list[list[str]]) -> list[list[str]]:
    merged: list[list[str]] = []
    for paragraph in paragraphs:
        if merged and _continues(merged[-1][-1], paragraph[0]):
            merged[-1].extend(paragraph)
        else:
            merged.append(list(paragraph))
    return merged


def join_paragraphs(paragraphs: list[list[str]]) -> str:
    cleaned = [[line.strip() for line in p if line.strip()] for p in paragraphs]
    merged = _merge_split_words([p for p in cleaned if p])
    return "\n\n".join(_repair_text(dehyphenate("\n".join(p)).replace("\n", " ")) for p in merged).strip()


def kept_lines(block: Block) -> list[str]:
    if block.label in EXCLUDED_LABELS:
        return []
    return [line.text.strip() for line in block.lines if line.score >= MIN_SCORE and line.text.strip()]


def assemble_text(blocks: list[Block]) -> str:
    return join_paragraphs([kept_lines(b) for b in blocks])
