"""Reläet (SYNK-05, SYNK-11, SYNK-13, SYNK-22): a phone outside the meet's network reaches the
Pi through the cloud. The Pi fetches the calls on its own connection and answers them; the
cloud keeps nothing. Two hubs run here in one process, as in test_synk."""

from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager
from itertools import pairwise
from pathlib import Path
from threading import Event, Thread
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import station, sync
from hub import station_api
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.test_planering import DRIFT, MEET
from hub.tests.test_synk import cloud, follower, pi_for, started, wire  # noqa: F401
from synk import relay as relay_module
from synk.relay import NoAnswer, NotConnected, Relay

STATION = "/api/station/1"


@contextmanager
def relaying(pi: TestClient, cloud: TestClient) -> Iterator[None]:  # noqa: F811
    """The Pi fetches the calls the cloud keeps for it, as it does in the background."""
    stop = Event()
    [reach] = follower(pi).links.reaches()

    def loop() -> None:
        while not stop.is_set():
            follower(pi).relay(reach, wait=0.2)

    thread = Thread(target=loop, daemon=True)
    thread.start()
    relay: Relay = cloud.app.state.relay  # type: ignore[attr-defined]
    hub = follower(pi).links.hub_id()
    for _ in range(100):
        if relay.connected(hub):
            break
        time.sleep(0.05)
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=5)


def manned(pi: TestClient) -> str:
    package = pi.get(DRIFT + "/package").json()
    return str(next(p["id"] for p in package["places"] if p["kind"] == "manned"))


def hub_id(pi: TestClient) -> str:
    return str(follower(pi).links.hub_id())


def connect(through: TestClient, base: str, code: str, place: str) -> station.ConnectReply:
    response = through.post(
        base + "/connect",
        json={
            "kind": "tmbox_app",
            "name": "Telefonen",
            "software": "TMBox 3.0.0",
            "wants": [place],
            "code": code,
        },
    )
    assert response.status_code == 201, response.text
    return station.ConnectReply.model_validate(response.json())


