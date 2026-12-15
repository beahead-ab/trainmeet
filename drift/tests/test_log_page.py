"""Incremental log reads (#526) must not hold the writer or depend on wall time."""

from datetime import datetime, timedelta
from importlib.resources import files
from pathlib import Path

import pytest

from contracts import drift as events
from contracts import station
from contracts.meet import MeetPackage
from drift.engine import Drift
from drift.store import PreviewStore
from drift.tests.test_reminders import request
from drift.tests.test_tracks import send


@pytest.fixture
def store(tmp_path: Path) -> PreviewStore:
    pkg = MeetPackage.model_validate_json(
        files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    )
    return PreviewStore(tmp_path / "run.db", pkg)


def test_log_does_not_take_a_write_lock_even_on_the_initial_request(store: PreviewStore) -> None:
    run = store.start()
    with store._transaction():
        rows, marker, continued = store.log_page(run)
        assert not continued and [e.seq for e in rows] == [1]
        assert store.log_page(run, cursor=marker) == ([], marker, True)


def test_track_and_flags_append_without_replaying_the_plan(
    store: PreviewStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = store.start()
    query = {"place": "asn", "number": "101"}
    _, cursor, _ = store.log_page(run, **query)

    def prepare(engine: Drift, now: datetime) -> None:
        send(engine, "nby", station.Action.TRAIN_POSITION_SET, call="t101-nby", value=True)
        send(engine, "nby", station.Action.TRAIN_TRACK_CHANGE, call="t101-nby", track="3")

    store.drive(run, prepare)

    def fail(*args: object, **kwargs: object) -> None:
        pytest.fail("Recorded calls do not need the current plan")

    monkeypatch.setattr(store, "_load", fail)
    rows, marker, continued = store.log_page(run, cursor=cursor, **query)
    assert continued and marker != cursor
    assert [event.kind.value for event in rows] == ["train.track_changed", "train.positioned"]
    assert store.log_page(run, cursor=marker, **query) == ([], marker, True)


def test_only_new_rows_after_reconnect_including_both_ends_and_no_hits(
    store: PreviewStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = store.start()

    def ask(engine: Drift, now: datetime) -> None:
        engine.control_clock(events.ClockControl(action=events.ClockAction.START), now)
        request(engine, now)

    store.drive(run, ask)
    queries = [{}, {"place": "nby"}, {"place": "asn", "number": "101"}, {"number": "missing"}]
    pages = [store.log_page(run, **q) for q in queries]
    store.drive(run, lambda engine, now: engine.remind(now + timedelta(minutes=3)))
    store.drive(run, lambda engine, now: engine.remind(now + timedelta(minutes=6)))
    again = PreviewStore(store.path, store.package)

    def fail(*args: object, **kwargs: object) -> None:
        pytest.fail("No full replay for unchanged log or two recorded reminders")

    monkeypatch.setattr(again, "_load", fail)
    for query, (old, cursor, _) in zip(queries, pages, strict=True):
        extra, marker, continued = again.log_page(run, cursor=cursor, **query)
        assert continued and marker != cursor
        assert [e.seq for e in extra] == ([] if query.get("number") == "missing" else [5, 4])
        assert extra + old == store.log(run, **query)
        assert again.log_page(run, cursor=marker, **query) == ([], marker, True)
    assert not again.log_page(run, cursor=pages[0][1], number="101")[2]


def test_a_fork_wrong_scope_and_plan_change_replace_the_selection(store: PreviewStore) -> None:
    run = store.start()
    first = store.log(run)[0]
    store.clock(run, events.ClockControl(action=events.ClockAction.START))
    _, cursor, _ = store.log_page(run)
    _, filtered, _ = store.log_page(run, number="101")
    store.clock(run, events.ClockControl(action=events.ClockAction.JUMP, time="06:20"))
    assert not store.log_page(run, number="101", cursor=filtered)[2]
    assert store.log_page(run, cursor=cursor)[2]
    alternative = Drift(store.package, [first], now=first.wall_time)
    alternative.take_over("Molnet", first.wall_time + timedelta(seconds=1))
    store.give_way(run, "Molnet", alternative.history)
    for old in (cursor, filtered, "invalid", "9" * 200 + ".bad"):
        rows, _, continued = store.log_page(run, cursor=old)
        assert not continued and rows == alternative.history[::-1]


def test_replaced_prefix_even_when_last_event_matches(store: PreviewStore) -> None:
    run = store.start()
    store.clock(run, events.ClockControl(action=events.ClockAction.START))
    store.clock(run, events.ClockControl(action=events.ClockAction.STOP))
    rows, cursor, _ = store.log_page(run)
    history = rows[::-1]
    middle = history[1]
    history[1] = middle.model_copy(update={"wall_time": middle.wall_time + timedelta(seconds=1)})
    assert store.give_way(run, "Molnet", history) == 2
    data, new, incremental = store.log_page(run, cursor=cursor)
    assert data == history[::-1] and not incremental and new != cursor
    assert store.log_page(run, cursor=new) == ([], new, True)


def test_refusals_replace_at_limit_even_with_equal_times(
    store: PreviewStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("drift.store.MAX_REFUSALS", 2)
    run = store.start()
    engine = store.state(run)
    when = engine.history[0].wall_time
    _, marker, _ = store.refusal_page(run)
    for button in ("a", "b", "c"):
        with store._transaction() as db:
            store._refused(db, run, engine, when, "box", "asn", button, None, "Nej")
        rows, updated, continued = store.refusal_page(run, marker)
        assert not continued and updated != marker
        assert store.refusal_page(run, updated) == ([], updated, True)
        marker = updated
    assert [row.what for row in rows] == ["c", "b"]
