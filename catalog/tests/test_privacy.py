"""Integritetshändelserna (CAT-192): a person's consents, exports and removals, each with when.
They are the person's own, come with the person's export and go with the account (CAT-193)."""

from __future__ import annotations

from uuid import UUID

from catalog.tests.test_export import API, made, opened, world
from catalog.tests.test_pictures import World
from catalog.tests.test_sharing import A, B

__all__ = ["world"]


def test_an_export_and_a_removal_are_the_persons_events(world: World) -> None:
    _, first = opened(world.a)
    assert first.privacy == [], "the first export has none before it"
    vehicle = made(world.a, "Gbs", "3087")
    version = world.a.get(f"{API}/vehicles/{vehicle}").json()["version"]
    gone = world.a.delete(f"{API}/vehicles/{vehicle}", params={"version": version})
    assert gone.status_code == 200, gone.text
    _, data = opened(world.a)
    assert [event.kind for event in data.privacy] == ["account_export", "vehicle_removed"]
    assert data.privacy[0].at < data.privacy[1].at
    # Nothing about the vehicle is kept: only that something was removed, and when.
    assert "3087" not in data.model_dump_json()


def test_a_refused_export_and_a_refused_removal_are_no_events(world: World) -> None:
    vehicle = made(world.a, "Gbs", "3087")
    assert world.b.get(f"{API}/export?fleet={A}").status_code == 404
    assert world.a.delete(f"{API}/vehicles/{vehicle}", params={"version": 99}).status_code == 409
    assert opened(world.a)[1].privacy == []
    assert opened(world.b)[1].privacy == []


def test_the_events_belong_to_the_one_who_did_it(world: World) -> None:
    opened(world.b)
    assert opened(world.a)[1].privacy == []
    _, own = opened(world.b)
    assert own.owner == UUID(B)
    assert [event.kind for event in own.privacy] == ["account_export"]