def test_a_phone_outside_the_meets_network_reaches_the_pi_through_the_cloud(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi = started(pi_for(cloud, tmp_path), cloud)
    place = manned(pi)
    code = pi.get(DRIFT + "/connect").json()["code"]
    # On the meet's network the Pi tells the client the relay's address (SYNK-11).
    near = connect(pi, STATION, code, place)
    assert near.relay == f"http://moln/relay/{hub_id(pi)}"
    base = f"/relay/{hub_id(pi)}{STATION}"
    with relaying(pi, cloud):
        far = connect(cloud, base, code, place)
        assert far.status == station.ApprovalStatus.WAITING and far.relay == near.relay
        # The dispatcher approves it on the Pi, under Klienter, as any client.
        approved = pi.post(
            DRIFT + "/clients/approve", json={"client_id": far.client_id, "places": [place]}
        )
        assert approved.status_code == 200, approved.text
        reply = station.ConnectReply.model_validate(
            cloud.get(f"{base}/connect/{far.client_id}").json()
        )
        assert reply.status == station.ApprovalStatus.APPROVED and reply.key
        headers = {"Authorization": f"Bearer {reply.key}"}
        # The key came once, through the relay too.
        again = cloud.get(f"{base}/connect/{far.client_id}").json()
        assert again["key"] is None
        # The snapshot and the commands, with the same key, as on the meet's network.
        shown = cloud.get(f"{base}/places/{place}", headers=headers)
        assert shown.status_code == 200, shown.text
        snapshot = station.Snapshot.model_validate(shown.json())
        command = {
            "message_id": "relay-lookup-1",
            "client_id": far.client_id,
            "place": place,
            "context": snapshot.context.model_dump(mode="json"),
            "action": station.Action.TRAIN_LOOKUP.value,
            "payload": {"train_number": "1"},
        }
        answered = cloud.post(f"{base}/commands", json=command, headers=headers)
        assert answered.status_code == 200, answered.text
        assert station.Reply.model_validate(answered.json()).message_id == "relay-lookup-1"
        # The phone's address for push is kept on the Pi, which sends the notices (F20).
        token = {"token": "ef" * 32}
        assert cloud.put(f"{base}/push", json=token, headers=headers).status_code == 204
        store = pi.app.state.running.store  # type: ignore[attr-defined]
        assert [t.token for t, _ in store.push_targets(store.current())] == ["ef" * 32]
        assert cloud.delete(f"{base}/push", headers=headers).status_code == 204
        assert store.push_targets(store.current()) == []
        # Hubbens questions about the exits are answered through the relay too (H26); a phone
        # has no outside, so there is nothing to couple.
        exits = cloud.post(
            f"{base}/places/{place}/exits", json={"section": "s-x", "exit": "A"}, headers=headers
        )
        assert (exits.status_code, exits.json()["detail"]) == (
            404,
            "Utfarten eller sträckan finns inte här.",
        )
        # The Spår-vy is saved through the relay too (BOXIOS-16): the watch reaches it there.
        shown = cloud.put(
            f"{base}/places/{place}/track-display", json={"revision": 0}, headers=headers
        )
        assert shown.status_code == 200, shown.text
        assert shown.json()["track_display"]["revision"] == 1
        # Over the internet a code is needed: the relay never joins the meet without one.
        bare = {"kind": "tkl", "name": "TKL", "software": "TKL 0.1.0"}
        assert cloud.post(base + "/connect", json=bare).status_code == 401
        # The same key is good on the meet's network: it is one client, on the Pi.
        assert pi.get(f"{STATION}/places/{place}", headers=headers).status_code == 200
        # The event stream: a hint that the place changed.
        monkeypatch.setattr(station_api, "STREAM_SECONDS", 0)
        with cloud.stream("GET", f"{base}/places/{place}/events", headers=headers) as stream:
            assert stream.status_code == 200
            assert "event: changed" in "".join(stream.iter_text())
        # A wrong key is told so by the Pi; a place it is not approved for too.
        wrong = cloud.get(f"{base}/places/{place}", headers={"Authorization": "Bearer " + "x" * 40})
        assert wrong.status_code == 401
        other = next(
            p["id"] for p in pi.get(DRIFT + "/package").json()["places"] if p["id"] != place
        )
        assert cloud.get(f"{base}/places/{other}", headers=headers).status_code in (403, 404)


def test_the_relay_says_when_the_hub_is_not_connected(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
) -> None:
    pi = started(pi_for(cloud, tmp_path), cloud)
    code = pi.get(DRIFT + "/connect").json()["code"]
    # A hub that has never fetched its calls, and one nobody knows, are not connected.
    for hub in (hub_id(pi), "okand-hubb"):
        refused = cloud.post(
            f"/relay/{hub}{STATION}/connect",
            json={"kind": "tkl", "name": "TKL", "software": "TKL 0.1.0", "code": code},
        )
        assert refused.status_code == 503
        assert "inte ansluten" in refused.json()["detail"]
    # Only the Pi's own key fetches its calls.
    stranger = cloud.get(
        f"/api/sync/1/meets/{follower(pi).links.reaches()[0].meet}/relay",
        headers={"Authorization": "Bearer " + "y" * 43, "TrainMeet-Sync": sync.PROTOCOL},
    )
    assert stranger.status_code == 401


def test_the_relay_keeps_nothing_and_times_out() -> None:
    """The queue in itself: a call waits for its answer, and is gone when it times out."""
    import asyncio

    relay = Relay()
    call = sync.RelayCall(id="call-1", kind=sync.RelayKind.CONNECTION, client_id="tkl-1")

    async def scenario() -> Any:
        with pytest.raises(NotConnected):
            await relay.ask("pi", call)
        assert await relay.take("pi", 0) == []
        asked = asyncio.ensure_future(relay.ask("pi", call, timeout=2))
        [taken] = await relay.take("pi", 1)
        assert taken == call
        assert relay.answer("pi", sync.RelayAnswer(id="call-1", status=404, detail="Nej."))
        answer = await asked
        assert (answer.status, answer.detail) == (404, "Nej.")
        # An answer nobody waits for is refused, and a call nobody answers times out.
        assert not relay.answer("pi", sync.RelayAnswer(id="call-1", status=200))
        with pytest.raises(NoAnswer):
            await relay.ask("pi", call, timeout=0.1)
        assert await relay.take("pi", 0) == []  # nothing is left behind
        return True

    assert asyncio.run(scenario())


def test_a_hub_that_stops_fetching_is_not_connected(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    relay = Relay()
    asyncio.run(relay.take("pi", 0))
    assert relay.connected("pi")
    later = time.monotonic() + relay_module.GONE + 1
    monkeypatch.setattr(time, "monotonic", lambda: later)
    assert not relay.connected("pi")


def leg_to(pi: TestClient) -> tuple[str, str, str, str]:
    """A train's leg between two manned places with a section between them: its departure
    call, the section, and the two places."""
    package = pi.get(DRIFT + "/package").json()
    manned_places = {p["id"] for p in package["places"] if p["kind"] == "manned"}
    sections = {frozenset((s["place_a"], s["place_b"])): s["id"] for s in package["sections"]}
    for train in package["trains"]:
        stops = [c for c in train["calls"] if c["place"] in manned_places]
        for here, there in pairwise(stops):
            section = sections.get(frozenset((here["place"], there["place"])))
            if section and here["place"] != there["place"]:
                return here["id"], section, here["place"], there["place"]
    raise AssertionError("no leg between two manned places")


@pytest.mark.parametrize(
    ("device", "yes", "restart"),
    [("ios", True, False), ("watch", True, True), ("watch", False, False)],
)
def test_the_phone_or_watch_answers_the_notice_through_the_relay(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    device: str,
    yes: bool,
    restart: bool,
) -> None:
    """Hemmaprovet (#77, #495, BOXIOS-18). The Pi alone decides, even on a change of route."""
    from hub.push import Pusher, Senders

    pi = started(pi_for(cloud, tmp_path), cloud)
    call, section, near_place, phone_place = leg_to(pi)
    code = pi.get(DRIFT + "/connect").json()["code"]
    # The station before, on the meet's network, as a TKL.
    wants = {"kind": "tkl", "name": "TKL", "software": "TKL 0.1.0", "wants": [near_place]}
    tkl = pi.post(STATION + "/connect", json={**wants, "code": code}).json()["client_id"]
    approval = {"client_id": tkl, "places": [near_place]}
    assert pi.post(DRIFT + "/clients/approve", json=approval).status_code == 200
    at_tkl = {"Authorization": "Bearer " + pi.get(f"{STATION}/connect/{tkl}").json()["key"]}
    # The phone, outside: through the cloud, approved on the Pi.
    sent: list[sync.Push] = []
    cloud_senders: Senders = cloud.app.state.pusher.sender  # type: ignore[attr-defined]
    keeps = cloud_senders.fake.send

    def keep(pushes: list[sync.Push]) -> None:
        sent.extend(pushes)
        keeps(pushes)

    cloud_senders.fake.send = keep  # type: ignore[method-assign]
    base = f"/relay/{hub_id(pi)}{STATION}"
    pusher: Pusher = pi.app.state.pusher  # type: ignore[attr-defined]
    assert pusher.sender.name == "cloud"
    with relaying(pi, cloud):
        far = connect(cloud, base, code, phone_place)
        approved = {"client_id": far.client_id, "places": [phone_place]}
        assert pi.post(DRIFT + "/clients/approve", json=approved).status_code == 200
        key = cloud.get(f"{base}/connect/{far.client_id}").json()["key"]
        phone = {"Authorization": f"Bearer {key}"}
        token = {"token": "ef" * 32}
        assert cloud.put(f"{base}/push", json=token, headers=phone).status_code == 204
        pusher.round()  # the run is seen: from now on
        snapshot = pi.get(f"{STATION}/places/{near_place}", headers=at_tkl).json()
        request = {
            "message_id": "begar-hemma-1",
            "client_id": tkl,
            "place": near_place,
            "context": snapshot["context"],
            "action": "clearance.request",
            "payload": {"call": call, "section": section, "clearance_id": "c-hemma"},
        }
        asked = pi.post(STATION + "/commands", json=request, headers=at_tkl)
        assert station.Reply.model_validate(asked.json()).status == station.ReplyStatus.ACCEPTED
        # The Pi has no key to Apple: the notice goes to the cloud, which sends it on.
        assert pusher.round() == 1
        [push] = [p for p in sent if p.notice.kind == station.EventKind.CLEARANCE_REQUESTED]
        notice = push.notice
        assert (push.token.token, notice.place, notice.clearance_id) == (
            "ef" * 32,
            phone_place,
            "c-hemma",
        )
        [shown] = cloud.get("/api/hub/push").json()["recent"]
        assert (shown["kind"], shown["device"]) == ("clearance.requested", "…" + "ef" * 3)
    assert notice.expected_revision == station.Revision(
        scope=station.RevisionScope.CASE, key="c-hemma", value=1
    )
    answer: dict[str, Any] = {
        "message_id": f"{device}-push-{notice.seq}-c-hemma",
        "client_id": far.client_id,
        "place": phone_place,
        "context": notice.context.model_dump(mode="json"),
        "action": "clearance.response",
        "payload": {"clearance_id": notice.clearance_id, "approved": yes},
        "expected_revision": notice.expected_revision.model_dump(mode="json"),
    }
    other = connect(pi, STATION, code, phone_place)
    also_here = {"client_id": other.client_id, "places": [phone_place]}
    assert pi.post(DRIFT + "/clients/approve", json=also_here).status_code == 200
    other_key = pi.get(f"{STATION}/connect/{other.client_id}").json()["key"]
    if restart:
        # A fresh app, no new run, pairing or registration while the notice is open.
        pi = TestClient(
            create_app(
                BuildInfo(version="0.1.0"),
                preview_db=tmp_path / "pi" / "p.db",
                sync_call=wire(cloud),
            ),
            cookies=pi.cookies,
        )
    with relaying(pi, cloud):
        wrong = {**answer, "place": near_place, "message_id": "wrong-place"}
        assert cloud.post(f"{base}/commands", json=wrong, headers=phone).status_code == 403
        for field in ("version", "game_day", "epoch", "meet_id"):
            context = dict(answer["context"])
            context[field] = "annan" if field == "meet_id" else context[field] + 1
            late = {**answer, "context": context, "message_id": f"old-notice-{field}"}
            response = cloud.post(f"{base}/commands", json=late, headers=phone)
            refused = station.Reply.model_validate(response.json())
            assert refused.status == station.ReplyStatus.REJECTED
            assert refused.reason == "stale_meet_context"
            assert refused.snapshot.context == notice.context

        given = cloud.post(f"{base}/commands", json=answer, headers=phone)
        assert given.status_code == 200, given.text
        reply = station.Reply.model_validate(given.json())
        assert reply.status == station.ReplyStatus.ACCEPTED, reply.message
        # A lost response: the phone forwards the identical command over local Wi-Fi.
        retry = pi.post(STATION + "/commands", json=answer, headers=phone)
        again = station.Reply.model_validate(retry.json())
        assert again.status == station.ReplyStatus.DUPLICATE and again.revision == reply.revision
        # The paired device, then a different approved client at this place, answer the opposite.
        for client_id, secret in [(far.client_id, key), (other.client_id, other_key)]:
            opposite = {
                **answer,
                "message_id": "opposite-1",
                "client_id": client_id,
                "payload": {**answer["payload"], "approved": not yes},
            }
            second = pi.post(
                STATION + "/commands", json=opposite, headers={"Authorization": f"Bearer {secret}"}
            )
            lost = station.Reply.model_validate(second.json())
            assert lost.status == station.ReplyStatus.REJECTED
            assert lost.snapshot.clearances == reply.snapshot.clearances
        revoked = pi.post(DRIFT + "/clients/revoke", json={"client_id": far.client_id})
        assert revoked.status_code == 200
        for route, path in [(pi, STATION), (cloud, base)]:
            assert route.post(path + "/commands", json=answer, headers=phone).status_code == 401
            assert route.get(f"{path}/places/{phone_place}", headers=phone).status_code == 401
    # A rejected request leaves Nu. The log still proves the single decision in both cases.
    [decision] = [
        e["data"]
        for e in pi.get(DRIFT + "/log").json()
        if e["kind"] == "clearance.answered" and e["data"]["clearance_id"] == "c-hemma"
    ]
    assert decision["approved"] is yes
    active = [
        c for c in pi.get(DRIFT + "/now").json()["clearances"] if c["clearance_id"] == "c-hemma"
    ]
    assert [c["status"] for c in active] == (["approved"] if yes else [])


def test_track_questions_through_the_relay_and_the_linked_hub(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
) -> None:
    """H27: a TKL through the relay answers the same question as Klienter on the Pi."""
    from hub.tests.test_station_tracks import OUTSIDE, answer

    pi = started(pi_for(cloud, tmp_path), cloud)
    base = f"/relay/{hub_id(pi)}{STATION}"
    code = pi.get(DRIFT + "/connect").json()["code"]
    place = manned(pi)
    with relaying(pi, cloud):
        reply = cloud.post(
            base + "/connect",
            json={
                "kind": "tkl",
                "name": "Prov",
                "software": "TKL",
                "code": code,
                "wants": [place],
                "outside": OUTSIDE,
            },
        )
        reply.raise_for_status()
        client_id = reply.json()["client_id"]
        approved = pi.post(
            DRIFT + "/clients/approve", json={"client_id": client_id, "places": [place]}
        )
        approved.raise_for_status()
        first = approved.json()["track_questions"][0]
        key = cloud.get(f"{base}/connect/{client_id}").json()["key"]
        headers = {"Authorization": "Bearer " + key}
        path = f"{base}/places/{place}"
        shown = cloud.get(path, headers=headers).json()
        assert shown["track_questions"][0] == first
        saved = cloud.post(path + "/tracks", headers=headers, json=answer(first))
        assert saved.status_code == 200, saved.text
        assert saved.json()["track_map"][first["track"]] == "v"
        late = cloud.post(path + "/tracks", headers=headers, json=answer(first, "o"))
        assert late.status_code == 409
        pi.post(DRIFT + "/clients/revoke", json={"client_id": client_id}).raise_for_status()
        assert cloud.post(path + "/tracks", headers=headers, json=answer(first)).status_code == 401
    pushed = follower(pi).push()
    assert pushed is not None and pushed > 0
    # The track choice survives synchronisation. Neither bearer nor question
    # token is part of the traffic record.
    running = cloud.app.state.running  # type: ignore[attr-defined]
    store = running.mirror(MEET, 1)
    linked = [e for e in store.events_after(store.current(), 0) if e.kind == "station.track_linked"]
    assert len(linked) == 1
    assert linked[0].data == {"track": first["track"], "station_id": "mellana", "track_id": "v"}
    assert store.state(store.current()).station_tracks[place, "mellana", first["track"]] == "v"
