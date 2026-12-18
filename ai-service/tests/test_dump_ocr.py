import json
import os
import subprocess
import sys
from pathlib import Path

from meal_ai.evals.dump_ocr import dump
from meal_ai.ocr.result import OcrBlock, OcrResponse

STUB = OcrResponse(
    text="Суп\n- 2 томата",
    blocks=[OcrBlock(label="text", text="Суп", bbox=(0, 0, 1, 1))],
)


def read_stub(_: bytes) -> OcrResponse:
    return STUB


def photos_with(tmp_path: Path, *names: str) -> Path:
    photos = tmp_path / "photos"
    photos.mkdir()
    for name in names:
        (photos / name).write_bytes(b"x")
    return photos


def test_dump_writes_case_files(tmp_path: Path) -> None:
    photos = photos_with(tmp_path, "a.jpg", "b.png")
    cases = tmp_path / "cases"

    report = dump(photos, cases, read_stub)

    assert report.written == ["a", "b"]
    for case_id in ("a", "b"):
        folder = cases / case_id
        assert sorted(p.name for p in folder.iterdir()) == [
            "blocks.json",
            "expected.md",
            "meta.json",
            "raw.txt",
            "source.txt",
        ]
        assert (folder / "raw.txt").read_text(encoding="utf-8") == STUB.text
        assert (folder / "expected.md").read_text(encoding="utf-8") == STUB.text
        assert json.loads((folder / "meta.json").read_text(encoding="utf-8"))["status"] == "todo"
    assert json.loads((cases / "a" / "blocks.json").read_text(encoding="utf-8")) == [
        {"label": "text", "text": "Суп", "bbox": [0, 0, 1, 1]}
    ]
    assert (cases / "a" / "source.txt").read_text(encoding="utf-8") == "a.jpg"


def test_dump_ignores_other_files_and_subfolders(tmp_path: Path) -> None:
    photos = photos_with(tmp_path, "notes.txt")
    (photos / "sub").mkdir()
    (photos / "sub" / "c.jpg").write_bytes(b"x")

    report = dump(photos, tmp_path / "cases", read_stub)

    assert report.written == []
    assert not (tmp_path / "cases").exists() or list((tmp_path / "cases").iterdir()) == []


def test_dump_never_overwrites_an_existing_case(tmp_path: Path) -> None:
    photos = photos_with(tmp_path, "a.jpg")
    cases = tmp_path / "cases"
    (cases / "a").mkdir(parents=True)
    (cases / "a" / "expected.md").write_text("hand cleaned", encoding="utf-8")

    report = dump(photos, cases, read_stub)

    assert (cases / "a" / "expected.md").read_text(encoding="utf-8") == "hand cleaned"
    assert report.written == []
    assert [s.split(":")[0] for s in report.skipped] == ["a"]


def test_dump_skips_unreadable_photo(tmp_path: Path) -> None:
    photos = photos_with(tmp_path, "a.jpg", "b.png")

    def read(image: bytes) -> OcrResponse:
        if image == b"bad":
            raise ValueError("bad image")
        return STUB

    (photos / "b.png").write_bytes(b"bad")
    report = dump(photos, tmp_path / "cases", read)

    assert report.written == ["a"]
    assert report.skipped == ["b: bad image"]


def test_cli_with_fake_engine(tmp_path: Path) -> None:
    photos = photos_with(tmp_path, "a.png")
    cases = tmp_path / "cases"

    done = subprocess.run(
        [sys.executable, "-m", "meal_ai.evals.dump_ocr", str(photos), str(cases)],
        env={**os.environ, "MEAL_AI_ENGINE": "fake"},
        capture_output=True,
        text=True,
    )

    assert done.returncode == 0, done.stderr
    assert (cases / "a" / "raw.txt").exists()


def test_cli_exits_1_when_photos_folder_is_missing(tmp_path: Path) -> None:
    done = subprocess.run(
        [sys.executable, "-m", "meal_ai.evals.dump_ocr", str(tmp_path / "nope"), str(tmp_path / "c")],
        env={**os.environ, "MEAL_AI_ENGINE": "fake"},
        capture_output=True,
        text=True,
    )

    assert done.returncode == 1
