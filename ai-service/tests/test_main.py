import os
import subprocess
import threading
import time
import sys

import httpx
import pytest


def start(**env: str) -> subprocess.Popen[bytes]:
    inherited = {k: v for k, v in os.environ.items() if k != "MEAL_AI_TOKEN"}
    full = {**inherited, "MEAL_AI_ENGINE": "fake", **env}
    return subprocess.Popen(
        [sys.executable, "-m", "meal_ai"],
        env=full,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


@pytest.fixture
def service():
    proc = start(MEAL_AI_TOKEN="t")
    yield proc
    if proc.poll() is None:
        proc.kill()
        proc.wait()


def ready_port(proc: subprocess.Popen[bytes]) -> int:
    assert proc.stdout
    line = proc.stdout.readline().decode().strip()
    name, port = line.split(" ")
    assert name == "MEAL_AI_READY"
    return int(port)


def test_prints_ready_line_and_serves(service: subprocess.Popen[bytes]) -> None:
    port = ready_port(service)
    response = httpx.get(f"http://127.0.0.1:{port}/health", headers={"Authorization": "Bearer t"})
    assert response.status_code == 200


def test_exits_when_stdin_closes(service: subprocess.Popen[bytes]) -> None:
    ready_port(service)
    assert service.stdin
    service.stdin.close()
    assert service.wait(timeout=10) == 0


def test_missing_token_exits_2() -> None:
    proc = start()
    assert proc.wait(timeout=30) == 2


def test_exits_promptly_when_stdin_closes_during_a_request() -> None:
    proc = start(MEAL_AI_TOKEN="t", MEAL_AI_FAKE_DELAY="30")
    try:
        port = ready_port(proc)
        request = threading.Thread(
            target=lambda: httpx.post(
                f"http://127.0.0.1:{port}/ocr",
                json={"path": __file__},
                headers={"Authorization": "Bearer t"},
                timeout=60,
            ),
            daemon=True,
        )
        request.start()
        time.sleep(0.5)
        assert proc.stdin
        proc.stdin.close()
        proc.wait(timeout=3)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


GEMINI_VARS = ("GEMINI_API_KEY", "MEAL_AI_GEMINI_MODEL", "MEAL_AI_GEMINI_RPM", "MEAL_AI_CLEANER")


def test_ocr_works_without_gemini_settings() -> None:
    # Empty values count as missing, and an existing variable wins over the repo's real .env.
    proc = start(MEAL_AI_TOKEN="t", **{name: "" for name in GEMINI_VARS})
    try:
        port = ready_port(proc)
        headers = {"Authorization": "Bearer t"}
        assert httpx.get(f"http://127.0.0.1:{port}/health", headers=headers).status_code == 200
        response = httpx.post(
            f"http://127.0.0.1:{port}/clean", json={"text": "t", "ingredient_tags": []}, headers=headers
        )
        assert response.status_code == 503
        assert response.json() == {
            "error": "Gemini is not configured: set GEMINI_API_KEY, MEAL_AI_GEMINI_MODEL, MEAL_AI_GEMINI_RPM in .env"
        }
    finally:
        proc.kill()
        proc.wait()


def test_fake_cleaner_selected_by_env() -> None:
    proc = start(MEAL_AI_TOKEN="t", MEAL_AI_CLEANER="fake")
    try:
        port = ready_port(proc)
        response = httpx.post(
            f"http://127.0.0.1:{port}/clean",
            json={"text": "Суп\nвода", "ingredient_tags": []},
            headers={"Authorization": "Bearer t"},
        )
        assert response.status_code == 200
        assert response.json()["title"] == "Суп"
    finally:
        proc.kill()
        proc.wait()


def test_load_cleaner_names_missing_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    from meal_ai.__main__ import load_cleaner
    from meal_ai.clean.pipeline import GeminiCleaner

    for name in GEMINI_VARS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "k")
    assert load_cleaner() == (
        None,
        "Gemini is not configured: set MEAL_AI_GEMINI_MODEL, MEAL_AI_GEMINI_RPM in .env",
    )

    monkeypatch.setenv("MEAL_AI_GEMINI_MODEL", "m")
    monkeypatch.setenv("MEAL_AI_GEMINI_RPM", "abc")
    assert load_cleaner() == (None, "Gemini is not configured: set MEAL_AI_GEMINI_RPM in .env")

    monkeypatch.setenv("MEAL_AI_GEMINI_RPM", "0")
    assert load_cleaner()[0] is None

    monkeypatch.setenv("MEAL_AI_GEMINI_RPM", "10")
    cleaner, message = load_cleaner()
    assert isinstance(cleaner, GeminiCleaner)
    assert message == ""


def test_load_cleaner_returns_the_fake_when_asked(monkeypatch: pytest.MonkeyPatch) -> None:
    from meal_ai.__main__ import load_cleaner
    from meal_ai.fake_cleaner import FakeCleaner

    monkeypatch.setenv("MEAL_AI_CLEANER", "fake")
    cleaner, message = load_cleaner()
    assert isinstance(cleaner, FakeCleaner)
    assert message == ""
