"""LOK-16. No local cache of an ID profile, and no credentials in the driver's browser."""

import base64
import hmac
from dataclasses import dataclass, field

import httpx
from fastapi import HTTPException

from contracts.driver import MyDriverCard
from contracts.driver_card import DriverCard, SavedDriver, SaveDriver, icon_type
from hub.id_login import IdLogin
from hub.local import PERSON


def changed() -> HTTPException:
    return HTTPException(409, "Förarprofilen eller kontot har ändrats. Ladda om sidan.")


@dataclass(frozen=True)
class CardAccess:
    identity: IdLogin
    session: str = field(repr=False)
    person: str

    def check(self) -> None:
        login = self.identity.login
        found = login.person(self.session)
        if login.role(self.session) != PERSON or not found or found.id != self.person:
            raise changed()

    def request(self, change: SaveDriver | None = None) -> SavedDriver:
        self.check()
        access = self.identity.personal_token(self.session)
        base = self.identity.settings.api
        if not access or not base:
            raise HTTPException(401, "Logga in med TrainMeet ID igen.")
        try:
            answer = self.identity.http.request(
                "POST" if change else "GET",
                base + "/api/id/1/apps/driver-profile",
                headers={"Authorization": f"Bearer {access}"},
                json=change.model_dump(mode="json") if change else None,
                follow_redirects=False,
                timeout=5,
            )
            if answer.status_code in (401, 403, 409):
                raise changed()
            answer.raise_for_status()
            card = SavedDriver.model_validate(answer.json())
        except (ValueError, httpx.HTTPError) as error:
            raise HTTPException(503, "TrainMeet ID kunde inte nås.") from error
        self.check()
        return card

    def view(self, card: SavedDriver) -> MyDriverCard:
        # Even two first logins with no previous card must not share a form.
        key = hmac.digest(self.session.encode(), f"driver-card:{card.version}".encode(), "sha256")
        return MyDriverCard(profile_key=key.hex(), profile=card.profile)

    def shown(self, key: str) -> SavedDriver:
        card = self.request()
        if not hmac.compare_digest(self.view(card).profile_key, key):
            raise changed()
        return card

    def icon(self, key: str) -> tuple[bytes, str] | None:
        profile = self.shown(key).profile
        if not profile or not profile.photo_base64:
            return None
        data = base64.b64decode(profile.photo_base64, validate=True)
        kind = icon_type(data)
        if not kind:
            raise changed()
        return data, kind

    def save(self, card: SavedDriver, profile: DriverCard) -> MyDriverCard:
        if profile == card.profile:
            return self.view(card)
        return self.view(self.request(SaveDriver(profile=profile, version=card.version)))
