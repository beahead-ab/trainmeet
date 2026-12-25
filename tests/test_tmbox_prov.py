"""Pi-provet ska underkänna en bild som firmware 0.9.3 inte kan visa (BOX-07)."""

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest

from deploy import tmbox_prov

EXAMPLE = Path(__file__).parents[1] / "contracts/examples/terminal16.frame-message.json"


def picture() -> dict[str, Any]:
    frame: dict[str, Any] = json.loads(EXAMPLE.read_text())["frame"]
    return frame


def test_strict_checks_the_raw_message_before_any_defaults() -> None:
    frame = picture()
    tmbox_prov.check_picture(frame, 2, 16)
    waiting = {**frame, "keys": {}, "waiting": True, "entry": None}
    tmbox_prov.check_picture(waiting, 2, 16)
    for bad in [
        {**frame, "profile": "server-16x2-pilot"},
        {**frame, "lines": ["A", "B"]},
        {**frame, "entry": None},
        {**waiting, "entry": frame["entry"]},
        {**frame, "rows": 2.0},
        {**frame, "lcd": {"cells": [[0] * 16]}},
    ]:
        with pytest.raises(ValueError):
            tmbox_prov.check_picture(bad, 2, 16)
    with pytest.raises(ValueError):
        tmbox_prov.check_picture(frame, 4, 20)
    for field in ("row", "column", "max_length"):
        incomplete = picture()
        del incomplete["entry"][field]
        with pytest.raises(ValueError):
            tmbox_prov.check_picture(incomplete, 2, 16)


@pytest.mark.parametrize("entry", [False, True])
def test_cells_and_custom_characters_also_on_the_entry_screen(entry: bool) -> None:
    frame = picture()
    lcd = (frame["entry"] if entry else frame)["lcd"]
    lcd["glyphs"] = [{"slot": 7, "rows": [31] * 8}]
    tmbox_prov.check_picture(frame, 2, 16)
    lcd["glyphs"][0]["rows"][-1] = 32
    with pytest.raises(ValueError, match="specialtecken"):
        tmbox_prov.check_picture(frame, 2, 16)
    lcd["glyphs"] = []
    for bad in (True, -1, 127, 2.0):
        lcd["cells"][-1][-1] = bad
        with pytest.raises(ValueError, match="teckenrad"):
            tmbox_prov.check_picture(frame, 2, 16)


@pytest.mark.parametrize("fault", ["none", "later", "oversized", "old", "retained"])
def test_strict_requires_usable_pictures_and_its_own_reply(
    monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    box = Mock()
    monkeypatch.setattr("paho.mqtt.client.Client", lambda **kwargs: box)

    def receive(leaf: str, retained: bool = False, **body: Any) -> None:
        msg = SimpleNamespace(
            topic="box/" + leaf, retain=retained, payload=json.dumps(body).encode()
        )
        box.on_message(box, None, msg)

    def send(topic: str, payload: str, qos: int) -> None:
        body = json.loads(payload)
        if topic.endswith("/hello"):
            assert body["display"] == {"rows": 2, "cols": 16}
            receive("frame", boot="earlier", frame={})
            receive("frame", retained=True, boot=body["boot"], frame={})
            receive("frame", boot=body["boot"], frame=picture())
        else:
            assert topic.endswith("/presence")
            if fault == "old":
                body["nonce"] = "previous"
            receive("alive", retained=fault == "retained", **body)
            if fault == "later":
                receive("frame", boot=body["boot"], frame={})
            if fault == "oversized":
                receive("frame", boot=body["boot"], frame=picture(), extra="x" * 8192)

    box.publish.side_effect = send
    assert tmbox_prov.main(["--seconds", "0.05", "--strict"]) == (0 if fault == "none" else 1)
    box.disconnect.assert_called_once()
    box.loop_stop.assert_called_once()
