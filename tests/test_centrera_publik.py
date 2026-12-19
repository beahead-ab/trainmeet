"""Publik version, uppstart och tryckta taggar måste stämma samtidigt."""

import json
from http.client import HTTPResponse
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.request import HTTPSHandler, Request

import pytest

from deploy.centrera import publik

REV = "a" * 40


@pytest.mark.parametrize("status", [200, 302, 307, 503])
def test_proxy_keeps_first_response(monkeypatch: pytest.MonkeyPatch, status: int) -> None:
    monkeypatch.setenv("https_proxy", "http://proxy.example:3128")
    monkeypatch.setenv("no_proxy", "localhost")
    response = MagicMock(spec=HTTPResponse)
    response.__enter__.return_value = response
    response.status = response.code = status
    response.getheader.return_value = "https://other.example/"
    response.read.return_value = b"ok"
    with patch.object(HTTPSHandler, "https_open", return_value=response) as send:
        assert publik.get("hub.trainmeet.se", "/healthz") == (
            status,
            "https://other.example/",
            b"ok",
        )
    send.assert_called_once()
    request: Request = send.call_args.args[0]
    assert request.host == "proxy.example:3128"
    assert request.full_url == "https://hub.trainmeet.se/healthz"
    assert request.get_header("Cache-control") == "no-cache"
    response.read.assert_called_once_with(publik.LIMIT + 1)
    response.__exit__.assert_called_once()


def test_large_response_is_an_error() -> None:
    with patch.object(HTTPSHandler, "https_open") as send:
        response = send.return_value
        response.__enter__.return_value = response
        response.read.return_value = b"x" * (publik.LIMIT + 1)
        with pytest.raises(ValueError, match="För stort svar"):
            publik.get("hub.trainmeet.se", "/api/version")
        response.__exit__.assert_called_once()


@pytest.mark.parametrize(
    "fault", ["", "mixed", "malformed", "bad-status", "login", "lost-query", "tkl", "timeout"]
)
def test_release(monkeypatch: pytest.MonkeyPatch, fault: str) -> None:
    def get(host: str, path: str) -> tuple[int, str, bytes]:
        if host == "trainmeet.app":
            assert path == publik.TAG
            tag = path.split("?")[0] if fault == "lost-query" else path
            return 302, "https://catalog.trainmeet.se" + tag, b""
        assert host in {service + ".trainmeet.se" for service in publik.APPS}
        if path == "/healthz":
            if host == "tkl.trainmeet.se":
                return 200, "", b'{"status":"ok"}' if fault != "tkl" else b'{"status":"bad"}'
            if fault == "timeout":
                raise TimeoutError
            return (503 if fault == "bad-status" else 200), "", b"ok\n"
        assert path == "/api/version"
        if fault == "malformed":
            return 200, "", b'["ok"]'
        sha = "b" * 40 if fault == "mixed" and host == "pi.trainmeet.se" else REV
        return (302 if fault == "login" else 200), "", json.dumps({"commit": sha}).encode()

    monkeypatch.setattr(publik, "get", get)
    assert publik.verify(REV) == (not fault)


def test_refuse_abbreviated_revision() -> None:
    with pytest.raises(ValueError):
        publik.verify(REV[:12])


def test_public_workflow_needs_no_deployment_credentials() -> None:
    folder = Path(__file__).resolve().parents[1] / ".github/workflows"
    workflow = (folder / "centrera-kontroll.yml").read_text()
    assert "contents: read" in workflow and "persist-credentials: false" in workflow
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "git merge-base --is-ancestor" in workflow
    assert "secrets." not in workflow and "pull_request_target" not in workflow
    assert "TRAINMEET_CENTRERA_AUTO == 'true'" in workflow
