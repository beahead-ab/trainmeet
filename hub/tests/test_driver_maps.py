"""LF29. A Pi leads and a cloud hub follows. Only the live map may bring back an icon."""

from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import sync
from drift.store import PreviewStore
from hub import driver_maps
from hub.tests.start import start_meet
from hub.tests.test_driver_api import API, CLOUD, JPEG, ON_THE_MEET, PNG, phone
from hub.tests.test_planering import DRIFT, MEET, PIN
from hub.tests.test_relay import relaying
from hub.tests.test_synk import cloud, follower, pi_for, started  # noqa: F401
from synk.relay import MapLink, NoAnswer, Relay

MAP = API + "/map"


def pair(cloud: TestClient, tmp_path: Path) -> tuple[TestClient, TestClient]:  # noqa: F811
    pi = started(pi_for(cloud, tmp_path), cloud)
    kim = phone(pi.app, pi, "Kim Ek")
    assert kim.post(API + "/me/photo", content=PNG).is_success
    assert kim.post(API + "/checkin", json={"place": "p4"}).is_success
    assert follower(pi).push() is not None
    assert start_meet(cloud, meet=MEET).is_success
    return pi, kim


def share(who: TestClient, on: bool = True) -> None:
    assert who.post(API + "/me", json={"show_on_map": on}).json()["show_on_map"] is on


def test_the_photo_follows_only_a_shared_checkin(cloud: TestClient, tmp_path: Path) -> None:  # noqa: F811
    pi, kim = pair(cloud, tmp_path)
    outside = TestClient(cloud.app, client=CLOUD)
    near = TestClient(cloud.app, client=ON_THE_MEET)
    with relaying(pi, cloud):
        assert near.get(MAP).json()["icons"] == []
        share(kim)
        assert outside.get(MAP).json()["icons"] == []
        assert near.get(MAP, headers={"Forwarded": "for=203.0.113.1"}).json()["icons"] == []
        assert outside.post("/api/hub/login", json={"pin": PIN}).is_success
        response = outside.get(MAP)
        assert response.json() == near.get(MAP).json()
        assert "no-store" in response.headers["cache-control"]
        assert response.json()["revision"] == cloud.get(DRIFT + "/now").json()["switch_revision"]
        (icon,) = response.json()["icons"]
        assert set(icon) == {"place", "initials", "photo", "fading"}
        assert (icon["place"], icon["initials"], icon["fading"]) == ("p4", "KE", False)
        assert "Kim" not in response.text and "forare-" not in response.text
        ref = icon["photo"]
        assert ref.startswith(driver_maps.PHOTO_PATH)
        photo = outside.get(ref)
        assert photo.content == PNG and photo.headers["content-type"] == "image/png"
        assert photo.headers["x-content-type-options"] == "nosniff"
        assert "no-store" in photo.headers["cache-control"]
        assert kim.post(API + "/me/photo", content=JPEG).is_success
        assert outside.get(ref).status_code == 404
        fresh = outside.get(MAP).json()["icons"][0]["photo"]
        assert fresh != ref and outside.get(fresh).content == JPEG
        assert outside.post("/api/hub/logout").is_success
        assert outside.get(MAP).json()["icons"] == []
        denied = outside.get(fresh)
        assert denied.status_code == 404 and not denied.content
        assert "no-store" in denied.headers["cache-control"]
        assert near.get(fresh).content == JPEG
        share(kim, False)
        assert near.get(fresh).status_code == 404
        assert near.get(MAP).json()["icons"] == []
        # The cloud has the run events, but no driver records, images or queued answers.
        state = cloud.app.state  # type: ignore[attr-defined]
        store = state.running.store
        assert not store.drivers(store.current())
        assert not cloud.get(API + "/list").json()
        for path in (DRIFT + "/now", DRIFT + "/package", DRIFT + "/log"):
            public = outside.get(path).text
            assert "Kim Ek" not in public and fresh not in public
            assert base64.b64encode(PNG).decode() not in public
        queue = state.relay._hubs[follower(pi).links.hub_id()]
        assert not (queue.answers or queue.waiting or queue.taken or queue.map_calls)


