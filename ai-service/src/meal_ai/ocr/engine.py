"""Read a recipe photo with the official PaddleOCR layout pipeline."""

import os
import threading
from pathlib import Path
from typing import Any, Protocol

from meal_ai.ocr.assemble import MIN_SCORE, Block, Line

MODEL_NAMES: dict[str, str] = {
    "layout": "PP-DocLayout_plus-L",
    "det": "PP-OCRv5_server_det",
    "rec": "eslav_PP-OCRv5_mobile_rec",
}

DEFAULT_MODELS_DIR = Path(__file__).resolve().parents[3] / "models"

# Every stage the app does not use stays off: recipe photos are flat, upright pages, and the
# models for these stages are not shipped, so turning one on would try to download it.
PIPELINE_OPTIONS: dict[str, Any] = {
    "use_doc_orientation_classify": False,
    "use_doc_unwarping": False,
    "use_textline_orientation": False,
    "use_table_recognition": False,
    "use_formula_recognition": False,
    "use_seal_recognition": False,
    "use_chart_recognition": False,
    "use_region_detection": False,
}

# On smaller pages the ~16px gutter between columns bridged into one box per row and bold
# small words were misread; the ONNX pipeline needed the same floor. Scaling the page itself,
# rather than the detector's short-side limit, keeps the layout and recognizer on one scale.
MIN_LONG_SIDE = 1600


class OcrEngine(Protocol):
    def read(self, image: bytes) -> list[Block]: ...


class ModelsMissingError(Exception):
    pass


def build_pipeline(models_dir: Path | None) -> Any:
    # Without this flag PaddleX contacts its model hosts on import, even with local models.
    os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
    from paddleocr import PPStructureV3

    names = {
        "layout_detection_model_name": MODEL_NAMES["layout"],
        "text_detection_model_name": MODEL_NAMES["det"],
        "text_recognition_model_name": MODEL_NAMES["rec"],
    }
    dirs = (
        {
            "layout_detection_model_dir": str(models_dir / MODEL_NAMES["layout"]),
            "text_detection_model_dir": str(models_dir / MODEL_NAMES["det"]),
            "text_recognition_model_dir": str(models_dir / MODEL_NAMES["rec"]),
        }
        if models_dir
        else {}
    )
    return PPStructureV3(**names, **dirs, **PIPELINE_OPTIONS)


def _centre_inside(box: list[float], bbox: list[float]) -> bool:
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    return bbox[0] <= cx <= bbox[2] and bbox[1] <= cy <= bbox[3]


Piece = tuple[str, float, list[float]]


def rows_of(pieces: list[Piece]) -> list[Line]:
    """Group recognized pieces into printed rows, top to bottom, left to right.

    The detector can split one printed row into several boxes whose tops differ by a few
    pixels, and its own order is not reading order, so a piece joins the row it overlaps
    vertically by more than half its height. Unsure pieces are dropped first: a stray mark
    read at low confidence must not take the confident words of its row down with it.
    """
    rows: list[list[Piece]] = []
    confident = [p for p in pieces if p[1] >= MIN_SCORE and p[0].strip()]
    for piece in sorted(confident, key=lambda p: (p[2][1], p[2][0])):
        top, bottom = piece[2][1], piece[2][3]
        for row in rows:
            row_top = min(p[2][1] for p in row)
            row_bottom = max(p[2][3] for p in row)
            if min(bottom, row_bottom) - max(top, row_top) > (bottom - top) / 2:
                row.append(piece)
                break
        else:
            rows.append([piece])
    lines = []
    for row in rows:
        row.sort(key=lambda p: p[2][0])
        lines.append(Line(" ".join(p[0] for p in row), min(p[1] for p in row)))
    return lines


def blocks_from_result(res: dict[str, Any]) -> list[Block]:
    """Map PaddleX's parsed layout to blocks in reading order.

    `block_content` glues a block's lines together without a space, losing the line breaks
    de-hyphenation needs, so each block takes its lines and scores from the line-level OCR
    result instead: every piece whose centre falls inside the block, grouped into rows.
    """
    ocr = res["overall_ocr_res"]
    lines: list[Piece] = [
        (str(t), float(sc), [float(v) for v in box])
        for t, sc, box in zip(ocr["rec_texts"], ocr["rec_scores"], ocr["rec_boxes"])
    ]
    taken: set[int] = set()
    blocks: list[Block] = []
    for parsed in res["parsing_res_list"]:
        bbox = [float(v) for v in parsed["block_bbox"]]
        inside = [
            i for i, (_, _, box) in enumerate(lines) if i not in taken and _centre_inside(box, bbox)
        ]
        taken.update(inside)
        blocks.append(
            Block(
                label=parsed["block_label"],
                lines=tuple(rows_of([lines[i] for i in inside])),
                bbox=(bbox[0], bbox[1], bbox[2], bbox[3]),
            )
        )
    return blocks


class PaddleEngine:
    def __init__(self, models_dir: Path) -> None:
        missing = [name for name in MODEL_NAMES.values() if not (models_dir / name).is_dir()]
        if missing:
            raise ModelsMissingError(
                f"models not found in {models_dir}; run: uv run python -m meal_ai.fetch_models"
            )
        self._pipeline = build_pipeline(models_dir)
        # One pipeline object is not safe to call from two threads at once.
        self._lock = threading.Lock()

    def read(self, image: bytes) -> list[Block]:
        import cv2
        import numpy as np

        decoded = cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_COLOR)
        if decoded is None:
            raise ValueError("cannot decode image")
        long_side = max(decoded.shape[:2])
        if long_side < MIN_LONG_SIDE:
            scale = MIN_LONG_SIDE / long_side
            decoded = cv2.resize(decoded, None, fx=scale, fy=scale, interpolation=cv2.INTER_LANCZOS4)
        with self._lock:
            result = list(self._pipeline.predict(decoded))
        return blocks_from_result(result[0].json["res"])
