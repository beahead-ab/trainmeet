"""The browser test identifies an HTTP failure without exposing the request (#538)."""

import logging

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from cad.prov_webblasare import report_errors


def test_trial_reports_only_method_status_and_route(caplog: pytest.LogCaptureFixture) -> None:
    app = FastAPI()

    @app.post("/mobil/{code}")
    def conflict(code: str) -> None:
        raise HTTPException(409, f"avvisade {code}")

    @app.get("/ok")
    def ok() -> bool:
        return True

    with caplog.at_level(logging.WARNING), TestClient(report_errors(app)) as client:
        assert client.get("/ok").json() is True
        response = client.post(
            "/mobil/hemlig?key=privat", json={"name": "Karin"}, headers={"Cookie": "id=123"}
        )
        assert response.status_code == 409
        assert response.json() == {"detail": "avvisade hemlig"}
        assert client.get("/saknas/privat").status_code == 404
    assert caplog.messages == ["HTTP 409 POST /mobil/{code}", "HTTP 404 GET okänd sökväg"]
