"""H27: Planering and Drift recognise the very same names on an outside."""

from contracts.station_outside import StationOutside


def track_name(name: str) -> str:
    return name.casefold().removeprefix("spår ").strip()


def station_track(name: str, outside: StationOutside) -> str | None:
    key = track_name(name)
    matches = [t.id for t in outside.tracks if key in (t.id.casefold(), track_name(t.label))]
    return matches[0] if len(matches) == 1 else None
