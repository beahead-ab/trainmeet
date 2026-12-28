"""A fresh Provbanan package and a station command for Drift tests."""

from __future__ import annotations

from datetime import datetime
from importlib.resources import files
from uuid import uuid4

from contracts import station
from contracts.meet import MeetPackage
from drift.engine import Drift


def provbanan() -> MeetPackage:
    raw = files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    return MeetPackage.model_validate_json(raw)


def send(
    drift: Drift, place: str, action: station.Action, when: datetime, **payload: object
) -> None:
    drift.command(
        station.Command(
            message_id=uuid4().hex,
            client_id=f"tkl-{place}",
            place=place,
            context=drift.context,
            action=action,
            payload=payload,
        ),
        when,
    )
