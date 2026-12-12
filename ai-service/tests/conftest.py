import pytest


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--record",
        action="store_true",
        help="write each fixture photo's OCR text to tests/fixtures/output/ (npm run ocr:record)",
    )
