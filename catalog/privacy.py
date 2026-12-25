"""Integritetshändelserna (CAT-192): what a person has agreed to, taken out and removed.

The consents are written where they are given (catalog/reading.py, catalog/prototype_search.py),
once per version of what was shown (CAT-142). An export and a removal are written here, each time
they happen, for the person who did it, in a club's fleet too. Only the kind and the time are
kept: never the vehicle, its number or the file. The events come with the person's own export and
go when the account is removed in ID (CAT-193).
"""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from psycopg import Connection

from contracts.catalog import PrivacyEvent


def happened(
    conn: Connection[Any], person: UUID, kind: Literal["account_export", "vehicle_removed"]
) -> None:
    """The person did this now. Without a row of their own in Catalog there is nothing to keep."""
    conn.execute(
        "INSERT INTO privacy_event (person_id, kind, version, at) "
        "SELECT o.id, %s, to_char(t.at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US'), t.at "
        "FROM owner o, (SELECT clock_timestamp() AS at) t WHERE o.id = %s "
        "ON CONFLICT DO NOTHING",
        (kind, person),
    )


def events(conn: Connection[Any], person: UUID) -> list[PrivacyEvent]:
    """The person's events, in the order they happened."""
    rows = conn.execute(
        "SELECT kind, version, at FROM privacy_event WHERE person_id = %s ORDER BY at, kind",
        (person,),
    ).fetchall()
    return [
        PrivacyEvent(
            kind=row["kind"],
            at=row["at"],
            version=row["version"] if row["kind"].endswith("_consent") else None,
        )
        for row in rows
    ]
