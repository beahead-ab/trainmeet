"""Removing the account, and the person's data as a file first (KONTO-31, ID7, ID13, CAT-193).

ID's API does it in repeatable steps: Catalog removes the person's fleet
and the fleets of the clubs that go with the account; Keycloak removes the account; and ID's own
database removes the person, those clubs, their meets and every role on them. CAD and each
connected Hub get their own durable deletion notice in that same transaction, and are told until
they have acknowledged it: CAD takes away the modules, the Hub the stations and the driver
profiles. If Catalog or Keycloak does not answer, nothing more is done, and the person can try
again.

ID's API talks to Keycloak, Catalog and CAD with a token of its own, from client credentials for
the client "id". Its service account has one role in Keycloak: manage-users (realm update 5).
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from contextlib import suppress
from datetime import UTC, datetime
from uuid import UUID

import httpx
import jwt

from contracts.cad import CadExport
from contracts.catalog import CatalogExport
from contracts.id import Account, AccountExport, HubExport, ProblemCode, RemovalPlan
from id import driver_cards
from id.roles import Asker, Refused, Roles
from id.settings import Settings

LOGGER = logging.getLogger("id.accounts")

CAD = "cad"
"""CAD's row in the queue hub_removal, one per owner; a Hub's is its address, hashed."""


def unavailable(what: str) -> Refused:
    return Refused(503, ProblemCode.UNAVAILABLE, f"{what} svarar inte just nu. Försök igen.")


class Accounts:
    def __init__(self, settings: Settings, http: httpx.Client, roles: Roles) -> None:
        self.settings = settings
        self.http = http
        self.roles = roles
        self.admin = settings.internal.replace("/realms/", "/admin/realms/", 1)
        self._token: tuple[str, float] | None = None
        self._lock = threading.Lock()
        self._hubs = {hashlib.sha256(url.encode()).hexdigest(): url for url in settings.hubs}

    def _bearer(self) -> dict[str, str]:
        with self._lock:
            if self._token is None or self._token[1] < time.monotonic():
                try:
                    answer = self.http.post(
                        f"{self.settings.internal}/protocol/openid-connect/token",
                        data={"grant_type": "client_credentials"},
                        auth=(self.settings.client, self.settings.secret),
                    )
                    answer.raise_for_status()
                    body = answer.json()
                    lifetime = float(body.get("expires_in", 60))
                    self._token = (str(body["access_token"]), time.monotonic() + lifetime - 30)
                except (httpx.HTTPError, KeyError, ValueError) as error:
                    LOGGER.warning("ID:s egen token: %s", type(error).__name__)
                    raise unavailable("TrainMeet ID") from error
            return {"Authorization": f"Bearer {self._token[0]}"}

    def _hub(self, url: str, action: str, person: UUID) -> httpx.Response:
        # Never pass the Keycloak administration token to a Hub. Its own callback
        # key authorizes only this operation on one account, for one minute.
        now = int(time.time())
        token = jwt.encode(
            {
                "sub": str(person),
                "iss": "trainmeet-id",
                "aud": "hub-account",
                "action": action,
                "iat": now,
                "exp": now + 60,
            },
            self.settings.hubs[url],
            algorithm="HS256",
        )
        return self.http.post(
            f"{url}/api/hub/id/account/{action}",
            headers={"Authorization": f"Bearer {token}"},
            follow_redirects=False,
            timeout=5,
        )

    def _deliver(self, person: UUID, target: str) -> bool:
        # No network call under a database lock. Redelivery after a lost
        # acknowledgement or restart must be harmless.
        done = False
        with suppress(httpx.HTTPError, Refused):
            if target == CAD:
                done = self._tell_cad(person)
            elif url := self._hubs.get(target):
                done = self._hub(url, "removed", person).status_code == 204
        with self.roles.db.transaction() as conn:
            if done:
                conn.execute(
                    "DELETE FROM hub_removal WHERE person=%s AND target=%s", (person, target)
                )
            else:
                row = conn.execute(
                    "UPDATE hub_removal SET attempts=attempts+1, "
                    "next_attempt=now()+least(60 * (attempts+1), 3600) * interval '1 second' "
                    "WHERE person=%s AND target=%s RETURNING attempts",
                    (person, target),
                ).fetchone()
                if row:
                    LOGGER.warning(
                        "%s har inte bekräftat efter %s försök. ID provar igen.",
                        "CAD" if target == CAD else f"Hubb {target[:12]}",
                        row["attempts"],
                    )
        return done

    def _tell_cad(self, owner: UUID) -> bool:
        if self.settings.cad is None:
            return False
        answer = self.http.post(
            f"{self.settings.cad}/api/cad/1/id/removed",
            json={"owners": [str(owner)]},
            headers=self._bearer(),
            follow_redirects=False,
        )
        return answer.status_code == 200

    def retry(self, stop: threading.Event) -> None:
        while not stop.wait(30):
            try:
                self.retry_due(stop)
            except Exception:
                LOGGER.error("Kön för borttagna konton kunde inte läsas. ID provar igen.")

    def retry_due(self, stop: threading.Event) -> None:
        with self.roles.db.transaction() as conn:
            pending = conn.execute(
                "SELECT person, target FROM hub_removal WHERE next_attempt<=now() "
                "ORDER BY next_attempt LIMIT 50"
            ).fetchall()
        for row in pending:
            if stop.is_set():
                break
            self._deliver(row["person"], row["target"])

    def plan(self, asker: Asker) -> RemovalPlan:
        return self.roles.removal_plan(asker.id)

    def export(self, asker: Asker, account: Account) -> AccountExport:
        clubs, grants, invitations, meets = self.roles.own_data(asker)
        catalog: CatalogExport | None = None
        if self.settings.catalog:
            try:
                answer = self.http.get(
                    f"{self.settings.catalog}/api/catalog/1/id/export",
                    params={"person": str(asker.id)},
                    headers=self._bearer(),
                )
                answer.raise_for_status()
                catalog = CatalogExport.model_validate(answer.json())
            except (httpx.HTTPError, ValueError) as error:
                LOGGER.warning("Catalogs del av filen: %s", type(error).__name__)
                raise unavailable("Catalog") from error
        cad: CadExport | None = None
        if self.settings.cad:
            try:
                answer = self.http.get(
                    f"{self.settings.cad}/api/cad/1/id/export",
                    params={"person": str(asker.id)},
                    headers=self._bearer(),
                )
                answer.raise_for_status()
                cad = CadExport.model_validate(answer.json())
            except (httpx.HTTPError, ValueError) as error:
                LOGGER.warning("CAD:s del av filen: %s", type(error).__name__)
                raise unavailable("CAD") from error
        hubs = []
        for url in self.settings.hubs:
            try:
                answer = self._hub(url, "export", asker.id)
                answer.raise_for_status()
                hubs.append(HubExport.model_validate(answer.json()))
            except (httpx.HTTPError, ValueError) as error:
                raise unavailable("Hubben") from error
        return AccountExport(
            made_at=datetime.now(UTC),
            account=account,
            clubs=clubs,
            roles=grants,
            invitations=invitations,
            meets=meets,
            catalog=catalog,
            cad=cad,
            hubs=hubs,
            driver_profile=driver_cards.read(self.roles.db, asker.id).profile,
        )

    def remove(self, asker: Asker) -> bool:
        """True when CAD or at least one Hub has not yet acknowledged."""
        plan = self.roles.removal_plan(asker.id)
        if plan.clubs_blocking:
            names = ", ".join(club.name for club in plan.clubs_blocking)
            raise Refused(
                409,
                ProblemCode.CONFLICT,
                f"Ge administratörsrollen till någon annan först i: {names}.",
            )
        clubs = [club.id for club in plan.clubs_removed]
        owners: list[UUID] = [asker.id, *clubs]
        if self.settings.catalog:
            try:
                answer = self.http.post(
                    f"{self.settings.catalog}/api/catalog/1/id/removed",
                    json={"owners": [str(owner) for owner in owners]},
                    headers=self._bearer(),
                )
                answer.raise_for_status()
            except httpx.HTTPError as error:
                LOGGER.warning("Catalog tog inte bort: %s", type(error).__name__)
                raise unavailable("Catalog") from error
        try:
            gone = self.http.delete(f"{self.admin}/users/{asker.id}", headers=self._bearer())
            if gone.status_code not in (204, 404):
                gone.raise_for_status()
        except httpx.HTTPError as error:
            LOGGER.warning("Keycloak tog inte bort kontot: %s", type(error).__name__)
            raise unavailable("TrainMeet ID") from error
        targets = [(asker.id, target) for target in self._hubs]
        if self.settings.cad:
            targets += [(owner, CAD) for owner in owners]
        self.roles.remove_person(asker.id, asker.email, clubs, targets)
        pending = False
        for owner, target in targets:
            if not self._deliver(owner, target):
                pending = True
        LOGGER.info("Ett konto är borttaget, med %d klubbar.", len(clubs))
        return pending
