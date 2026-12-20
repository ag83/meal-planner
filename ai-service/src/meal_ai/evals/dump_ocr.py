"""Writes our real OCR output for a folder of photos, one case folder per photo, for hand-cleaning."""

import json
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from meal_ai.ocr.result import OcrResponse, ocr_result

PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
META = {"status": "todo", "split": "dev", "title": "", "products": [], "names": [], "notes": ""}


@dataclass
class DumpReport:
    written: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def dump(photos: Path, cases: Path, read: Callable[[bytes], OcrResponse]) -> DumpReport:
    report = DumpReport()
    for photo in sorted(photos.iterdir()):
        if not photo.is_file() or photo.suffix.lower() not in PHOTO_SUFFIXES:
            continue
        case_id = photo.stem
        folder = cases / case_id
        if folder.exists():
            report.skipped.append(f"{case_id}: case already exists")
            continue
        try:
            result = read(photo.read_bytes())
        except (OSError, ValueError) as exc:
            report.skipped.append(f"{case_id}: {exc}")
            continue
        folder.mkdir(parents=True)
        (folder / "raw.txt").write_text(result.text, encoding="utf-8")
        (folder / "expected.md").write_text(result.text, encoding="utf-8")
        (folder / "source.txt").write_text(photo.name, encoding="utf-8")
        write_json(folder / "blocks.json", [b.model_dump(mode="json") for b in result.blocks])
        write_json(folder / "meta.json", META)
        report.written.append(case_id)
    return report


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m meal_ai.evals.dump_ocr PHOTOS_DIR CASES_DIR", file=sys.stderr)
        return 2
    photos, cases = Path(argv[0]), Path(argv[1])
    if not photos.is_dir():
        print(f"not a folder: {photos}", file=sys.stderr)
        return 1
    from meal_ai.__main__ import load_engine

    engine = load_engine()
    report = dump(photos, cases, lambda image: ocr_result(engine.read(image)))
    for case_id in report.written:
        print(f"{case_id}: written")
    for entry in report.skipped:
        print(f"skipped: {entry}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
