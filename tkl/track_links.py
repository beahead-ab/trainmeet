"""Translate a track only at the boundary between the plan and TKL (H27)."""

from contracts import station


def outside_track(snapshot: station.Snapshot | None, name: str | None) -> str | None:
    """Older hubs provided no links. Never guess a track that is being asked about."""
    if snapshot is None or name is None:
        return name
    if not snapshot.track_map and not snapshot.track_questions:
        return name
    return snapshot.track_map.get(name)


def plan_track(snapshot: station.Snapshot, track_id: str) -> str | None:
    """The inverse need not be unique. Two names for one id need a human choice."""
    if not snapshot.track_map and not snapshot.track_questions:
        return track_id
    names = [name for name, linked in snapshot.track_map.items() if linked == track_id]
    return names[0] if len(names) == 1 else None
