from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from meal_ai.app import create_app
from meal_ai.clean.gemini import GeminiError
from meal_ai.clean.pipeline import CleanResult, Product
from meal_ai.fake_engine import FakeEngine
from meal_ai.ocr.assemble import Block, Line

AUTH = {"Authorization": "Bearer t"}


class StubEngine:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.seen: list[bytes] = []

    def read(self, image: bytes) -> list[Block]:
        self.seen.append(image)
        if self.error:
            raise self.error
        return [
            Block("doc_title", (Line("Суп", 0.9),), (0, 0, 10, 10)),
            Block("image", (Line("подпись", 0.9),), (0, 10, 10, 20)),
            Block("text", (Line("вода", 0.9), Line("соль", 0.9)), (0, 20, 10, 30)),
        ]


def client(engine=None) -> TestClient:
    return TestClient(create_app(engine or FakeEngine(), "t"))


@pytest.fixture
def photo(tmp_path: Path) -> Path:
    path = tmp_path / "photo.png"
    path.write_bytes(b"image-bytes")
    return path


def test_health_requires_token() -> None:
    assert client().get("/health").status_code == 401
    response = client().get("/health", headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ocr_wrong_token_401(photo: Path) -> None:
    response = client().post("/ocr", json={"path": str(photo)}, headers={"Authorization": "Bearer x"})
    assert response.status_code == 401
    assert response.json() == {"error": "unauthorized"}


def test_ocr_returns_text_and_blocks(photo: Path) -> None:
    response = client(StubEngine()).post("/ocr", json={"path": str(photo)}, headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {
        "text": "Суп\n\nвода соль",
        "blocks": [
            {"label": "doc_title", "text": "Суп", "bbox": [0, 0, 10, 10]},
            {"label": "text", "text": "вода\nсоль", "bbox": [0, 20, 10, 30]},
        ],
    }


def test_ocr_missing_file_returns_400(tmp_path: Path) -> None:
    response = client().post("/ocr", json={"path": str(tmp_path / "nope.png")}, headers=AUTH)
    assert response.status_code == 400
    assert response.json()["error"].startswith("cannot read image: ")


def test_ocr_undecodable_image_returns_400(photo: Path) -> None:
    engine = StubEngine(ValueError("cannot decode image"))
    response = client(engine).post("/ocr", json={"path": str(photo)}, headers=AUTH)
    assert response.status_code == 400
    assert response.json() == {"error": "cannot read image: cannot decode image"}


def test_ocr_engine_failure_returns_500(photo: Path) -> None:
    response = client(StubEngine(RuntimeError("boom"))).post("/ocr", json={"path": str(photo)}, headers=AUTH)
    assert response.status_code == 500
    assert response.json() == {"error": "boom"}


def test_ocr_bad_body_returns_400() -> None:
    response = client().post("/ocr", json={"file": 1}, headers=AUTH)
    assert response.status_code == 400
    assert "error" in response.json()


def test_ocr_reads_path_with_cyrillic_folder(tmp_path: Path) -> None:
    folder = tmp_path / "Андрей"
    folder.mkdir()
    path = folder / "фото.png"
    path.write_bytes(b"cyrillic-bytes")
    engine = StubEngine()
    response = client(engine).post("/ocr", json={"path": str(path)}, headers=AUTH)
    assert response.status_code == 200
    assert engine.seen == [b"cyrillic-bytes"]


class StubCleaner:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.clean_calls: list[tuple] = []
        self.synonym_calls: list[tuple] = []

    def clean(self, text, blocks, ingredient_tags):
        self.clean_calls.append((text, blocks, ingredient_tags))
        if self.error:
            raise self.error
        return CleanResult(
            title="Суп", text="## Ингредиенты\n- 2 томата", products=[Product(name="Помидор", tag="Помидор")]
        )

    def synonyms(self, names, ingredient_tags):
        self.synonym_calls.append((names, ingredient_tags))
        if self.error:
            raise self.error
        return {name: "Помидор" if name == "Томаты" else None for name in names}


def cleaning_client(cleaner: StubCleaner) -> TestClient:
    return TestClient(create_app(FakeEngine(), "t", cleaner))


def test_clean_returns_result() -> None:
    cleaner = StubCleaner()
    response = cleaning_client(cleaner).post(
        "/clean", json={"text": "сырой", "ingredient_tags": ["Помидор"]}, headers=AUTH
    )

    assert response.status_code == 200
    assert response.json() == {
        "title": "Суп",
        "text": "## Ингредиенты\n- 2 томата",
        "products": [{"name": "Помидор", "tag": "Помидор"}],
    }
    assert cleaner.clean_calls == [("сырой", None, ["Помидор"])]


def test_clean_passes_blocks_and_tags() -> None:
    cleaner = StubCleaner()
    blocks = [{"label": "text", "text": "вода", "bbox": [0, 1, 2, 3]}]

    cleaning_client(cleaner).post(
        "/clean", json={"text": "t", "blocks": blocks, "ingredient_tags": ["A", "B"]}, headers=AUTH
    )

    text, got_blocks, tags = cleaner.clean_calls[0]
    assert [(b.label, b.text, b.bbox) for b in got_blocks] == [("text", "вода", (0, 1, 2, 3))]
    assert tags == ["A", "B"]


def test_clean_requires_token() -> None:
    response = cleaning_client(StubCleaner()).post("/clean", json={"text": "t", "ingredient_tags": []})

    assert response.status_code == 401


def test_clean_rejects_an_invalid_body() -> None:
    response = cleaning_client(StubCleaner()).post("/clean", json={"text": "t"}, headers=AUTH)

    assert response.status_code == 400


def test_clean_gemini_error_returns_502_with_message() -> None:
    cleaner = StubCleaner(GeminiError("Gemini daily limit reached"))

    response = cleaning_client(cleaner).post(
        "/clean", json={"text": "t", "ingredient_tags": []}, headers=AUTH
    )

    assert response.status_code == 502
    assert response.json() == {"error": "Gemini daily limit reached"}


def test_clean_unexpected_failure_returns_500() -> None:
    response = cleaning_client(StubCleaner(RuntimeError("boom"))).post(
        "/clean", json={"text": "t", "ingredient_tags": []}, headers=AUTH
    )

    assert response.status_code == 500
    assert response.json() == {"error": "boom"}


def test_clean_unconfigured_returns_503() -> None:
    app = create_app(FakeEngine(), "t", None, "Gemini is not configured: set GEMINI_API_KEY in .env")

    response = TestClient(app).post("/clean", json={"text": "t", "ingredient_tags": []}, headers=AUTH)

    assert response.status_code == 503
    assert response.json() == {"error": "Gemini is not configured: set GEMINI_API_KEY in .env"}


def test_synonyms_returns_matches() -> None:
    cleaner = StubCleaner()

    response = cleaning_client(cleaner).post(
        "/synonyms", json={"names": ["Томаты", "Тыква"], "ingredient_tags": ["Помидор"]}, headers=AUTH
    )

    assert response.status_code == 200
    assert response.json() == {"matches": {"Томаты": "Помидор", "Тыква": None}}
    assert cleaner.synonym_calls == [(["Томаты", "Тыква"], ["Помидор"])]


def test_synonyms_gemini_error_returns_502() -> None:
    response = cleaning_client(StubCleaner(GeminiError("down"))).post(
        "/synonyms", json={"names": ["a"], "ingredient_tags": []}, headers=AUTH
    )

    assert response.status_code == 502
    assert response.json() == {"error": "down"}


def test_synonyms_unconfigured_returns_503() -> None:
    response = client().post("/synonyms", json={"names": ["a"], "ingredient_tags": []}, headers=AUTH)

    assert response.status_code == 503
    assert response.json() == {"error": "Gemini is not configured"}
