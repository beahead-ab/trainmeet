"""The train of a refused command in Logg (#372): only when the command surely names one."""

import sqlite3
from datetime import UTC, datetime
from importlib.resources import files
from pathlib import Path
from typing import Any

import pytest

from contracts import drift, station
from contracts.meet import MeetPackage
from contracts.station import Action
from drift.engine import Drift
from drift.store import PreviewStore

NOW = datetime(2026, 12, 25, tzinfo=UTC)


def package() -> MeetPackage:
    raw = files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    return MeetPackage.model_validate_json(raw)


def command(
    state: Drift, place: str, action: Action, *, stale: bool = False, **payload: Any
) -> station.Command:
    context = state.context
    if stale:
        context = context.model_copy(update={"version": context.version + 1})
    return station.Command(
        message_id=f"m-{action.value}-{len(state.history)}",
        client_id="tkl",
        place=place,
        context=context,
        action=action,
        payload=payload,
    )


@pytest.fixture
def state() -> Drift:
    state = Drift(package(), [], now=NOW)
    state.start(NOW)
    return state


def test_a_call_or_a_clearance_names_its_train(state: Drift) -> None:
    ask = command(
        state,
        "nby",
        Action.CLEARANCE_REQUEST,
        call="t101-nby",
        section="s-nby-asn",
        clearance_id="c1",
    )
    assert state.train_of(ask) == "101"
    state.command(ask, NOW)
    # Two trains at the same place are told apart by the command, never by the place.
    assert state.train_of(command(state, "asn", Action.TRAIN_ARRIVED, call="t101-asn")) == "101"
    assert state.train_of(command(state, "asn", Action.TRAIN_ARRIVED, call="t102-asn")) == "102"
    answer = command(state, "asn", Action.CLEARANCE_RESPONSE, clearance_id="c1", approved=True)
    assert state.train_of(answer) == "101"
    assert state.train_of(command(state, "nby", Action.CLEARANCE_CANCEL, clearance_id="c1")) == (
        "101"
    )


def test_a_line_message_names_the_train_it_was_sent_for(state: Drift) -> None:
    sent = state.command(
        command(state, "nby", Action.LINE_AVAILABLE_PUBLISH, call="t102-nby", section="s-nby-asn"),
        NOW,
    )
    assert sent.revision
    seen = command(state, "asn", Action.LINE_AVAILABLE_ACKNOWLEDGE, message_id=sent.revision.key)
    assert state.train_of(seen) == "102"


@pytest.mark.parametrize(
    ("action", "payload"),
    [
        (Action.TRAIN_DEPARTED, {"call": "nowhere"}),
        (Action.CLEARANCE_CANCEL, {"clearance_id": "unknown"}),
        (Action.LINE_AVAILABLE_ACKNOWLEDGE, {"message_id": "unknown"}),
        (Action.TRAIN_LOOKUP, {"train_number": "999"}),
        (Action.ROUTE_CANCEL, {"request_id": "unknown"}),
        (Action.PLACE_LEAVE, {}),
        (Action.SECTION_OCCUPANCY, {"section": "s-nby-asn", "occupied": True}),
    ],
)
def test_a_command_that_names_no_known_train_has_none(
    state: Drift, action: Action, payload: dict[str, Any]
) -> None:
    assert state.train_of(command(state, "nby", action, **payload)) is None


def test_a_command_for_another_version_never_borrows_this_plans_train(state: Drift) -> None:
    old = command(state, "nby", Action.TRAIN_DEPARTED, stale=True, call="t101-nby")
    assert state.train_of(old) is None


def test_a_number_two_trains_share_is_not_sure() -> None:
    plan = package()
    other = plan.trains[1].model_copy(update={"number": "101"})
    state = Drift(
        plan.model_copy(update={"trains": [plan.trains[0], other, *plan.trains[2:]]}), [], now=NOW
    )
    state.start(NOW)
    assert state.train_of(command(state, "nby", Action.TRAIN_LOOKUP, train_number="101")) is None
    # The call still says which of them, and Logg shows its number.
    assert state.train_of(command(state, "nby", Action.TRAIN_DEPARTED, call="t102-nby")) == "101"


def test_the_train_is_kept_over_a_restart_and_older_rows_have_none(tmp_path: Path) -> None:
    path = tmp_path / "run.db"
    store = PreviewStore(path, package())
    run = store.start()
    with sqlite3.connect(path) as db:
        # A file saved before the train was kept, with an old refusal for a known call.
        db.execute("ALTER TABLE drift_refusal DROP COLUMN train_number")
        db.execute(
            "INSERT INTO drift_refusal VALUES "
            "(?, ?, '06:00', 'tkl', 'nby', 'train.departed', NULL, 'Nej', 0)",
            (run, NOW.timestamp()),
        )
    store = PreviewStore(path, package())
    client = store.connect(
        station.ConnectRequest(kind=station.ClientKind.TKL, name="TKL Norrby", software="prov 1"),
        here=True,
    )
    store.approve(run, drift.Approve(client_id=client.client_id, places=["nby"]))
    key = store.connection(client.client_id).key
    assert key
    for i, payload in enumerate([{"call": "t101-nby"}, {"call": "t102-nby"}, {"call": "x"}]):
        reply = store.station_command(
            key,
            station.Command(
                message_id=f"message-{i}",
                client_id=client.client_id,
                place="nby",
                context=store.state(run).context,
                action=Action.TRAIN_DEPARTED,
                payload=dict(payload),
            ),
        )
        assert reply.status == station.ReplyStatus.REJECTED
    rows = PreviewStore(path, package()).refusals(run)
    assert [r.train_number for r in rows] == [None, "102", "101", None]
