"""Download the OCR models once, so the service can run offline.

Run: uv run python -m meal_ai.fetch_models
"""

import shutil
import sys
from pathlib import Path

from meal_ai.ocr.engine import DEFAULT_MODELS_DIR, MODEL_NAMES, build_pipeline


def fetch(target: Path) -> None:
    from paddlex.utils.cache import CACHE_DIR

    if all((target / name).is_dir() for name in MODEL_NAMES.values()):
        print(f"models already in {target}")
        return
    # Building the pipeline by model name makes PaddleX download any it lacks into its cache.
    build_pipeline(None)
    for name in MODEL_NAMES.values():
        source = Path(CACHE_DIR) / "official_models" / name
        shutil.copytree(source, target / name, dirs_exist_ok=True)
        print(f"{name} -> {target / name}")


if __name__ == "__main__":
    fetch(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_MODELS_DIR)
