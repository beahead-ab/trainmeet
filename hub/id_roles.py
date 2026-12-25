"""What TrainMeet ID says about the roles at a meet, asked at every call (#78, ID10, KONTO-34).

The Hub asks ID's API with a token of its own, from Keycloak's client credentials for the client
"hub", kept until shortly before it runs out, as Catalog does (catalog/id_roles.py). The answer is
never kept: a role taken back in ID ends at once (C35). If ID does not answer, someone logged in
with ID may do nothing that needs a role (503), while the hub's own PIN works as before.

The hub's meet is linked to ID's meet (Meet.id_meet, ID10). The roles count as:

- Administratör, the club's admin: everything at the club's meets (KONTO-36, PLAN-19), and the
  only one who withdraws a published version, as in the old Cloud (PLAN-24).
- Arrangör: plans the meet in Planering (PLAN-19).
- Får publicera, given to the Arrangör per meet: publishes the meet's versions (PLAN-19,
  PLAN-24, H16).
- Läsare: looks at the meet's plan in Planering and changes nothing (PLAN-19, H16), as everyone
  may (S1, PLAN-37). The role counts for nothing more in the hub.
- Trafikledare: runs the meet in Drift (ID3).
- Lokledare: hands out the drivers' services in Förare and runs no traffic (LOK-30, LF17).
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any
from uuid import UUID

import httpx
from fastapi import HTTPException

from contracts import id as id_contract
from hub.id_login import IdSettings

LOGGER = logging.getLogger("hub.id")

ADMIN = "admin"
ORGANIZER = "organizer"
PUBLISHER = "publisher"
DISPATCHER = "dispatcher"
LOCO_LEAD = "loco_lead"

PLANS = frozenset({ADMIN, ORGANIZER})
"""Who plans a meet (PLAN-19)."""
RUNS = frozenset({ADMIN, DISPATCHER})
"""Who runs a meet in Drift (ID3)."""
LEADS_DRIVERS = frozenset({ADMIN, DISPATCHER, LOCO_LEAD})
"""Who hands out the drivers' services: Trafikledningen and the lokledare (LOK-30, LF17)."""


def publishes(roles: set[str]) -> bool:
    """Who publishes a meet's versions: the club's admin, or the Arrangör who also has Får
    publicera at the meet (PLAN-19, PLAN-24). Får publicera alone plans nothing."""
    return ADMIN in roles or {ORGANIZER, PUBLISHER} <= roles


def withdraws(roles: set[str]) -> bool:
    """Who withdraws a published version: only the club's admin, as in the old Cloud, since a
    published version may be the one a meet runs (PLAN-24)."""
    return ADMIN in roles


def unavailable() -> HTTPException:
    return HTTPException(503, "TrainMeet ID svarar inte just nu. Försök igen.")


