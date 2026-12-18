"""Runs the cleaner over hand-cleaned cases and scores each one. By hand only: it calls Gemini."""

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from dotenv import load_dotenv

from meal_ai.clean.pipeline import Block, Cleaner
from meal_ai.evals.scoring import score


@dataclass
class Case:
    id: str
    raw: str
    blocks: list[Block] | None
    expected: str
    title: str
    products: list[str]
    names: list[str]
    split: str


def load_cases(root: Path, split: str) -> list[Case]:
    cases = []
    for folder in sorted(p for p in root.iterdir() if (p / "meta.json").is_file()):
        meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
        if meta["status"] != "done" or split not in ("all", meta["split"]):
            continue
        blocks_file = folder / "blocks.json"
        blocks = (
            [Block(**b) for b in json.loads(blocks_file.read_text(encoding="utf-8"))]
            if blocks_file.is_file()
            else None
        )
        cases.append(
            Case(
                id=folder.name,
                raw=(folder / "raw.txt").read_text(encoding="utf-8"),
                blocks=blocks,
                expected=(folder / "expected.md").read_text(encoding="utf-8").strip(),
                title=meta["title"],
                products=meta["products"],
                names=meta["names"],
                split=meta["split"],
            )
        )
    return cases


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def summarise(scores: list[dict], errors: int, total: int, model: str, split: str) -> dict:
    return {
        "model": model,
        "split": split,
        "cases": total,
        "errors": errors,
        "title_accuracy": mean([float(s["title_match"]) for s in scores]),
        "product_precision": mean([s["products"]["precision"] for s in scores]),
        "product_recall": mean([s["products"]["recall"] for s in scores]),
        "numbers_missing": sum(len(s["numbers"]["missing"]) for s in scores),
        "numbers_added": sum(len(s["numbers"]["added"]) for s in scores),
        "latin_words": sum(len(s["latin_words"]) for s in scores),
        "names_left": sum(len(s["names_left"]) for s in scores),
        "similarity": mean([s["similarity"] for s in scores]),
    }


def run(
    root: Path, out: Path, cleaner: Cleaner, ingredient_tags: list[str], split: str, model: str
) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder = out / f"{stamp}-{re.sub(r'[^\w.-]', '_', model)}"
    folder.mkdir(parents=True)
    cases = load_cases(root, split)
    scores, errors = [], 0
    for case in cases:
        try:
            result = cleaner.clean(case.raw, case.blocks, ingredient_tags)
        except Exception as exc:  # noqa: BLE001 — one failing case must not end the run
            errors += 1
            write_json(folder / f"{case.id}.json", {"id": case.id, "error": str(exc)})
            continue
        case_score = score(case, result)
        scores.append(case_score)
        write_json(
            folder / f"{case.id}.json",
            {
                "id": case.id,
                "title": result.title,
                "text": result.text,
                "products": [p.model_dump() for p in result.products],
                "scores": case_score,
            },
        )
    write_json(folder / "summary.json", summarise(scores, errors, len(cases), model, split))
    return folder


def main(argv: list[str]) -> int:
    from meal_ai.__main__ import MODEL, REPO_ROOT, load_cleaner

    parser = argparse.ArgumentParser(prog="python -m meal_ai.evals.run")
    parser.add_argument("cases", type=Path)
    parser.add_argument("--split", choices=("dev", "holdout", "all"), default="dev")
    parser.add_argument("--tags", type=Path, help="one ingredient tag label per line")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args(argv)

    load_dotenv(REPO_ROOT / ".env", override=False)
    cleaner, message = load_cleaner()
    if cleaner is None:
        print(message, file=sys.stderr)
        return 2
    tags = args.tags.read_text(encoding="utf-8").splitlines() if args.tags else []
    model = "fake" if os.environ.get("MEAL_AI_CLEANER") == "fake" else os.environ[MODEL]
    folder = run(args.cases, args.out or args.cases / "runs", cleaner, tags, args.split, model)
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    for name, value in summary.items():
        print(f"{name}: {value}")
    print(f"run folder: {folder}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
