"""#348: a version switch cut off half way, with everything around it out of step at once: the
follower gone, a client from before the switch and its late command (SYNK-10, DRIFT-21)."""

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import station
from contracts.reasons import Reason
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.start import start_meet
from hub.tests.test_home_move import publish
from hub.tests.test_planering import DRIFT, MEET, PIN
from hub.tests.test_relay import STATION, connect, manned
from hub.tests.test_synk import cloud, count, follow, follower, pi_for, started, wire  # noqa: F401
from hub.tests.test_version_switch import decision

OLD, NEW = "a" * 40, "b" * 40


def test_a_cut_off_switch_a_late_follower_and_an_old_command(
    cloud: TestClient,  # noqa: F811
    tmp_path: Path,
) -> None:
    pi = started(pi_for(cloud, tmp_path), cloud)
    assert publish(cloud, "411") == 2
    follow(pi)
    place = manned(pi)
    package = pi.get(DRIFT + "/package").json()
    number = next(
        t["number"] for t in package["trains"] if any(c["place"] == place for c in t["calls"])
    )
    client = connect(pi, STATION, pi.get(DRIFT + "/connect").json()["code"], place)
    pi.post(
        DRIFT + "/clients/approve", json={"client_id": client.client_id, "places": [place]}
    ).raise_for_status()
    key = pi.get(f"{STATION}/connect/{client.client_id}").json()["key"]
    headers = {"Authorization": f"Bearer {key}"}

    def snapshot(who: TestClient) -> station.Snapshot:
        shown = who.get(f"{STATION}/places/{place}", headers=headers)
        assert shown.status_code == 200, shown.text
        return station.Snapshot.model_validate(shown.json())

    def send(who: TestClient, context: station.MeetContext, nth: int) -> Any:
        command = {
            "message_id": f"sent-late-{nth}",
            "client_id": client.client_id,
            "place": place,
            "context": context.model_dump(mode="json"),
            "action": station.Action.TRAIN_LOOKUP.value,
            "payload": {"train_number": number},
        }
        return who.post(f"{STATION}/commands", json=command, headers=headers)

    before = snapshot(pi).context
    follower(pi).push()
    assert start_meet(cloud, meet=MEET).status_code == 201

    # The switch is written, the Pi loses its power before it is done, and the cloud has
    # heard nothing of it.
    switch = pi.post(DRIFT + "/switch", json=decision(pi)).json()
    assert switch["kind"] == "version.switched"
    store = pi.app.state.running.store  # type: ignore[attr-defined]
    run = store.current()
    with store._transaction() as db:
        db.execute("DELETE FROM preview_event WHERE run_id=? AND seq>?", (run, switch["seq"]))
    pi = TestClient(
        create_app(
            BuildInfo(version="0.1.0"),
            preview_db=tmp_path / "pi" / "p.db",
            sync_call=wire(cloud),
        )
    )
    pi.post("/api/hub/login", json={"pin": PIN}).raise_for_status()

    def both() -> list[tuple[int, str | None, str]]:
        found = []
        for who in (pi, cloud):
            now = who.get(DRIFT + "/now").json()
            found.append((now["version"], now.get("locked"), now["run_key"]))
        return found

    assert pi.get(DRIFT + "/now").json()["locked"] == "version"
    # The follower comes back to a locked Pi: the receipt is whole and both show the same.
    assert follower(pi).push() == count(pi) == count(cloud)
    assert both()[0] == both()[1] and both()[0][:2] == (2, "version")
    # The client's command from the version before moves nothing, locked or not.
    written = count(pi)
    late = station.Reply.model_validate(send(pi, before, 1).json())
    assert late.status == station.ReplyStatus.REJECTED
    assert count(pi) == written
    pi.post(DRIFT + "/unlock").raise_for_status()
    written = count(pi)
    late = station.Reply.model_validate(send(pi, before, 2).json())
    assert (late.status, late.reason) == (
        station.ReplyStatus.REJECTED,
        Reason.STALE_MEET_CONTEXT,
    )
    assert late.snapshot is not None and late.snapshot.context.version == 2
    assert count(pi) == written
    # With what the refusal said it goes on, with the key it had.
    again = station.Reply.model_validate(send(pi, late.snapshot.context, 3).json())
    assert again.status == station.ReplyStatus.ACCEPTED, again.reason
    assert follower(pi).push() == count(pi) == count(cloud)
    assert both()[0] == both()[1] and both()[0][:2] == (2, None)


@pytest.mark.parametrize("path", ["/", "/planering/", "/skarm/", "/lokforaren/", "/box/"])
def test_the_page_says_which_version_it_is_from(tmp_path: Path, path: str) -> None:
    """A page that was open, or kept in the browser, across an update can tell (#348)."""
    web = tmp_path / "web"
    for folder in ("trafikledning", "planering", "skarmar", "lokforaren", "tmbox-webb"):
        (web / folder).mkdir(parents=True)
        (web / folder / "index.html").write_text(
            '<!doctype html>\n<html lang="sv">\n  <head>\n    <title>Sidan</title>\n  </head>\n'
            "</html>\n",
            encoding="utf-8",
        )

    def page(commit: str | None) -> str:
        info = BuildInfo(version="0.1.0", commit=commit)
        hub = TestClient(create_app(info, preview_db=tmp_path / "p.db", web_root=web))
        got = hub.get(path)
        assert got.status_code == 200 and got.headers["cache-control"] == "no-cache"
        assert got.headers["content-type"].startswith("text/html")
        assert hub.head(path).status_code == 200
        return str(got.text)

    assert f'<meta name="trainmeet-build" content="{OLD}">' in page(OLD)
    assert f'<meta name="trainmeet-build" content="{NEW}">' in page(NEW)
    assert "trainmeet-build" not in page(None)