def test_no_fallback_to_a_saved_map_when_contact_is_lost(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi, kim = pair(cloud, tmp_path)
    share(kim)
    assert cloud.get(MAP).json()["icons"] == []  # no relay
    with relaying(pi, cloud):
        ref = cloud.get(MAP).json()["icons"][0]["photo"]
    with monkeypatch.context() as change:
        change.setattr(driver_maps, "WAIT", 0.1)
        assert cloud.get(MAP).json()["icons"] == []
        assert cloud.get(ref).status_code == 404
    share(kim, False)
    assert follower(pi).push() is not None
    with relaying(pi, cloud):
        fresh = cloud.get(MAP).json()
        assert fresh["icons"] == [] and fresh["revision"]
        assert cloud.get(ref).status_code == 404
        share(kim)
        assert cloud.get(MAP).json()["icons"][0]["photo"] == ref


def test_either_hub_can_stop_a_photo_while_it_is_being_read(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi, kim = pair(cloud, tmp_path)
    share(kim)
    outside = TestClient(cloud.app, client=CLOUD)
    assert outside.post("/api/hub/login", json={"pin": PIN}).is_success
    with relaying(pi, cloud):
        ref = outside.get(MAP).json()["icons"][0]["photo"]
        store: PreviewStore = pi.app.state.running.store  # type: ignore[attr-defined]
        original = store.driver_photo

        def withdraw(run: str, driver_id: str) -> tuple[bytes, str] | None:
            data = original(run, driver_id)
            store.change_driver(run, driver_id, show_on_map=False)
            return data

        with monkeypatch.context() as change:
            change.setattr(store, "driver_photo", withdraw)
            assert outside.get(ref).status_code == 404
        share(kim)
        assert outside.get(ref).content == PNG
        # The answer has already left the Pi when the cloud logs out the viewer.
        relay: Relay = cloud.app.state.relay  # type: ignore[attr-defined]
        ask = relay.ask

        async def sign_out(*args: Any, **kwargs: Any) -> sync.RelayAnswer:
            answer = await ask(*args, **kwargs)
            assert answer.map_photo
            assert outside.post("/api/hub/logout").is_success
            return answer

        monkeypatch.setattr(relay, "ask", sign_out)
        assert outside.get(ref).status_code == 404
        assert outside.get(MAP).json()["icons"] == []


def test_station_requests_pass_the_photos_left_in_the_queue() -> None:
    relay = Relay()
    link = MapLink("pi", MEET, datetime.now(UTC))

    async def scenario() -> None:
        await relay.take("pi", 0, reader=link)
        maps = [
            sync.RelayCall(
                id=f"photo-{n}",
                kind=sync.RelayKind.DRIVER_MAP,
                map_read=sync.MapRead(meet=MEET, revision="a" * 64, photo="b" * 64),
            )
            for n in range(40)
        ]
        station = sync.RelayCall(id="station", kind=sync.RelayKind.SNAPSHOT, place="p1")
        waiting = [
            asyncio.create_task(relay.ask("pi", call, timeout=2, link=link)) for call in maps
        ]
        await asyncio.sleep(0)
        first = await relay.take("pi", 0, reader=link)
        assert 0 < len(first) <= 32
        snap = asyncio.create_task(relay.ask("pi", station, timeout=2))
        await asyncio.sleep(0)
        assert await relay.take("pi", 0, reader=link) == [station]
        assert relay.answer("pi", sync.RelayAnswer(id=station.id, status=200))
        assert (await snap).status == 200
        for call in first:
            assert relay.answer("pi", sync.RelayAnswer(id=call.id, status=404), sender=link)
        rest = await relay.take("pi", 0, reader=link)
        assert first + rest == maps
        for call in rest:
            assert relay.answer("pi", sync.RelayAnswer(id=call.id, status=404), sender=link)
        assert all(answer.status == 404 for answer in await asyncio.gather(*waiting))

    asyncio.run(scenario())


def test_slow_map_photos_leave_room_for_stations_on_the_pi(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Forty photo calls can arrive before thirty stations and a control request. Keep
    the workers busy by hand, including calls the cloud has already stopped waiting for."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    service = follower(pi)
    [reach] = service.links.reaches()
    pending: dict[str, Any] = {}
    sent: dict[str, int] = {}
    batch: list[sync.RelayCall] = []

    class Slow:
        def __init__(self, *, target: Any, args: tuple[Any, sync.RelayCall], daemon: bool) -> None:
            self.call = args[1]
            self.execute = lambda: target(*args)

        def start(self) -> None:
            pending[self.call.id] = self.execute

    def wire(
        method: str, url: str, headers: Any, body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if method == "GET":
            return 200, sync.RelayCalls(calls=batch).model_dump_json().encode()
        assert body
        answer = sync.RelayAnswer.model_validate_json(body)
        sent[answer.id] = answer.status
        return 200, b""

    def photos(wave: int) -> list[sync.RelayCall]:
        return [
            sync.RelayCall(
                id=f"photo-{wave}-{n}",
                kind=sync.RelayKind.DRIVER_MAP,
                map_read=sync.MapRead(meet=MEET, revision="a" * 64, photo="b" * 64),
            )
            for n in range(40)
        ]

    monkeypatch.setattr("synk.follower.Thread", Slow)
    monkeypatch.setattr(service, "call", wire)
    monkeypatch.setattr(service, "station", lambda call: sync.RelayAnswer(id=call.id, status=200))
    monkeypatch.setattr(
        service, "driver_map", lambda call: sync.RelayAnswer(id=call.id, status=404)
    )
    batch = photos(1)
    assert service.relay(reach, 0) == 40
    assert "photo-1-0" in pending
    batch = [
        sync.RelayCall(id=f"station-{n}", kind=sync.RelayKind.REVISION, place=f"p{n}", wait=1)
        for n in range(30)
    ]
    assert service.relay(reach, 0) == 30
    assert {call.id for call in batch} <= pending.keys()
    batch = photos(2)
    assert service.relay(reach, 0) == 40
    batch = [sync.RelayCall(id="station-now", kind=sync.RelayKind.SNAPSHOT, place="p1")]
    assert service.relay(reach, 0) == 1
    assert len(pending) <= 64
    pending.pop("station-now")()
    assert sent["station-now"] == 200
    for finish in pending.values():
        finish()
    pending.clear()
    batch = photos(3)[:1]
    service.relay(reach, 0)
    pending.pop("photo-3-0")()
    assert sent["photo-3-0"] == 404


@pytest.mark.parametrize("upgrade", [True, False])
def test_an_outstanding_fetch_cannot_overrule_the_reconnected_pi(upgrade: bool) -> None:
    relay = Relay()
    link = MapLink("pi", MEET, datetime.now(UTC))
    old, new = (None, link) if upgrade else (link, None)
    call = sync.RelayCall(id="call-1", kind=sync.RelayKind.CONNECTION, client_id="tkl-1")

    async def scenario() -> None:
        # The old process left a long-poll behind. Only its successor is listening.
        relay.leading(link, "run")
        waiting = asyncio.create_task(relay.take("pi", 0.15, reader=old))
        await asyncio.sleep(0)
        assert relay.map_link(MEET, "run") == old
        assert await relay.take("pi", 0, reader=new) == []
        assert relay.map_link(MEET, "run") == new
        asked = asyncio.create_task(relay.ask("pi", call, timeout=2))
        assert await waiting == []
        assert relay.map_link(MEET, "run") == new
        assert await relay.take("pi", 0, reader=new) == [call]
        reply = sync.RelayAnswer(id=call.id, status=200)
        assert relay.answer("pi", reply)
        assert await asked == reply

    asyncio.run(scenario())


def test_an_old_pi_or_another_meets_key_cannot_read_or_answer_for_the_leader() -> None:
    relay = Relay()
    link = MapLink("pi", MEET, datetime.now(UTC))
    other = MapLink("pi", "annan-traff", link.linked)
    renewed = MapLink("pi", MEET, link.linked + timedelta(seconds=1))
    read = sync.MapRead(meet=MEET, revision="a" * 64)
    call = sync.RelayCall(id="map1", kind=sync.RelayKind.DRIVER_MAP, map_read=read)
    data = sync.RelayAnswer(id=call.id, status=200, map_photo=base64.b64encode(PNG).decode())

    async def scenario() -> None:
        await relay.take("pi", 0)
        relay.leading(link, "run")
        assert relay.map_link(MEET, "run") is None
        await relay.take("pi", 0, reader=link)
        assert relay.map_link(MEET, "run") == link
        assert relay.map_link(MEET, "other") is None
        ask = asyncio.create_task(relay.ask("pi", call, timeout=1, link=link))
        await asyncio.sleep(0)
        assert await relay.take("pi", 0) == []
        assert await relay.take("pi", 0, reader=other) == []
        assert await relay.take("pi", 0, reader=renewed) == []
        assert await relay.take("pi", 0, reader=link) == [call]
        for wrong in (None, other, renewed):
            assert not relay.answer("pi", data, sender=wrong)
        assert relay.answer("pi", data, sender=link)
        assert await ask == data
        assert not relay.answer("pi", data, sender=link)
        with pytest.raises(NoAnswer):
            await relay.ask("pi", call, timeout=0.01, link=link)
        assert await relay.take("pi", 0, reader=link) == []
        # An ambiguous takeover never picks whichever Pi happened to call last.
        relay.leading(MapLink("pi2", MEET, link.linked), "run")
        assert relay.map_link(MEET, "run") is None

    asyncio.run(scenario())


def test_untrusted_or_obsolete_answers_are_hidden(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi, kim = pair(cloud, tmp_path)
    share(kim)
    origin = follower(pi).driver_map
    assert origin is not None
    with relaying(pi, cloud):
        ref = cloud.get(MAP).json()["icons"][0]["photo"]

        def answer(call: sync.RelayCall) -> sync.RelayAnswer:
            assert call.map_read
            result = origin(call)
            if call.map_read.photo:
                return result.model_copy(update={"map_photo": base64.b64encode(b"<svg/>").decode()})
            return result.model_copy(
                update={
                    "map_icons": [
                        sync.MapIcon.model_validate(
                            {**item.model_dump(), "name": "Kim Ek", "url": "https://example.test"}
                        )
                        for item in result.map_icons
                    ]
                }
            )

        with monkeypatch.context() as change:
            change.setattr(follower(pi), "driver_map", answer)
            assert cloud.get(ref).status_code == 404
            (icon,) = cloud.get(MAP).json()["icons"]
            assert set(icon) == {"place", "initials", "fading", "photo"}
        relay: Relay = cloud.app.state.relay  # type: ignore[attr-defined]
        ask = relay.ask

        async def changed(*args: Any, **kwargs: Any) -> sync.RelayAnswer:
            result = await ask(*args, **kwargs)
            assert result.map_icons
            relay.leading(kwargs["link"], "another-run")
            return result

        monkeypatch.setattr(relay, "ask", changed)
        assert cloud.get(MAP).json()["icons"] == []


def test_reads_reuse_the_run_but_never_a_previous_consent(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi, kim = pair(cloud, tmp_path)
    share(kim)
    with relaying(pi, cloud):
        ref = cloud.get(MAP).json()["icons"][0]["photo"]
        replays = 0
        replay = PreviewStore._replay

        def count(store: PreviewStore, *args: Any, **kwargs: Any) -> Any:
            nonlocal replays
            replays += 1
            return replay(store, *args, **kwargs)

        monkeypatch.setattr(PreviewStore, "_replay", count)
        assert cloud.get(ref).content == PNG
        assert cloud.get(MAP).json()["icons"][0]["photo"] == ref
        assert replays == 0
        # A map choice is outside the drift log. Re-using the same replay must
        # never mean re-using the choice that was current when the log was read.
        share(kim, False)
        assert cloud.get(ref).status_code == 404
        assert not cloud.get(MAP).json()["icons"]


def test_only_the_present_checkin_and_the_same_link_can_supply_a_photo(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pi, kim = pair(cloud, tmp_path)
    share(kim)
    with relaying(pi, cloud):
        first = cloud.get(MAP).json()["icons"][0]["photo"]
        assert kim.post(API + "/checkin", json={"place": "p3"}).is_success
        assert follower(pi).push() is not None
        assert cloud.get(first).status_code == 404
        (seen,) = cloud.get(MAP).json()["icons"]
        assert seen["place"] == "p3" and seen["photo"] != first
        with monkeypatch.context() as change:
            # Even a responding station relay is insufficient without a recent drift sync.
            change.setattr("synk.relay.MAP_CONTACT", 0.0)
            assert cloud.get(MAP).json()["icons"] == []
            assert cloud.get(seen["photo"]).status_code == 404
        assert cloud.get(seen["photo"]).content == PNG
    assert follower(cloud).links.revoke(MEET, follower(pi).links.hub_id())
    assert cloud.get(MAP).json()["icons"] == []
    assert cloud.get(seen["photo"]).status_code == 404
