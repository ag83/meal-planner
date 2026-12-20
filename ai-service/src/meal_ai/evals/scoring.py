"""Scores a cleaning result against a hand-cleaned case. Pure functions: no Gemini, no files."""

import re
from collections import Counter
from difflib import SequenceMatcher
from typing import TYPE_CHECKING

from meal_ai.clean.pipeline import CleanResult, product_key

if TYPE_CHECKING:
    from meal_ai.evals.run import Case

_NUMBER = re.compile(r"\d+(?:[.,]\d+)?|[½¼¾⅓⅔]")
_WORD = re.compile(r"\w+")
_LATIN = re.compile(r"[A-Za-z]")
_CYRILLIC = re.compile(r"[А-Яа-яЁё]")


def title_match(expected: str, got: str) -> bool:
    return product_key(expected) == product_key(got)


def product_scores(expected: list[str], got: list[str]) -> dict:
    wanted = {product_key(name): name for name in expected}
    found = {product_key(name): name for name in got}
    hits = wanted.keys() & found.keys()
    return {
        "precision": len(hits) / len(found) if found else 1.0,
        "recall": len(hits) / len(wanted) if wanted else 1.0,
        "missing": [wanted[key] for key in wanted if key not in found],
        "extra": [found[key] for key in found if key not in wanted],
    }


def numbers_kept(expected: str, got: str) -> dict:
    wanted, found = Counter(_NUMBER.findall(expected)), Counter(_NUMBER.findall(got))
    return {
        "missing": sorted((wanted - found).elements()),
        "added": sorted((found - wanted).elements()),
    }


def latin_in_cyrillic(text: str) -> list[str]:
    return [w for w in _WORD.findall(text) if _LATIN.search(w) and _CYRILLIC.search(w)]


def names_left(text: str, names: list[str]) -> list[str]:
    haystack = product_key(text)
    return [name for name in names if product_key(name) in haystack]


def similarity(expected: str, got: str) -> float:
    if not expected and not got:
        return 1.0
    return SequenceMatcher(None, expected, got).ratio()


def score(case: "Case", result: CleanResult) -> dict:
    return {
        "title_match": title_match(case.title, result.title),
        "products": product_scores(case.products, [p.name for p in result.products]),
        "numbers": numbers_kept(case.expected, result.text),
        "latin_words": latin_in_cyrillic(result.text),
        "names_left": names_left(f"{result.title}\n{result.text}", case.names),
        "similarity": similarity(case.expected, result.text),
    }