class IdRoles:
    def __init__(self, settings: IdSettings, http: httpx.Client) -> None:
        assert settings.api is not None
        self.settings = settings
        self.api = settings.api
        self.http = http
        self._token: str | None = None
        self._until = 0.0
        self._lock = threading.Lock()

    def _bearer(self) -> str:
        with self._lock:
            if self._token is None or time.monotonic() > self._until:
                try:
                    answer = self.http.post(
                        f"{self.settings.internal}/protocol/openid-connect/token",
                        data={"grant_type": "client_credentials"},
                        auth=(self.settings.client, self.settings.secret),
                    )
                except httpx.HTTPError as error:
                    LOGGER.warning("ID:s token: %s", type(error).__name__)
                    raise unavailable() from error
                if answer.status_code != 200:
                    LOGGER.warning("ID:s token svarade %s.", answer.status_code)
                    raise unavailable()
                body = answer.json()
                self._token = str(body["access_token"])
                self._until = time.monotonic() + max(int(body.get("expires_in", 60)) - 30, 5)
            return self._token

    def _get(self, path: str, params: dict[str, str]) -> object:
        for attempt in (1, 2):
            try:
                answer = self.http.get(
                    f"{self.api}/api/id/1/apps/{path}",
                    params=params,
                    headers={"Authorization": f"Bearer {self._bearer()}"},
                )
            except httpx.HTTPError as error:
                LOGGER.warning("ID:s API: %s", type(error).__name__)
                raise unavailable() from error
            if answer.status_code == 401 and attempt == 1:
                with self._lock:
                    self._token = None  # a new token, once
                continue
            if answer.status_code != 200:
                LOGGER.warning("ID:s API svarade %s.", answer.status_code)
                raise unavailable()
            result: object = answer.json()
            return result
        raise unavailable()

    def call(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        body: object = None,
        timeout: float | None = None,
    ) -> httpx.Response:
        """One call to ID's API for the apps with the hub's own token, once more with a new
        token if it had run out. The answer as it came; a hub that cannot reach ID gets 503."""
        for attempt in (1, 2):
            try:
                answer = self.http.request(
                    method,
                    f"{self.api}/api/id/1/apps/{path}",
                    params=params,
                    json=body,
                    headers={"Authorization": f"Bearer {self._bearer()}"},
                    timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT,
                )
            except httpx.HTTPError as error:
                LOGGER.warning("ID:s API: %s", type(error).__name__)
                raise unavailable() from error
            if answer.status_code == 401 and attempt == 1:
                with self._lock:
                    self._token = None
                continue
            return answer
        raise unavailable()

    def ticket(self, person: str, hub: str, meets: list[UUID]) -> str:
        """Biljetten för Pi:n (KONTO-11, KONTO-37): signed by ID for the Pi with the hub id,
        with the person's roles at the meets."""
        body = {"person": person, "hub": hub, "meets": [str(m) for m in meets]}
        for attempt in (1, 2):
            try:
                answer = self.http.post(
                    f"{self.api}/api/id/1/apps/tickets",
                    json=body,
                    headers={"Authorization": f"Bearer {self._bearer()}"},
                )
            except httpx.HTTPError as error:
                LOGGER.warning("ID:s API: %s", type(error).__name__)
                raise unavailable() from error
            if answer.status_code == 401 and attempt == 1:
                with self._lock:
                    self._token = None
                continue
            if answer.status_code != 200:
                LOGGER.warning("ID:s biljett svarade %s.", answer.status_code)
                raise unavailable()
            return str(answer.json()["ticket"])
        raise unavailable()

    def keys(self) -> dict[str, Any]:
        """ID's public keys for the tickets, for the Pi to keep (KONTO-11)."""
        try:
            answer = self.http.get(f"{self.api}/api/id/1/keys")
        except httpx.HTTPError as error:
            LOGGER.warning("ID:s nycklar: %s", type(error).__name__)
            raise unavailable() from error
        if answer.status_code != 200:
            raise unavailable()
        found: dict[str, Any] = answer.json()
        return found

    def at_meet(self, person: str, id_meet: UUID) -> set[str]:
        """The person's roles at ID's meet, as ID says now. The club's admin has admin."""
        body = self._get("access", {"person": person, "resource": f"meet:{id_meet}"})
        roles = body.get("roles", []) if isinstance(body, dict) else []
        return {str(role) for role in roles}

    def gone(self, people: list[UUID]) -> list[UUID]:
        """Those whose account is gone in ID (KONTO-31). An ID from before this question says
        nothing, and then no one is."""
        if not people:
            return []
        body = id_contract.PeopleAsk(people=people).model_dump(mode="json")
        answer = self.call("POST", "gone", body=body)
        if answer.status_code == 404:
            return []
        if answer.status_code != 200:
            LOGGER.warning("ID:s API svarade %s.", answer.status_code)
            raise unavailable()
        return id_contract.PeopleGone.model_validate(answer.json()).gone

    def meets(self, person: str) -> list[id_contract.Meet]:
        """The meets of the person's clubs, with the person's roles at each (ID10)."""
        body = self._get("meets", {"person": person})
        found: list[id_contract.Meet] = []
        for item in body if isinstance(body, list) else []:
            try:
                found.append(id_contract.Meet.model_validate(item))
            except ValueError:
                continue
        return found


def roles_of(meet: id_contract.Meet) -> set[str]:
    """The roles an entry from meets() gives, the club's admin as admin."""
    held = {role.value for role in meet.roles}
    if meet.club_admin:
        held.add(ADMIN)
    return held
