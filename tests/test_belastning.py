"""Belastningsprovet (DRIFT-20) and what it found: the hub's meet takes as many boxes and
station clients as a big meet has, and a PDF is read in a process of its own, so that an
import never holds Drift up."""

from __future__ import annotations

import os
from pathlib import Path
from threading import Event, Thread
from time import monotonic, sleep
from typing import Any
from unittest.mock import patch

from fastapi.testclient import TestClient

from deploy import belastning
from deploy.belastning import Tally, acceptable, report
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.running import MAX_CLIENTS
from integrationer import pdf_page
from integrationer.tests.pdf_writer import Sheet, pdf


def test_the_report_and_what_is_acceptable() -> None:
    tally = Tally()
    for spent in [0.005] * 98 + [0.02, 0.03]:
        tally.took("ögonblicksbild", spent, 200)
    tally.took("import", 3.0, 422)
    shown = report(tally, 20)
    assert "ögonblicksbild" in shown and "100" in shown and "import 422 × 1" in shown
    assert acceptable(tally), "a file the meet cannot take yet is no failure of Drift"
    tally.took("boxens bild", 0.01, 500)
    assert not acceptable(tally)
    slow = Tally()
    for _ in range(100):
        slow.took("kommando", 1.5, 200)
    assert not acceptable(slow)


def test_a_hundred_pictures_for_one_phone_cannot_replace_one_for_another() -> None:
    kind = "telefonens bild"
    tally = Tally(expected={kind: 2})
    for _ in range(100):
        tally.took(kind, 0.01, 200)
    assert not acceptable(tally)
    shown = report(tally, 10)
    assert "telefonens bild (1 av 2)" in shown and "Inga fel." not in shown
    other = Thread(target=tally.took, args=(kind, 0.01, 200))
    other.start()
    other.join()
    assert acceptable(tally)
    assert "Inga fel." in report(tally, 11)
    assert "Alla 2 klienter" in report(tally, 11)


def test_a_slow_phone_is_visible_even_when_the_group_meets_the_target() -> None:
    kind = "telefonens bild"
    tally = Tally(expected={kind: 2})

    def receive(first: float, count: int) -> None:
        for n in range(count):
            tally.took(kind, first if n < 2 else 0.01, 200)

    receive(0.01, 200)
    other = Thread(target=receive, args=(1.5, 100), name="must-not-appear")
    other.start()
    other.join()
    # Only two of 300 are late. The group passes, but one phone has two late in 100.
    assert acceptable(tally)
    shown = report(tally, 500)
    assert "telefonens bild (2 klienter)" in shown
    assert "100–200 svar" in shown and "högsta p99 1500 ms" in shown
    assert "1 av 2 över en sekund" in shown
    assert "must-not-appear" not in shown
    assert "Inga fel." not in shown


def test_the_intermediate_report_keeps_only_the_answers_that_were_valid() -> None:
    kind = "boxens bild"
    tally = Tally(expected={kind: 2})
    tally.took(kind, 1.0001, 200)
    tally.took(kind, 3.0, 200, valid=False)
    tally.took("import", 5.0, 200)
    stop = Event()
    with patch.object(stop, "wait", side_effect=[False, True]), patch("builtins.print") as output:
        belastning.run_reports(tally, monotonic(), 300, stop)
    shown = output.call_args_list[0].args[0]
    assert "boxens bild (1 klient) · 1 svar · högsta p99 >1000 ms" in shown
    assert "1 av 1 över en sekund" in shown and "boxens bild (1 av 2)" in shown
    assert "import (1 klient)" not in shown and "ogiltigt svar" in shown


def test_a_successful_http_status_alone_is_not_a_picture() -> None:
    for raw in (b"<html>Hubben</html>", b"", b"{", b'{"place": {"place":"asn"}}'):
        tally = Tally()
        local = belastning.Hub("http://localhost", tally)
        with patch.object(local.opener, "open") as request:
            response = request.return_value.__enter__.return_value
            response.status, response.read.return_value = 200, raw
            assert local.call("GET", "/api/station/1/places/asn", kind="ögonblicksbild") == (
                200,
                None,
            )
        tally.took("ögonblicksbild", 0.01, 200)
        assert "ogiltigt svar" in report(tally, 10)
        assert not acceptable(tally)
        assert len(tally.seconds["ögonblicksbild"]) == 1


def test_the_picture_must_match_the_station_and_the_answer_the_lookup() -> None:
    valid = belastning._valid_reply
    context = {"meet_id": "test", "game_day": 2, "version": 1, "epoch": 0}
    snapshot = {
        "place": {"place": "asn"},
        "context": context,
        "clock": {"running": False},
        "calls": [],
    }
    for kind in ("telefonens bild", "ögonblicksbild"):
        assert valid(kind, "/api/station/1/places/asn", None, snapshot)
        assert not valid(kind, "/api/station/1/places/nby", None, snapshot)
        assert not valid(kind, "/api/station/1/places/asn", None, {**snapshot, "context": {}})
    command = {"message_id": "this", "place": "asn"}
    reply = {"status": "rejected", "message_id": "this", "snapshot": snapshot}
    assert valid("kommando", "", command, reply)
    assert not valid("kommando", "", command, {**reply, "message_id": "last"})
    assert not valid("kommando", "", command, {**reply, "snapshot": None})


