"""An abandoned long poll must not keep reading or hold up a TKL shutdown (#770)."""

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.types import Message, Scope

from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_stallverk import with_model


async def disconnect(client: TestClient, path: str, after: int) -> None:
    request = client.build_request("GET", path, params={"after": after, "seconds": 25})
    scope: Scope = {
        "type": "http",
        "method": "GET",
        "path": path,
        "query_string": request.url.query,
        "headers": [(name.lower(), value) for name, value in request.headers.raw],
        "http_version": "1.1",
        "server": ("testserver", 80),
        "scheme": "http",
    }
    incoming = iter(["http.request", "http.disconnect"])
    sent = []

    async def receive() -> Message:
        return {"type": next(incoming, "http.disconnect")}

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            sent.append(message["status"])

    await asyncio.wait_for(client.app(scope, receive, send), timeout=3)
    assert sent == [200]
    assert next(incoming, None) is None


@pytest.mark.parametrize("deck", [False, True])
def test_a_closed_screen_releases_a_wait_before_its_deadline(tmp_path: Path, deck: bool) -> None:
    client = tkl(tmp_path)
    assert set_up(client).status_code == 201
    with_model(client)
    path = API + ("/deck/left" if deck else "/stallverk")
    if deck:
        assert client.post(path, json={"model": "15"}).is_success
    revision = client.get(path).json()["revision"]
    # An idle, connected client gets the same revision after the timeout.
    response = client.get(path + "/wait", params={"after": revision, "seconds": 0.05})
    assert response.json() == {"changed": False, "revision": revision}
    asyncio.run(disconnect(client, path + "/wait", revision))
    # Leaving one screen never changes the other screen's state.
    assert client.get(path).json()["revision"] == revision
