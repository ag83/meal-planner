"""Cleans OCR text of a recipe photo with Gemini and sorts its products against the existing tags."""

import re
from pathlib import Path
from typing import Protocol

from pydantic import BaseModel

from meal_ai.clean.gemini import Generator
from meal_ai.clean.rate_limit import RateLimiter
from meal_ai.ocr.result import OcrBlock

Block = OcrBlock

CLEAN_DIR = Path(__file__).parent
EXCLUDED_PATH = CLEAN_DIR / "excluded_products.txt"
PROMPT_CLEAN = (CLEAN_DIR / "prompt_clean.md").read_text(encoding="utf-8")
PROMPT_PRODUCTS = (CLEAN_DIR / "prompt_products.md").read_text(encoding="utf-8")
PROMPT_SYNONYMS = (CLEAN_DIR / "prompt_synonyms.md").read_text(encoding="utf-8")


class Product(BaseModel):
    name: str
    tag: str | None


class CleanResult(BaseModel):
    title: str
    text: str
    products: list[Product]


class SynonymMatch(BaseModel):
    name: str
    tag: str | None


class SynonymResult(BaseModel):
    matches: list[SynonymMatch]


class Cleaner(Protocol):
    def clean(
        self, text: str, blocks: list[Block] | None, ingredient_tags: list[str]
    ) -> CleanResult: ...

    def synonyms(self, names: list[str], ingredient_tags: list[str]) -> dict[str, str | None]: ...


def product_key(name: str) -> str:
    return " ".join(name.lower().replace("ё", "е").split())


def load_excluded(path: Path = EXCLUDED_PATH) -> frozenset[str]:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return frozenset(product_key(line) for line in lines if line and not line.startswith("#"))


def _tag_lines(ingredient_tags: list[str]) -> str:
    return "\n".join(f"- {label}" for label in ingredient_tags) or "(none)"


def build_clean_prompt(text: str, blocks: list[Block] | None, ingredient_tags: list[str]) -> str:
    parts = [f"## Existing ingredient tags\n{_tag_lines(ingredient_tags)}", f"## OCR text\n{text}"]
    if blocks:
        shown = []
        for number, block in enumerate(blocks, 1):
            x0, y0, x1, y1 = (f"{v:g}" for v in block.bbox)
            shown.append(f"[{number}] {block.label} bbox=({x0}, {y0}, {x1}, {y1})\n{block.text}")
        parts.append("## OCR blocks, in the order the OCR returned them\n" + "\n\n".join(shown))
    return "\n\n".join(parts)


def build_synonyms_prompt(names: list[str], ingredient_tags: list[str]) -> str:
    listed = "\n".join(f"- {name}" for name in names)
    return f"## Names to match\n{listed}\n\n## Tag labels\n{_tag_lines(ingredient_tags)}"


_HTML_TAG = re.compile(r"</?[A-Za-z][^>]*>")
_BOLD = re.compile(r"(\*\*|__)(.+?)\1")
_ITALIC = re.compile(r"(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])")
_HEADING = re.compile(r"^\s*#{1,6}\s*(\S.*)$")
_BULLET = re.compile(r"^\s*[•*·]\s+(.*)$")
_DASH_BULLET = re.compile(r"^\s*-\s+(.*)$")
_QUOTE = re.compile(r"^\s*>\s?")
_BLANK_RUN = re.compile(r"\n{3,}")


def tidy_markdown(text: str) -> str:
    """Keeps the allowed Markdown subset and rewrites anything else the model produced."""
    lines = []
    for line in text.splitlines():
        line = _HTML_TAG.sub("", line)
        line = _BOLD.sub(r"\2", line)
        line = _ITALIC.sub(r"\1", line)
        line = _QUOTE.sub("", line)
        if match := _HEADING.match(line):
            line = f"## {match.group(1).strip()}"
        elif match := _BULLET.match(line) or _DASH_BULLET.match(line):
            line = f"- {match.group(1).strip()}"
        lines.append(line.rstrip())
    return _BLANK_RUN.sub("\n\n", "\n".join(lines)).strip()


class GeminiCleaner:
    def __init__(self, generator: Generator, limiter: RateLimiter, excluded: frozenset[str]) -> None:
        self.generator = generator
        self.limiter = limiter
        self.excluded = excluded

    def clean(
        self, text: str, blocks: list[Block] | None, ingredient_tags: list[str]
    ) -> CleanResult:
        system = f"{PROMPT_CLEAN}\n\n{PROMPT_PRODUCTS}"
        prompt = build_clean_prompt(text, blocks, ingredient_tags)
        raw = self.limiter.call(lambda: self.generator.generate(system, prompt, CleanResult))
        return CleanResult(
            title=raw.title.strip(),
            text=tidy_markdown(raw.text),
            products=self._keep_products(raw.products),
        )

    def _keep_products(self, products: list[Product]) -> list[Product]:
        kept: dict[str, Product] = {}
        for product in products:
            name = " ".join(product.name.split())
            key = product_key(name)
            if key and key not in self.excluded and key not in kept:
                kept[key] = Product(name=name, tag=product.tag)
        return list(kept.values())

    def synonyms(self, names: list[str], ingredient_tags: list[str]) -> dict[str, str | None]:
        if not names:
            return {}
        prompt = build_synonyms_prompt(names, ingredient_tags)
        reply = self.limiter.call(
            lambda: self.generator.generate(PROMPT_SYNONYMS, prompt, SynonymResult)
        )
        labels = {product_key(label): label for label in ingredient_tags}
        answers = {product_key(m.name): m.tag for m in reply.matches}
        result: dict[str, str | None] = {}
        for name in names:
            answer = answers.get(product_key(name))
            result[name] = labels.get(product_key(answer)) if answer else None
        return result
