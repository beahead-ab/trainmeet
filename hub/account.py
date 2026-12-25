"""The Hub's part of TrainMeet ID account export and removal (KONTO-31, #483).

Only ID calls these two addresses. The short-lived callback is bound to the person
and operation. Neither a browser session nor a Keycloak user token grants access.
"""

from __future__ import annotations

import base64
import json
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import APIRouter, Header, HTTPException, Response

from contracts.id import ExportedStation, HubExport, LinkedDriver
from drift.store import PreviewStore
from hub.local import LocalLogin
from hub.running import Running
from synk.stations import Stations

Auth = Annotated[str | None, Header()]


def router(
    login: LocalLogin, running: Running, preview: PreviewStore, stations: Stations, key: str
) -> APIRouter:
    routes = APIRouter(prefix="/api/hub/id/account")

    def subject(authorization: str | None, action: str) -> str:
        scheme, _, token = (authorization or "").partition(" ")
        try:
            if scheme.lower() != "bearer" or len(token) > 2048:
                raise ValueError
            claims = jwt.decode(
                token,
                key,
                algorithms=["HS256"],
                issuer="trainmeet-id",
                audience="hub-account",
                options={"require": ["iss", "aud", "iat", "exp", "sub", "action"]},
            )
            if claims["action"] != action or int(claims["exp"]) - int(claims["iat"]) > 60:
                raise ValueError
            return str(UUID(str(claims["sub"])))
        except (jwt.PyJWTError, ValueError, TypeError) as error:
            raise HTTPException(401, "Bara TrainMeet ID får fråga här.") from error

    @routes.post("/export")
    def export(response: Response, authorization: Auth = None) -> HubExport:
        response.headers["Cache-Control"] = "no-store"
        person = subject(authorization, "export")
        drivers = [
            LinkedDriver(
                name=name,
                level=level,
                state=state,
                joined_at=datetime.fromtimestamp(created, UTC),
                photo_type=kind,
                photo_base64=base64.b64encode(photo).decode("ascii") if photo else None,
            )
            for store in [preview, *running.linked_stores(person)]
            for name, level, state, created, kind, photo in store.linked_profiles(person)
        ]
        packages = [
            ExportedStation(
                station_id=info.station_id,
                name=info.name,
                version=info.version,
                saved_at=info.saved,
                package=json.loads(body),
            )
            for info, body in stations.newest_of(person)
        ]
        return HubExport(hub=login.state().name, drivers=drivers, stations=packages)

    @routes.post("/removed", status_code=204)
    def removed(authorization: Auth = None) -> Response:
        person = subject(authorization, "removed")
        # No new join can copy a session's person into Drift during this operation.
        # Return 204 only once all stores have committed. ID retries interruptions.
        with login.identity_guard:
            login.remove_person(person)
            for store in [preview, *running.linked_stores(person)]:
                store.remove_linked_drivers(person)
            stations.remove_owner(person)
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    return routes
