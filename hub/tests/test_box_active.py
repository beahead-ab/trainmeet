"""BOX-22. Two departures on the same display, and two boxes serving one place."""

from typing import Any

import pytest

from contracts.meet import MeetPackage
from contracts.terminal import Frame
from drift.engine import Drift
from drift.terminal import Box
from hub.tests.test_tmbox_terminal import Lab


def at_junction() -> Lab:
    """Start 101 eastbound and 102 westbound at the same place."""
    lab = Lab()
    for train in lab.package.trains:
        if train.number in ("101", "102"):
            first = next(i for i, call in enumerate(train.calls) if call.place == "asn")
            train.calls[:] = train.calls[first:]
            train.calls[0] = train.calls[0].model_copy(update={"arrival": None})
    lab.package.duties.clear()
    lab.package.turns.clear()
    lab.package = MeetPackage.model_validate_json(lab.package.model_dump_json())
    lab.drift = Drift(lab.package, [], now=lab.now)
    lab.drift.start(lab.now)
    lab.add("mla")
    return lab


def next_to_leave(lab: Lab, number: str, to: str, *, clear: bool = True) -> None:
    lab.lookup(number, "asn")
    if clear:
        lab.accept(to, "#")
    lab.accept("asn", "B")


@pytest.fixture
def ready() -> Lab:
    lab = at_junction()
    next_to_leave(lab, "101", "mla")
    next_to_leave(lab, "102", "nby")
    return lab


def active(lab: Lab, key: str, number: str, position: int) -> dict[str, Any]:
    frame: dict[str, Any] = lab.accept("asn", key)["frame"]
    assert number in frame["lines"][0]
    assert frame["active"] == {"count": 2, "position": position}
    assert frame["lines"][-1].endswith("06:00")
    return frame


def test_pending_outbound_waits_behind_a_cleared_train() -> None:
    lab = at_junction()
    assert lab.frame("asn")["active"]["count"] == 0
    next_to_leave(lab, "101", "mla", clear=False)
    assert lab.frame("mla")["active"]["count"] == 0
    assert lab.frame("mla")["requests"]["count"] == 1
    next_to_leave(lab, "102", "nby")
    assert active(lab, "B", "102", 1)["keys"]["#"]["acts"]
    assert "#" not in active(lab, "D", "101", 2)["keys"]


def test_navigation_does_not_send_a_train(ready: Lab) -> None:
    before = ready.kinds()
    active(ready, "C", "102", 2)
    active(ready, "D", "101", 1)
    active(ready, "C", "102", 2)
    ready.accept("asn", "B")
    active(ready, "D", "101", 1)
    ready.accept("asn", "B")
    ready.accept("asn", "#")
    assert ready.boxes["asn"].screen == "browse"
    assert ready.kinds() == before


def test_departure_never_sends_the_next_train_even_after_reordering(ready: Lab) -> None:
    first = active(ready, "B", "101", 1)
    key = {"command_id": "send-101", "view_token": first["view_token"]}
    result = ready.send("asn", "#", **key)
    assert result["status"] == "accepted"
    after = result["frame"]
    assert "101" in after["lines"][0]
    assert after["active"] == {"count": 2, "position": 2}
    assert "#" not in after["keys"]
    sent = ready.kinds()
    assert ready.send("asn", "#", **key)["status"] == "duplicate"
    assert ready.send("asn", "#")["status"] == "rejected"
    assert active(ready, "D", "102", 1)["keys"]["#"]["acts"]
    assert ready.kinds() == sent


def test_withdrawal_on_a_second_box_never_retargets_the_first(ready: Lab) -> None:
    ready.boxes["other"] = Box(client_id="extra", name="Box 2")
    ready.view().assign(ready.boxes["other"], "asn")
    old = active(ready, "B", "101", 1)
    other = ready.accept("other", "B")["frame"]
    assert "101" in other["lines"][0]
    before = ready.kinds()
    ready.accept("other", "*")
    ready.accept("other", "*")
    assert ready.boxes["other"].screen == "active"
    assert ready.kinds() == before
    ready.accept("other", "*")
    ready.accept("other", "#")
    frame = ready.frame("asn")
    assert "LÄGET ÄNDRAT" in frame["lines"][0]
    assert frame["active"] == {"count": 1, "position": 0}
    assert "#" not in frame["keys"]
    withdrawn = ready.kinds()
    assert ready.send("asn", "#", view_token=old["view_token"])["status"] == "rejected"
    assert ready.send("asn", "#")["status"] == "rejected"
    assert "102" in ready.accept("asn", "D")["frame"]["lines"][0]
    assert ready.kinds() == withdrawn


@pytest.mark.parametrize("language", ["sv", "en", "de", "da", "nb"])
@pytest.mark.parametrize(("cols", "rows"), [(16, 2), (20, 4)])
def test_both_train_numbers_survive_all_sizes_and_languages(
    ready: Lab, language: str, cols: int, rows: int
) -> None:
    box = ready.boxes["asn"]
    box.language, box.cols, box.rows = language, cols, rows
    for key, number, counter in [("B", "101", "1/2"), ("C", "102", "2/2")]:
        ack = ready.send("asn", key)
        assert ack["status"] == "accepted"
        frame = Frame.model_validate(ack["frame"])
        assert len(frame.lines) == rows
        assert all(len(line) == cols for line in frame.lines)
        assert frame.lines[-1].endswith("06:00")
        assert counter in frame.lines[0] and number in frame.lines[0]
        assert all(k.short for k in frame.keys.values())


def test_incoming_request_goes_to_a_then_the_moving_train_is_second_under_b() -> None:
    lab = at_junction()
    next_to_leave(lab, "101", "mla")
    lab.lookup("4501")
    frame = lab.frame("asn")
    assert frame["requests"]["count"] == frame["active"]["count"] == 1
    assert "4501" in frame["lines"][0] and frame["keys"]["#"]["label"] == "Ge klart"
    lab.accept("asn", "#")
    lab.accept("nby", "#")
    overview = lab.accept("asn", "*")["frame"]
    assert overview["lines"][0] == "Nby▶4501 101>Mlå"
    first = active(lab, "B", "101", 1)
    assert first["keys"]["#"]["label"] == "Rapportera avgång"
    second = active(lab, "C", "4501", 2)
    assert second["keys"]["#"]["label"] == "Rapportera ankomst"
    receipt = lab.accept("asn", "#")["frame"]
    assert receipt["lines"][0].strip() == "4501 ANK SP1"
    assert receipt["active"]["count"] == 1
    assert lab.kinds().count("train.departed") == 1
