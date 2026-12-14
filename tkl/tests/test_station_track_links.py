"""H27: the station and its Stream Deck use station ids, Drift uses plan names."""

from contracts import station
from contracts.station_outside import RemoteRoute, RouteDirection, StationOutside
from contracts.tkl import TklReport, TklReportKind
from tkl.hub_reports import plan
from tkl.station_remote import Setup, wants_of
from tkl.tests.test_deck_logic import provbanan, snapshot


def train() -> station.Snapshot:
    original = snapshot()
    return original.model_copy(
        update={
            "track_map": {"L": "2", "2": "1"},
            "calls": [original.calls[0].model_copy(update={"planned_track": "L", "track": "L"})],
            "on_the_way": [original.on_the_way[0].model_copy(update={"planned_track": "L"})],
        }
    )


def test_track_l_is_track_2_on_the_deck() -> None:
    scene = provbanan()
    scene.snapshot = train()
    entry, exit_ = scene.world().daily
    assert (entry.origin, entry.goal, exit_.origin, exit_.goal) == ("O", "2", "2", "V")
    scene.it.put_train("41", exit="O")
    assert scene.faces(scene.deck())[0].top == "O → 2"


def test_local_automatic_route_uses_the_link_and_waits_for_an_unresolved_track() -> None:
    station_outside = StationOutside.model_validate(
        {
            "station_id": "test",
            "name": "Provby",
            "tracks": [{"id": "1", "label": "Spår 1"}, {"id": "2", "label": "Spår 2"}],
            "exits": [{"id": "o", "side": "right"}, {"id": "v", "side": "left"}],
        }
    )
    route = RemoteRoute(
        id="r", start="In", end="Två", exit="o", track="2", direction=RouteDirection.IN
    )
    setup = Setup([route], [], station_outside)
    linked = train()
    assert [w.route.track for w in wants_of(linked, setup)] == ["2"]
    raw = snapshot()
    [call] = raw.calls
    question = station.TrackQuestion(
        place=raw.place.place,
        station_id="test",
        reference="old",
        track="2",
        alternatives=station_outside.tracks,
    )
    pending = raw.model_copy(update={"track_questions": [question]})
    assert not wants_of(pending, setup)
    assert wants_of(raw, setup), "A hub without support for H27 keeps the old behaviour"
    going = linked.model_copy(
        update={
            "on_the_way": [],
            "calls": [
                call.model_copy(
                    update={
                        "track": "L",
                        "departure_state": station.DepartureState.CLEARED,
                    }
                )
            ],
            "clearances": snapshot(arrived=True, cleared=True).clearances,
        }
    )
    out = route.model_copy(update={"direction": RouteDirection.OUT, "exit": "v"})
    assert [w.route.track for w in wants_of(going, Setup([out], [], station_outside))] == ["2"]


def test_arrival_on_station_track_2_reports_l_and_never_guesses_between_two_names() -> None:
    seen = train()
    report = TklReport(kind=TklReportKind.ARRIVED, call="c41", train_number="41", track="2")
    claim = plan(seen, report)
    assert not isinstance(claim, str)
    assert claim[1] == {"call": "c41", "track": "L"}
    standing = seen.model_copy(
        update={
            "on_the_way": [],
            "calls": [
                seen.calls[0].model_copy(
                    update={"track": "2", "allowed_actions": [station.Action.TRAIN_TRACK_CHANGE]}
                )
            ],
        }
    )
    changed = plan(standing, report)
    assert not isinstance(changed, str)
    assert changed[:2] == (station.Action.TRAIN_TRACK_CHANGE, {"call": "c41", "track": "L"})
    ambiguous = seen.model_copy(update={"track_map": {"L": "2", "M": "2"}})
    refused = plan(ambiguous, report)
    assert isinstance(refused, str) and "Klarering" in refused
