"""Stationerna som delas genom TrainMeet ID (KONTO-03, KONTO-36, TKLMOLN-05).

The station packages in Synk belong to a person. The hub tells ID whose a station is, ID's own
page hands out titta and redigera, and the hub asks ID at every call what someone else may do
with it: a role taken back applies at once (KONTO-34, ID8).

    role(person, station)      editor, viewer, or None
    shared(person)             the stations others have shared with the person
    keep(station, name, owner) says whose the station is; ID's page where it is shared
"""

from __future__ import annotations

import logging
from uuid import UUID

from pydantic import ValidationError

from contracts.id import FleetAccessRole, ResourceAccess, ResourceKept, SharedKind
from hub.id_roles import IdRoles, unavailable

LOGGER = logging.getLogger("hub.id")

TKL = "https://tkl.trainmeet.se"
KEEP_SECONDS = 3.0


def tkl_at(public_url: str) -> str:
    """TKL i molnet beside this hub: hub.trainmeet.se has tkl.trainmeet.se."""
    scheme, _, host = public_url.partition("://")
    return f"{scheme}://tkl.{host.removeprefix('hub.')}" if host.startswith("hub.") else TKL


class IdShares:
    def __init__(self, roles: IdRoles) -> None:
        self.roles = roles
        self.link = f"{tkl_at(roles.settings.public_url)}/stationer"

    def role(self, person: str, station: str) -> FleetAccessRole | None:
        answer = self.roles.call(
            "GET",
            "access",
            params={"person": person, "resource": f"{SharedKind.STATION.value}:{station}"},
        )
        if answer.status_code != 200:
            LOGGER.warning("ID svarade %s om stationens roller.", answer.status_code)
            raise unavailable()
        held = answer.json().get("roles", [])
        return next(
            (r for r in (FleetAccessRole.EDITOR, FleetAccessRole.VIEWER) if r.value in held), None
        )

    def shared(self, person: str) -> list[ResourceAccess]:
        answer = self.roles.call(
            "GET", "resources", params={"person": person, "kind": SharedKind.STATION.value}
        )
        if answer.status_code != 200:
            LOGGER.warning("ID svarade %s om de delade stationerna.", answer.status_code)
            raise unavailable()
        try:
            found = [ResourceAccess.model_validate(row) for row in answer.json()]
        except (ValidationError, TypeError) as error:
            raise unavailable() from error
        return [row for row in found if row.role != FleetAccessRole.OWNER]

    def keep(self, station: str, name: str, owner: str) -> str:
        """Refused with 503 when ID does not take it."""
        answer = self.roles.call(
            "PUT",
            f"resources/{SharedKind.STATION.value}/{station}",
            body={
                "title": name[:80],
                "owner": {"kind": "person", "id": str(UUID(owner))},
                "link": self.link,
            },
            timeout=KEEP_SECONDS,
        )
        if answer.status_code != 200:
            LOGGER.warning("ID tog inte emot stationen: %s", answer.status_code)
            raise unavailable()
        page = ResourceKept.model_validate(answer.json()).page
        if page is None:
            raise unavailable()
        return page
