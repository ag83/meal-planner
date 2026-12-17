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
