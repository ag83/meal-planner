import json
import os
import subprocess
import sys
from pathlib import Path

from meal_ai.clean.gemini import GeminiError
from meal_ai.clean.pipeline import CleanResult
from meal_ai.evals.run import load_cases, run
from meal_ai.fake_cleaner import FakeCleaner


def make_case(
    root: Path, case_id: str, *, status: str = "done", split: str = "dev", blocks: bool = False
) -> None:
    folder = root / case_id
    folder.mkdir(parents=True)
    (folder / "raw.txt").write_text("Суп\n300 г свинины", encoding="utf-8")
    (folder / "expected.md").write_text("300 г свинины", encoding="utf-8")
    meta = {"status": status, "split": split, "title": "Суп", "products": ["Свинина"], "names": []}
    (folder / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    if blocks:
        (folder / "blocks.json").write_text(
            json.dumps([{"label": "text", "text": "Суп", "bbox": [0, 0, 1, 1]}]), encoding="utf-8"
        )


def test_load_cases_reads_done_cases_only(tmp_path: Path) -> None:
    make_case(tmp_path, "a")
    make_case(tmp_path, "b", status="todo")
    make_case(tmp_path, "c", split="holdout")

    assert [c.id for c in load_cases(tmp_path, "dev")] == ["a"]
    assert [c.id for c in load_cases(tmp_path, "holdout")] == ["c"]
    assert [c.id for c in load_cases(tmp_path, "all")] == ["a", "c"]


def test_load_cases_without_blocks(tmp_path: Path) -> None:
    make_case(tmp_path, "a")
    make_case(tmp_path, "b", blocks=True)

    a, b = load_cases(tmp_path, "all")

    assert a.blocks is None
    assert b.blocks is not None and b.blocks[0].label == "text"
    assert a.expected == "300 г свинины" and a.products == ["Свинина"]


def test_run_writes_cases_and_summary(tmp_path: Path) -> None:
    cases = tmp_path / "cases"
    make_case(cases, "a")
    make_case(cases, "b")

    folder = run(cases, tmp_path / "out", FakeCleaner(), ["Свинина"], "all", "fake")

    assert sorted(p.name for p in folder.iterdir()) == ["a.json", "b.json", "summary.json"]
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    assert summary["cases"] == 2 and summary["errors"] == 0
    assert summary["product_recall"] == 1.0
    assert folder.name.endswith("-fake")


def test_run_records_cleaner_errors(tmp_path: Path) -> None:
    class Failing(FakeCleaner):
        def clean(self, text, blocks, ingredient_tags) -> CleanResult:
            if text.startswith("FAIL"):
                raise GeminiError("boom")
            return super().clean(text, blocks, ingredient_tags)

    cases = tmp_path / "cases"
    make_case(cases, "a")
    make_case(cases, "b")
    (cases / "b" / "raw.txt").write_text("FAIL", encoding="utf-8")

    folder = run(cases, tmp_path / "out", Failing(), [], "all", "fake")

    assert json.loads((folder / "b.json").read_text(encoding="utf-8"))["error"] == "boom"
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    assert summary["errors"] == 1 and summary["cases"] == 2


def test_cli_exits_2_without_cleaner(tmp_path: Path) -> None:
    make_case(tmp_path / "cases", "a")
    env = {**os.environ, "GEMINI_API_KEY": "", "MEAL_AI_GEMINI_MODEL": "", "MEAL_AI_GEMINI_RPM": ""}
    env.pop("MEAL_AI_CLEANER", None)

    done = subprocess.run(
        [sys.executable, "-m", "meal_ai.evals.run", str(tmp_path / "cases")],
        env=env,
        capture_output=True,
        text=True,
    )

    assert done.returncode == 2
    assert "Gemini is not configured" in done.stdout + done.stderr
