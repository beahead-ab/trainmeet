"""Byt träff in integration tests. Each deliberate choice starts from a fresh Nu (H82)."""

from fastapi.testclient import TestClient
from httpx import Response


def start_meet(
    hub: TestClient, *, meet: str = "provbanan", version: int = 1, **options: str
) -> Response:
    now = hub.get("/api/drift/1/now")
    assert now.status_code in (200, 404), now.text
    expected = now.json()["run_key"] if now.is_success else None
    response: Response = hub.post(
        "/api/drift/1/start",
        json={"meet": meet, "version": version, "expected_run": expected, **options},
    )
    return response
