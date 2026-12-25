"""KLAR-26, TKL90: steg 2:s prov med TKL på nivå 0 som B. TKL at Åsen is B, a client at Mellanå is
A. B sees train 102 on its way here on track 2, gives clearance and presses Ankommit, and A sees
the train that has left. TKL and the hub run here in one process: TKL's server talks to the hub
over HTTP, as it does across the network, and only through the station protocol."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from contracts import station
from contracts.tkl import TklMode
from hub.app import create_app as create_hub
from hub.build_info import BuildInfo
from hub.tests.test_tmbox_web import started
from tkl.app import create_app as create_tkl
from tkl.hub_client import HubClient, HubError, Unreachable

API = "/api/tkl/1"
HUB = "http://testserver"


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    return TestClient(create_hub(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))


@pytest.fixture
def tkl(hub: TestClient, tmp_path: Path) -> TestClient:
    made = create_tkl(
        tmp_path / "tkl", mode=TklMode.LOCAL, http=lambda: hub, discover=lambda: [HUB]
    )
    client = TestClient(made)
    answer = client.post(API + "/setup", json={"name": "Åsen", "station_id": "asen", "pin": "4711"})
    assert answer.status_code == 201, answer.text
    return client


class A:
    """The neighbour at Mellanå: a client of the station protocol, approved for its place."""

    def __init__(self, hub: TestClient, code: str) -> None:
        body = {"kind": "tmbox_app", "name": "Mellanå", "software": "prov", "code": code}
        self.hub = hub
        self.client_id = hub.post("/api/station/1/connect", json=body).json()["client_id"]
        hub.post(
            "/api/provbanan/clients/approve",
            json={"client_id": self.client_id, "places": ["mla"]},
        )
        key = hub.get(f"/api/station/1/connect/{self.client_id}").json()["key"]
        self.headers = {"Authorization": "Bearer " + key}

    def seen(self) -> station.Snapshot:
        answer = self.hub.get("/api/station/1/places/mla", headers=self.headers)
        return station.Snapshot.model_validate(answer.json())

    def send(self, action: station.Action, **payload: Any) -> station.Reply:
        body = {
            "message_id": uuid4().hex,
            "client_id": self.client_id,
            "place": "mla",
            "context": self.seen().context.model_dump(mode="json"),
            "action": action.value,
            "payload": payload,
        }
        answer = self.hub.post("/api/station/1/commands", json=body, headers=self.headers)
        return station.Reply.model_validate(answer.json())


def b_sees(tkl: TestClient) -> station.Snapshot:
    view = tkl.get(API + "/places/asn")
    assert view.status_code == 200, view.text
    assert view.json()["stale"] is False
    return station.Snapshot.model_validate(view.json()["snapshot"])


def b_sends(tkl: TestClient, action: station.Action, **payload: Any) -> station.Reply:
    seen = b_sees(tkl)
    body = {
        "message_id": uuid4().hex,
        "place": "asn",
        "context": seen.context.model_dump(mode="json"),
        "action": action.value,
        "payload": payload,
    }
    answer = tkl.post(API + "/commands", json=body)
    assert answer.status_code == 200, answer.text
    return station.Reply.model_validate(answer.json())


def approve_b(hub: TestClient) -> None:
    clients = hub.get("/api/provbanan/clients").json()["clients"]
    [b] = [c for c in clients if c["kind"] == "tkl" and c["status"] == "waiting"]
    hub.post(
        "/api/provbanan/clients/approve", json={"client_id": b["client_id"], "places": ["asn"]}
    ).raise_for_status()


def test_steg_2_with_tkl_as_b(hub: TestClient, tkl: TestClient) -> None:
    code = started(hub)
    # TKL connects with the run's code, as over the internet: the key stays in TKL's server.
    waiting = tkl.post(API + "/connection", json={"address": HUB, "code": code})
    assert waiting.status_code == 200, waiting.text
    assert (waiting.json()["status"], waiting.json()["outside_version"]) == ("waiting", 1)
    listed = hub.get("/api/provbanan/clients").json()["clients"]
    [b] = [c for c in listed if c["kind"] == "tkl"]
    assert (b["name"], b["places"]) == ("TKL Åsen", ["asn"]), "Klienter suggests Åsen"
    approve_b(hub)
    approved = tkl.get(API + "/connection").json()
    assert (approved["status"], approved["places"]) == ("approved", ["asn"])
    assert "key" not in approved
    # Åsen is coupled in advance in Provbanan: its exits come from the version (KLAR-12).
    seen = b_sees(tkl)
    assert {s.other_place: s.exit for s in seen.sections} == {"nby": "v", "mla": "o"}
    assert seen.questions == []
    # A asks for 102 to Åsen; B gives clearance.
    a = A(hub, code)
    asked = a.send(
        station.Action.CLEARANCE_REQUEST,
        call="t102-mla",
        section="s-asn-mla",
        clearance_id="c-102",
    )
    assert asked.status == station.ReplyStatus.ACCEPTED
    [request] = [c for c in b_sees(tkl).clearances if c.to_place == "asn"]
    assert (request.train_number, request.status) == ("102", station.ClearanceStatus.WAITING)
    given = b_sends(
        tkl, station.Action.CLEARANCE_RESPONSE, clearance_id=request.clearance_id, approved=True
    )
    assert given.status == station.ReplyStatus.ACCEPTED
    # A leaves: A sees the train that has left, B sees it on its way here on track 2.
    assert a.send(station.Action.TRAIN_DEPARTED, call="t102-mla").status == "accepted"
    assert [t.train_number for t in a.seen().have_left] == ["102"]
    [coming] = b_sees(tkl).on_the_way
    assert (coming.train_number, coming.other_place, coming.planned_track) == ("102", "mla", "2")
    # B presses Ankommit: the train is in, and A no longer has it on the line.
    arrived = b_sends(tkl, station.Action.TRAIN_ARRIVED, call=coming.call)
    assert arrived.status == station.ReplyStatus.ACCEPTED, arrived.message
    assert arrived.snapshot.on_the_way == []
    here = next(c for c in arrived.snapshot.calls if c.call == coming.call)
    assert here.arrival_state == station.ArrivalState.ARRIVED
    assert a.seen().have_left == []


def test_two_tkl_stations_clear_and_arrive(hub: TestClient, tmp_path: Path) -> None:
    """KLAR-26, KLAR-17: two TKL stations on the same meet. B at Åsen sees 102 on track 2,
    gives clearance and presses Ankommit; A at Mellanå sees the train leave and then gone."""
    code = started(hub)

    def station_tkl(folder: str, name: str, station_id: str) -> TestClient:
        made = create_tkl(
            tmp_path / folder, mode=TklMode.LOCAL, http=lambda: hub, discover=lambda: [HUB]
        )
        client = TestClient(made)
        answer = client.post(
            API + "/setup", json={"name": name, "station_id": station_id, "pin": "4711"}
        )
        assert answer.status_code == 201, answer.text
        waiting = client.post(API + "/connection", json={"address": HUB, "code": code})
        assert waiting.status_code == 200, waiting.text
        return client

    a = station_tkl("mellana", "Mellanå", "mellana")
    b = station_tkl("asen", "Åsen", "asen")
    listed = hub.get("/api/provbanan/clients").json()["clients"]
    by_name = {c["name"]: c for c in listed if c["kind"] == "tkl"}
    hub.post(
        "/api/provbanan/clients/approve",
        json={"client_id": by_name["TKL Mellanå"]["client_id"], "places": ["mla"]},
    ).raise_for_status()
    hub.post(
        "/api/provbanan/clients/approve",
        json={"client_id": by_name["TKL Åsen"]["client_id"], "places": ["asn"]},
    ).raise_for_status()

    def seen(client: TestClient, place: str) -> station.Snapshot:
        view = client.get(API + f"/places/{place}")
        assert view.status_code == 200, view.text
        assert view.json()["stale"] is False
        return station.Snapshot.model_validate(view.json()["snapshot"])

    def send(
        client: TestClient, place: str, action: station.Action, **payload: Any
    ) -> station.Reply:
        snapshot = seen(client, place)
        body = {
            "message_id": uuid4().hex,
            "place": place,
            "context": snapshot.context.model_dump(mode="json"),
            "action": action.value,
            "payload": payload,
        }
        answer = client.post(API + "/commands", json=body)
        assert answer.status_code == 200, answer.text
        return station.Reply.model_validate(answer.json())

    asked = send(
        a,
        "mla",
        station.Action.CLEARANCE_REQUEST,
        call="t102-mla",
        section="s-asn-mla",
        clearance_id="c-102-tkl",
    )
    assert asked.status == station.ReplyStatus.ACCEPTED
    [request] = [c for c in seen(b, "asn").clearances if c.to_place == "asn"]
    given = send(
        b,
        "asn",
        station.Action.CLEARANCE_RESPONSE,
        clearance_id=request.clearance_id,
        approved=True,
    )
    assert given.status == station.ReplyStatus.ACCEPTED
    assert send(a, "mla", station.Action.TRAIN_DEPARTED, call="t102-mla").status == "accepted"
    assert [t.train_number for t in seen(a, "mla").have_left] == ["102"]
    [coming] = seen(b, "asn").on_the_way
    assert (coming.train_number, coming.other_place, coming.planned_track) == ("102", "mla", "2")
    arrived = send(b, "asn", station.Action.TRAIN_ARRIVED, call=coming.call)
    assert arrived.status == station.ReplyStatus.ACCEPTED, arrived.message
    here = next(c for c in arrived.snapshot.calls if c.call == coming.call)
    assert here.arrival_state == station.ArrivalState.ARRIVED
    assert seen(a, "mla").have_left == []


def test_slow_read_does_not_restore_a_request_during_an_outage(
    hub: TestClient, tkl: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first GET left the hub before clearance but reaches TKL after the answer."""
    code = started(hub)
    tkl.post(API + "/connection", json={"address": HUB, "code": code}).raise_for_status()
    approve_b(hub)
    a = A(hub, code)
    assert (
        a.send(
            station.Action.CLEARANCE_REQUEST,
            call="t102-mla",
            section="s-asn-mla",
            clearance_id="c-102",
        ).status
        == station.ReplyStatus.ACCEPTED
    )
    get = HubClient.snapshot

    def slow(client: HubClient, place: str) -> station.Snapshot:
        old = get(client, place)
        monkeypatch.setattr(HubClient, "snapshot", get)
        assert old.clearances[0].status == station.ClearanceStatus.WAITING
        reply = b_sends(tkl, station.Action.CLEARANCE_RESPONSE, clearance_id="c-102", approved=True)
        assert reply.status == station.ReplyStatus.ACCEPTED
        assert reply.snapshot.clearances[0].status == station.ClearanceStatus.APPROVED
        return old

    def offline(client: HubClient, place: str) -> station.Snapshot:
        raise Unreachable

    monkeypatch.setattr(HubClient, "snapshot", slow)
    first = tkl.get(API + "/places/asn")
    monkeypatch.setattr(HubClient, "snapshot", offline)
    seen = tkl.get(API + "/places/asn").json()
    assert seen["stale"] is True
    assert seen["snapshot"]["clearances"][0]["status"] == "approved"
    assert first.json()["snapshot"]["clearances"][0]["status"] == "approved"