def test_the_box_must_get_every_line() -> None:
    for rows, cols in ((2, 16), (4, 20)):
        frame = {"rows": rows, "cols": cols, "lines": [" " * cols] * rows}
        assert belastning._valid_reply("boxens bild", "", None, frame)
        for wrong in (None, [], ["x"] * rows, [" " * cols] * (rows - 1)):
            assert not belastning._valid_reply("boxens bild", "", None, {**frame, "lines": wrong})


def test_strict_verdict_and_report_share_the_p99_boundary() -> None:
    tally = Tally()
    assert not acceptable(tally)
    tally.took("import", 0.1, 200)
    assert not acceptable(tally)
    assert "Inga svar från Drift." in report(tally, 1)
    for _ in range(98):
        tally.took("kommando", 1.0, 200)
    tally.took("kommando", 2.0, 200)

    def shown_p99() -> str:
        row = next(line for line in report(tally, 1).splitlines() if line.startswith("kommando"))
        return row.split()[-2]

    assert shown_p99() == "2000ms" and not acceptable(tally)  # 98 of 99 within a second
    tally.took("kommando", 1.0, 200)
    assert shown_p99() == "1000ms" and acceptable(tally)  # exactly 99 of 100
    tally.took("kommando", 1.0001, 200)
    assert not acceptable(tally)
    shown = report(tally, 1)
    assert "Över en sekund vid p99: kommando" in shown and "Inga fel." not in shown


def test_phones_and_reports_run_against_a_hub(tmp_path: Path) -> None:
    """Hemmaprovet (#77, SYNK-29): telefoner med TMBox-appen bredvid stationerna och boxarna,
    och ett läge under provet. Here against the hub in this process, for a moment."""
    hub = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))
    assert hub.post("/api/hub/setup", json={"name": "Hubben", "pin": "482915"}).status_code == 201
    assert hub.post("/api/drift/1/start", json={"version": 1}).status_code == 201

    class InProcess(belastning.Hub):
        def call(
            self,
            method: str,
            path: str,
            body: Any = None,
            key: str | None = None,
            kind: str | None = None,
            raw: bytes | None = None,
        ) -> tuple[int, Any]:
            headers = {"Authorization": f"Bearer {key}"} if key else {}
            began = monotonic()
            answer = hub.request(method, path, json=body, headers=headers)
            if kind is not None:
                self.tally.took(kind, monotonic() - began, answer.status_code)
            return answer.status_code, answer.json() if answer.content else None

    tally = Tally()
    near = InProcess("http://testserver", tally)
    admin = hub.post("/api/hub/login", json={"pin": "482915"}).json()["session_key"]
    code = hub.get("/api/drift/1/connect").json()["code"]
    [phone] = belastning.station_clients(near, admin, code, ["asn"], 1, "tmbox_app", "Telefon")
    listed = {c["client_id"]: c for c in hub.get("/api/drift/1/clients").json()}
    assert (listed[phone.client_id]["kind"], listed[phone.client_id]["name"]) == (
        "tmbox_app",
        "Telefon 1",
    )
    keys = belastning.box_keys(near, admin, code, 3, ["nby", "asn"])
    [waiting] = belastning.box_keys(near, admin, code, 1, None)
    boxes = {c["name"]: c["places"] for c in hub.get("/api/drift/1/clients").json() if c["places"]}
    assert [boxes[f"Box {n}"] for n in (1, 2, 3)] == [["nby"], ["asn"], ["nby"]]
    for key in [*keys, waiting]:
        status, frame = near.call("GET", "/api/terminal/frame", key=key)
        assert status == 200 and bool(frame.get("waiting")) == (key == waiting)
    stop = Event()

    def enough() -> None:
        # Two pictures, then stop: on a busy CI runner the first can take more than half a
        # second, so a fixed half second sometimes gave only one. At most 10 s.
        deadline = monotonic() + 10.0
        while monotonic() < deadline and len(tally.seconds.get("telefonens bild", [])) < 2:
            sleep(0.02)
        stop.set()

    Thread(target=enough, daemon=True).start()
    belastning.run_client(near, phone, stop, 0.05, "telefonens bild", False)
    assert len(tally.seconds["telefonens bild"]) >= 2 and not tally.errors
    assert "telefonens bild" in report(tally, 1)


def test_the_hubs_meet_takes_more_boxes_than_provbanan(tmp_path: Path) -> None:
    """Found by the load test: Provbanan's limit of 16 also held the hub's own meet."""
    hub = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))
    assert hub.post("/api/hub/setup", json={"name": "Hubben", "pin": "482915"}).status_code == 201
    assert hub.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    assert hub.app.state.running.store.max_clients == MAX_CLIENTS >= 100  # type: ignore[attr-defined]
    code = hub.get("/api/drift/1/connect").json()["code"]
    for n in range(20):
        box = hub.post("/api/terminal/session", json={"name": f"Box {n}", "code": code})
        assert box.status_code == 201, box.text
        client = hub.post(
            "/api/station/1/connect",
            json={"kind": "tkl", "name": f"TKL {n}", "software": "TKL 0.1.0", "code": code},
        )
        assert client.status_code == 201, client.text


def test_a_pdf_is_read_in_a_process_of_its_own_and_once() -> None:
    data = pdf(Sheet().text(40, 60, "Lekby"))
    first = pdf_page.pages(data)
    assert [w.text for w in first[0].words] == ["Lekby"]
    pool = pdf_page._pool
    assert pool is not None and pool.submit(os.getpid).result() != os.getpid()
    # The same file again is not read again, and what comes back is a copy of its own.
    first[0].words.clear()
    again = pdf_page.pages(data)
    assert [w.text for w in again[0].words] == ["Lekby"]
