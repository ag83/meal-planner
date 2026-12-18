"""The shape of an OCR read as the service returns it; shared by /ocr and the eval tools."""

from pydantic import BaseModel

from meal_ai.ocr.assemble import Block, assemble_text, kept_lines


class OcrBlock(BaseModel):
    label: str
    text: str
    bbox: tuple[float, float, float, float]


class OcrResponse(BaseModel):
    text: str
    blocks: list[OcrBlock]


def ocr_result(blocks: list[Block]) -> OcrResponse:
    return OcrResponse(
        text=assemble_text(blocks),
        blocks=[
            OcrBlock(label=b.label, text="\n".join(lines), bbox=b.bbox)
            for b in blocks
            if (lines := kept_lines(b))
        ],
    )
