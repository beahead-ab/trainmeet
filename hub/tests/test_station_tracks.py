"""H27, TRAFIK-05. A plan calls the track 1, the station calls it Västra."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from hub.tests.start import start_meet
from hub.tests.test_interrupted import events, interrupted
from hub.tests.test_station_exits import API, MELLANA, ON_THE_MEET, connect, made, meet

__all__ = ["made", "meet"]

CLIENTS = "/api/drift/1/clients"
OUTSIDE = {
    **MELLANA,
    "tracks": [{"id": "v", "label": "Västra"}, {"id": "o", "label": "Östra"}],
}


class Station:
    def __init__(
        self,
        hub: TestClient,
        *,
        outside: dict[str, Any] = OUTSIDE,
        places: tuple[str, ...] = ("mla",),
    ) -> None:
        self.hub = hub
        self.client = TestClient(hub.app, client=ON_THE_MEET)
        joined = connect(self.client, outside=outside)
        joined.raise_for_status()
        self.id = joined.json()["client_id"]
        approved = hub.post(CLIENTS + "/approve", json={"client_id": self.id, "places": places})
        approved.raise_for_status()
        self.approved = approved.json()
        key = self.client.get(f"{API}/connect/{self.id}").json()["key"]
        self.headers = {"Authorization": "Bearer " + key}

    def snapshot(self, place: str = "mla") -> dict[str, Any]:
        response = self.client.get(f"{API}/places/{place}", headers=self.headers)
        response.raise_for_status()
        data: dict[str, Any] = response.json()
        return data

    def send(self, body: dict[str, Any], place: str = "mla") -> Response:
        response: Response = self.client.post(
            f"{API}/places/{place}/tracks", headers=self.headers, json=body
        )
        return response

    def dispatch(self, body: dict[str, Any], place: str = "mla") -> Response:
        response: Response = self.hub.post(
            CLIENTS + "/track", json={"client_id": self.id, "place": place, "answer": body}
        )
        return response


def answer(question: dict[str, Any], track_id: str = "v") -> dict[str, Any]:
    return {
        "track": question["track"],
        "station_id": question["station_id"],
        "reference": question["reference"],
        "track_id": track_id,
    }


@pytest.mark.parametrize("dispatcher", [True, False])
def test_either_side_can_answer_and_the_first_answer_stands(
    meet: TestClient, dispatcher: bool
) -> None:
    station = Station(meet)
    before = station.snapshot()
    questions = before["track_questions"]
    assert station.approved["track_questions"] == questions
    assert [q["track"] for q in questions] == ["1", "2"]
    first, second = questions
    assert first["place"] == "mla" and first["station_id"] == "mellana"
    assert first["alternatives"] == OUTSIDE["tracks"]
    assert first["suggested"] is None
    assert before["track_map"] == {}
    send, other = (
        (station.dispatch, station.send) if dispatcher else (station.send, station.dispatch)
    )
    assert send(answer(first)).status_code == 200
    assert other(answer(first)).status_code == 200
    assert other(answer(first, "o")).status_code == 409
    after = station.snapshot()
    assert after["track_questions"] == [second]
    assert after["track_map"] == {"1": "v"}
    assert after["place_revision"] == before["place_revision"] + 1
    assert after["questions"] == before["questions"]  # The exit question is still open.
    assert other(answer(second, "o")).status_code == 200
    final = station.snapshot()
    assert final["track_map"] == {"1": "v", "2": "o"} and not final["track_questions"]
    assert [c["track"] for c in final["calls"]] == [c["track"] for c in before["calls"]]
    linked = [e for e in meet.get("/api/drift/1/log").json() if e["kind"] == "station.track_linked"]
    assert len(linked) == 2 and all(e["place"] == "mla" for e in linked)


def test_late_answer_wrong_station_or_part_and_lost_approval_do_not_change_the_map(
    meet: TestClient,
) -> None:
    station = Station(meet, places=("mla", "sjv"))
    pick = answer(station.snapshot()["track_questions"][0])
    assert station.send(pick, "sjv").status_code == 409
    assert station.dispatch(pick, "sjv").status_code == 409
    assert station.send(pick, "nby").status_code == 403
    for changed in [
        {"station_id": "annan"},
        {"reference": "old"},
        {"track": "3"},
        {"track_id": "unknown"},
    ]:
        assert station.send(pick | changed).status_code == 409
    no_pin = station.client.post(
        CLIENTS + "/track", json={"client_id": station.id, "place": "mla", "answer": pick}
    )
    assert no_pin.status_code in {401, 403}
    assert station.snapshot()["track_map"] == {}
    meet.post(CLIENTS + "/revoke", json={"client_id": station.id}).raise_for_status()
    assert station.send(pick).status_code == 401
    assert station.dispatch(pick).status_code in {401, 403, 404}


def test_no_question_for_exact_names_and_no_leakage_to_another_station(meet: TestClient) -> None:
    station = Station(meet, outside=MELLANA)
    assert not station.approved["track_questions"]
    assert station.snapshot()["track_map"] == {"1": "1", "2": "2"}
    other = Station(meet, outside={**OUTSIDE, "station_id": "annan"})
    assert len(other.snapshot()["track_questions"]) == 2


def test_a_restart_asks_again_with_a_suggestion_and_refuses_yesterdays_answer(
    meet: TestClient,
) -> None:
    station = Station(meet)
    pick = answer(station.snapshot()["track_questions"][0])
    station.send(pick).raise_for_status()
    rejoined = Station(meet)
    assert rejoined.snapshot()["track_map"] == {"1": "v"}
    start_meet(meet).raise_for_status()
    new = Station(meet)
    fresh = new.snapshot()
    assert fresh["track_map"] == {}
    first, second = fresh["track_questions"]
    assert first["suggested"] == "v" and second["suggested"] is None
    assert new.send(pick).status_code == 409
    new.dispatch(answer(first, "o")).raise_for_status()
    assert new.snapshot()["track_map"] == {"1": "o"}


def test_two_stations_and_the_dispatcher_share_one_decision(meet: TestClient) -> None:
    first, second = Station(meet), Station(meet)
    question = first.snapshot()["track_questions"][0]
    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(first.dispatch, answer(question, "o"))
        b = pool.submit(second.send, answer(question))
        assert sorted([a.result().status_code, b.result().status_code]) == [200, 409]
    agreed = first.snapshot()["track_map"]
    assert agreed in ({"1": "o"}, {"1": "v"})
    assert second.snapshot()["track_map"] == agreed
    entries = [
        e for e in meet.get("/api/drift/1/log").json() if e["kind"] == "station.track_linked"
    ]
    assert len(entries) == 1


def test_the_planners_pinned_map_overrides_the_connected_outside(meet: TestClient) -> None:
    asen = Station(
        meet,
        outside={**OUTSIDE, "name": "Åsen", "station_id": "asen"},
        places=("asn",),
    )
    before = asen.snapshot("asn")
    assert before["track_map"] == {"1": "1", "2": "2", "3": "3"}
    assert asen.approved["track_questions"] == before["track_questions"] == []
    bogus = {"station_id": "asen", "track": "1", "track_id": "v", "reference": "obsolete"}
    assert asen.send(bogus, "asn").status_code == 409
    assert asen.snapshot("asn")["track_map"] == before["track_map"]


def test_a_second_outside_cannot_replace_the_first_answer_in_the_run(meet: TestClient) -> None:
    station = Station(meet)
    chosen = station.snapshot()["track_questions"][0]
    station.send(answer(chosen)).raise_for_status()
    # Another TKL supplies an older outside with different ids for the same station.
    outdated = Station(meet, outside={**OUTSIDE, "tracks": [{"id": "n", "label": "Norra"}]})
    other = outdated.snapshot()["track_questions"][0]
    assert other["reference"] != chosen["reference"]
    assert other["missing_track"] == "v"
    assert other["suggested"] is None
    assert outdated.send(answer(other, "n")).status_code == 409
    # Even though there is now a literal "1", the run is using "v".
    again = Station(meet, outside=MELLANA)
    same = again.snapshot()
    assert same["track_map"] == {"2": "2"}
    assert same["track_questions"][0]["missing_track"] == "v"
    assert again.send(answer(same["track_questions"][0], "1")).status_code == 409
    # When v is still present the TKL must follow the first answer as well.
    compatible = Station(
        meet, outside={**OUTSIDE, "tracks": [*OUTSIDE["tracks"], *MELLANA["tracks"]]}
    )
    assert compatible.snapshot()["track_map"] == {"1": "v", "2": "2"}
    assert station.snapshot()["track_map"] == {"1": "v"}
    linked = [e for e in meet.get("/api/drift/1/log").json() if e["kind"] == "station.track_linked"]
    assert len(linked) == 1


def test_suggestions_distinguish_a_part_from_the_main_station(meet: TestClient) -> None:
    outside = {**OUTSIDE, "parts": [{"id": "sjv", "name": "Sjövik"}]}
    station = Station(meet, outside=outside, places=("mla", "sjv"))
    home = station.snapshot()["track_questions"][0]
    part = station.snapshot("sjv")["track_questions"][0]
    assert home["track"] == part["track"] == "1"
    assert station.send(answer(part)).status_code == 409
    station.send(answer(home, "o")).raise_for_status()
    station.send(answer(part, "v"), "sjv").raise_for_status()
    start_meet(meet).raise_for_status()
    new = Station(meet, outside=outside, places=("mla", "sjv"))
    assert new.snapshot()["track_questions"][0]["suggested"] == "o"
    assert new.snapshot("sjv")["track_questions"][0]["suggested"] == "v"
    assert new.snapshot("sjv")["track_map"] == {}
    different = Station(meet, outside={**OUTSIDE, "station_id": "mellana2"})
    assert different.snapshot()["track_questions"][0]["suggested"] is None


def test_the_station_and_the_dispatcher_cannot_link_tracks_while_locked(tmp_path: Path) -> None:
    meet, _ = interrupted(tmp_path)
    station = Station(meet)
    pick = answer(station.snapshot()["track_questions"][0])
    saved = events(tmp_path)
    for send in (station.dispatch, station.send):
        assert send(pick).status_code == 409
        assert events(tmp_path) == saved
        assert station.snapshot()["track_map"] == {}
    meet.post("/api/drift/1/unlock").raise_for_status()
    station.send(pick).raise_for_status()
    assert station.snapshot()["track_map"] == {"1": "v"}