@pytest.mark.parametrize("remote", [False, True])
def test_slow_snapshot_stays_with_its_original_connection(
    hub: TestClient, tkl: TestClient, monkeypatch: pytest.MonkeyPatch, remote: bool
) -> None:
    """A new approval for the same place starts without any cached traffic."""
    code = started(hub)
    address = {"address": HUB, "code": code}
    tkl.post(API + "/connection", json=address).raise_for_status()
    approve_b(hub)
    b_sees(tkl)
    original = HubClient.snapshot
    path = API + ("/fjarr" if remote else "") + "/places/asn"

    def offline(client: HubClient, place: str) -> station.Snapshot:
        raise Unreachable

    def change(client: HubClient, place: str) -> station.Snapshot:
        old = original(client, place)
        tkl.delete(API + "/connection").raise_for_status()
        tkl.post(API + "/connection", json=address).raise_for_status()
        approve_b(hub)
        assert tkl.get(API + "/connection").json()["status"] == "approved"
        monkeypatch.setattr(HubClient, "snapshot", offline)
        return old

    monkeypatch.setattr(HubClient, "snapshot", change)
    old = tkl.get(path)
    current = tkl.get(path).json()
    assert current["stale"] is True and current["snapshot"] is None
    assert old.status_code == 409


@pytest.mark.parametrize("join_again", [False, True])
def test_slow_approval_cannot_bring_back_a_connection(
    hub: TestClient, tkl: TestClient, monkeypatch: pytest.MonkeyPatch, join_again: bool
) -> None:
    address = {"address": HUB, "code": started(hub)}
    tkl.post(API + "/connection", json=address).raise_for_status()
    approve_b(hub)
    original = HubClient.connection

    def change(client: HubClient, client_id: str) -> station.ConnectReply:
        old = original(client, client_id)
        monkeypatch.setattr(HubClient, "connection", original)
        tkl.delete(API + "/connection").raise_for_status()
        if join_again:
            assert tkl.post(API + "/connection", json=address).json()["status"] == "waiting"
        return old

    monkeypatch.setattr(HubClient, "connection", change)
    late = tkl.get(API + "/connection").json()
    current = tkl.get(API + "/connection").json()
    assert late == current
    assert current["connected"] is join_again
    if join_again:
        assert current["status"] == "waiting" and not current["places"]


def test_new_leader_can_start_lower_and_let_the_clock_run(
    hub: TestClient, tkl: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A later leader outranks the old one. A clock tick needs no new place revision."""
    code = started(hub)
    tkl.post(API + "/connection", json={"address": HUB, "code": code}).raise_for_status()
    approve_b(hub)
    old = b_sees(tkl)
    delayed = old.model_copy(update={"place_revision": old.place_revision + 2})
    leader = old.model_copy(
        update={
            "context": old.context.model_copy(update={"epoch": old.context.epoch + 1}),
            "place_revision": 0,
        }
    )
    tick = leader.model_copy(
        update={"clock": leader.clock.model_copy(update={"seconds": old.clock.seconds + 1})}
    )
    answers = iter([delayed, leader, tick, delayed])
    monkeypatch.setattr(HubClient, "snapshot", lambda client, place: next(answers))
    assert b_sees(tkl) == delayed
    assert b_sees(tkl) == leader
    latest = tkl.get(API + "/places/asn").json()
    assert station.Snapshot.model_validate(latest["snapshot"]) == tick
    assert tkl.get(API + "/places/asn").json() == latest


def test_revoking_the_old_key_does_not_revoke_a_new_one(
    hub: TestClient, tkl: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    address = {"address": HUB, "code": started(hub)}
    tkl.post(API + "/connection", json=address).raise_for_status()
    approve_b(hub)
    b_sees(tkl)
    original = HubClient.snapshot

    def change(client: HubClient, place: str) -> station.Snapshot:
        monkeypatch.setattr(HubClient, "snapshot", original)
        tkl.delete(API + "/connection").raise_for_status()
        tkl.post(API + "/connection", json=address).raise_for_status()
        approve_b(hub)
        assert tkl.get(API + "/connection").json()["status"] == "approved"
        raise HubError(401, "Den förra anslutningen är återkallad.")

    monkeypatch.setattr(HubClient, "snapshot", change)
    assert tkl.get(API + "/places/asn").status_code == 401
    assert tkl.get(API + "/connection").json()["status"] == "approved"
    assert b_sees(tkl).place.place == "asn"


def test_a_refusal_comes_back_as_the_hub_said_it(hub: TestClient, tkl: TestClient) -> None:
    code = started(hub)
    tkl.post(API + "/connection", json={"address": HUB, "code": code})
    approve_b(hub)
    refused = b_sends(tkl, station.Action.TRAIN_DEPARTED, call="t101-asn")
    assert (refused.status, refused.message) == ("rejected", "Tåget saknar beviljad klarering.")
    # Revoked in Klienter: TKL says so, and keeps no key.
    [b] = [c for c in hub.get("/api/provbanan/clients").json()["clients"] if c["kind"] == "tkl"]
    hub.post("/api/provbanan/clients/revoke", json={"client_id": b["client_id"]})
    assert tkl.get(API + "/places/asn").status_code == 401
    assert tkl.get(API + "/connection").json()["status"] == "revoked"
    assert tkl.get(API + "/places/asn").status_code == 409


def test_only_a_hub_with_a_started_meet_is_found(hub: TestClient, tkl: TestClient) -> None:
    """H36: the hub announces itself on the meet's network, and TKL shows it only when its meet
    is started."""
    assert tkl.get(API + "/hubs").json() == []
    assert hub.post("/api/hub/setup", json={"name": "Pi:n", "pin": "482915"}).status_code == 201
    assert hub.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    [found] = tkl.get(API + "/hubs").json()
    assert found == {"address": HUB, "name": "Pi:n", "meet": "Provbanan", "nearby": True}


def test_without_a_code_over_the_internet(hub: TestClient, tkl: TestClient) -> None:
    started(hub)
    answer = tkl.post(API + "/connection", json={"address": HUB})
    assert (answer.status_code, answer.json()["detail"]) == (
        401,
        "Över internet behövs en kod från trafikledningen.",
    )


def test_missing_advertisement_and_network_change_during_approval(tmp_path: Path) -> None:
    """S2, H23, H36. Finding a hub and being approved are separate steps (#385)."""
    drift = "/api/drift/1"

    def open_hub() -> TestClient:
        return TestClient(
            create_hub(BuildInfo(version="0.1.0"), preview_db=tmp_path / "hub.db"),
            client=("192.168.10.5", 4000),
        )

    hub = open_hub()
    assert hub.post("/api/hub/setup", json={"name": "Pi:n", "pin": "482915"}).status_code == 201
    assert hub.post(drift + "/start", json={"version": 1}).status_code == 201
    visible: list[str] = []
    station_app = create_tkl(
        tmp_path / "local", mode=TklMode.LOCAL, http=lambda: hub, discover=lambda: visible
    )
    tkl = TestClient(station_app)
    assert (
        tkl.post(
            API + "/setup", json={"name": "Åsen", "station_id": "asen", "pin": "4711"}
        ).status_code
        == 201
    )
    assert tkl.get(API + "/hubs").json() == []
    # Without DNS-SD, a manually supplied address still works on the meet network.
    waiting = tkl.post(API + "/connection", json={"address": HUB})
    assert waiting.json()["status"] == "waiting"
    [client] = hub.get(drift + "/clients").json()
    assert client["status"] == "waiting"
    cookies = hub.cookies
    hub = open_hub()
    hub.cookies.update(cookies)
    visible.append(HUB)
    [found] = tkl.get(API + "/hubs").json()
    assert found["nearby"] and found["meet"] == "Provbanan"
    assert tkl.get(API + "/connection").json()["status"] == "waiting"
    assert (
        hub.post(
            drift + "/clients/approve", json={"client_id": client["client_id"], "places": ["asn"]}
        ).status_code
        == 200
    )
    assert tkl.get(API + "/connection").json()["status"] == "approved"
    b_sees(tkl)
    # No announcements on the other network. A fresh client now needs a code.
    visible.clear()
    hub = TestClient(hub.app, client=("203.0.113.8", 4001))
    assert tkl.get(API + "/hubs").json() == []
    b_sees(tkl)
    other = TestClient(
        create_tkl(
            tmp_path / "remote", mode=TklMode.LOCAL, http=lambda: hub, discover=lambda: visible
        )
    )
    other.post(API + "/setup", json={"name": "Ny", "station_id": "ny", "pin": "4711"})
    assert other.post(API + "/connection", json={"address": HUB}).status_code == 401
    hub.cookies.update(cookies)
    code = hub.get(drift + "/connect").json()["code"]
    hub.cookies.clear()
    remote = other.post(API + "/connection", json={"address": HUB, "code": code})
    assert remote.json()["status"] == "waiting"


def test_tkl_answers_hubbens_question_and_passes_the_hints_on(
    hub: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """H26 in TKL: Mellanå has two exits towards Åsen, so Hubben asks, and TKL answers. The
    event stream comes through TKL's server with the key, which the browser never sees."""
    from hub import station_api

    made = create_tkl(
        tmp_path / "mla",
        http=lambda: hub,
        stream=lambda: httpx.AsyncClient(transport=httpx.ASGITransport(app=hub.app)),
        discover=lambda: [],
    )
    tkl = TestClient(made)
    tkl.post(API + "/setup", json={"name": "Mellanå", "station_id": "mellana", "pin": "4711"})
    outside = {
        "station_id": "mellana",
        "name": "Mellanå",
        "tracks": [{"id": "1", "label": "Spår 1"}, {"id": "2", "label": "Spår 2"}],
        "exits": [
            {"id": "AU", "side": "left", "name": "Åsen uppspår"},
            {"id": "AN", "side": "left", "name": "Åsen nedspår"},
            {"id": "S", "side": "right", "name": "Mot Sjövik"},
        ],
    }
    assert tkl.put(API + "/studio", json=outside).status_code == 200
    assert tkl.post(API + "/studio/version").json()["versions"][0]["number"] == 1
    code = started(hub)
    tkl.post(API + "/connection", json={"address": HUB, "code": code})
    [b] = [c for c in hub.get("/api/provbanan/clients").json()["clients"] if c["kind"] == "tkl"]
    assert b["places"] == ["mla"]
    hub.post(
        "/api/provbanan/clients/approve", json={"client_id": b["client_id"], "places": ["mla"]}
    )
    view = tkl.get(API + "/places/mla").json()
    [question] = view["snapshot"]["questions"]
    assert [a["exit"] for a in question["alternatives"]] == ["AU", "AN"]
    answered = tkl.post(API + "/places/mla/exits", json={"section": "s-asn-mla", "exit": "AN"})
    assert answered.status_code == 200, answered.text
    assert answered.json()["snapshot"]["questions"] == []
    late = tkl.post(API + "/places/mla/exits", json={"section": "s-asn-mla", "exit": "AU"})
    assert (late.status_code, late.json()["detail"]) == (
        409,
        "Frågan är redan besvarad: utfart AN.",
    )
    monkeypatch.setattr(station_api, "STREAM_SECONDS", 0)
    with tkl.stream("GET", API + "/places/mla/events") as hints:
        assert hints.status_code == 200
        assert "event: changed" in "".join(hints.iter_text())


def test_link_a_plan_track_at_either_end_with_tkls_own_server(
    hub: TestClient, tmp_path: Path
) -> None:
    """TRAFIK-05 and H27, including the anonymous preview and its separate meet."""
    from hub.tests.test_station_tracks import OUTSIDE, answer

    made = create_tkl(tmp_path / "namn", http=lambda: hub, discover=lambda: [])
    tkl = TestClient(made)
    tkl.post(
        API + "/setup", json={"name": "Mellanå", "station_id": "mellana", "pin": "4711"}
    ).raise_for_status()
    tkl.put(API + "/studio", json=OUTSIDE).raise_for_status()
    tkl.post(API + "/studio/version").raise_for_status()
    code = started(hub)
    tkl.post(API + "/connection", json={"address": HUB, "code": code}).raise_for_status()
    clients = "/api/provbanan/clients"
    [client] = [c for c in hub.get(clients).json()["clients"] if c["kind"] == "tkl"]
    cid = client["client_id"]
    approval = hub.post(clients + "/approve", json={"client_id": cid, "places": ["mla"]})
    approval.raise_for_status()
    place = API + "/places/mla"
    first, second = tkl.get(place).json()["snapshot"]["track_questions"]
    assert [first, second] == approval.json()["clients"][0]["track_questions"]
    from_tkl = tkl.post(place + "/tracks", json=answer(first))
    assert from_tkl.status_code == 200, from_tkl.text
    assert from_tkl.json()["snapshot"]["track_questions"] == [second]
    picked = {"client_id": cid, "place": "mla", "answer": answer(second, "o")}
    from_hub = hub.post(clients + "/track", json=picked)
    assert from_hub.status_code == 200
    assert not from_hub.json()["clients"][0]["track_questions"]
    late = tkl.post(place + "/tracks", json=answer(second))
    assert late.status_code == 409 and "redan kopplat" in late.json()["detail"]
    assert tkl.get(place).json()["snapshot"]["track_map"] == {"1": "v", "2": "o"}
    # A new visitor with the same station and its own session gets no prior answers.
    other = TestClient(hub.app)
    code_again = started(other)
    from hub.tests.test_station_exits import connect

    joined = connect(other, code=code_again, outside=OUTSIDE).json()["client_id"]
    next_run = other.post(clients + "/approve", json={"client_id": joined, "places": ["mla"]})
    questions = next_run.json()["clients"][0]["track_questions"]
    assert len(questions) == 2 and not any(q["suggested"] for q in questions)
    assert other.post(clients + "/track", json=picked).status_code == 404
    assert other.post(clients + "/track", json={**picked, "client_id": joined}).status_code == 409
