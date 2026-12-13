"""LOK-16. The profile belongs to the ID user named by the personal Hub access token."""

from uuid import UUID, uuid4

import httpx
import jwt
from psycopg.types.json import Jsonb

from contracts.driver_card import DriverCard, SavedDriver, SaveDriver
from contracts.id import ProblemCode
from id.db import Database
from id.login import Login, LoginFailed, account_from
from id.roles import Refused


def denied() -> Refused:
    return Refused(401, ProblemCode.LOGIN, "Logga in med TrainMeet ID i Lokföraren.")


def changed() -> Refused:
    return Refused(409, ProblemCode.CONFLICT, "Din förarprofil har ändrats. Läs in den igen.")


def owner(login: Login, authorization: str | None) -> UUID:
    """Never use an id from a query parameter or the Hub's own service credentials."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise denied()
    token = authorization[7:].strip()
    try:
        claims = login.keys.decode(token, issuer=login.settings.issuer)
        if (
            claims.get("azp") != "hub"
            or "hub" not in login.settings.apps
            or claims.get("typ") != "Bearer"
            or "openid" not in str(claims.get("scope", "")).split()
        ):
            raise denied()
        subject = UUID(str(claims["sub"]))
    except (jwt.PyJWTError, ValueError, LookupError, httpx.HTTPError) as error:
        raise denied() from error
    with login.db.transaction() as conn:
        known = conn.execute("SELECT id FROM person WHERE id=%s", (subject,)).fetchone()
    if not known:
        # A first login may go directly to the Hub. Never recreate a deleted user from a
        # cached token. Check the live session with Keycloak before registering that person.
        try:
            answer = login.http.get(
                login.settings.internal + "/protocol/openid-connect/userinfo",
                headers={"Authorization": "Bearer " + token},
                follow_redirects=False,
                timeout=4,
            )
            if answer.status_code != 200:
                raise denied()
            account = account_from(answer.json())
            if account.id != subject:
                raise denied()
        except (ValueError, LoginFailed, httpx.HTTPError) as error:
            raise denied() from error
        with login.db.transaction() as conn:
            conn.execute(
                "INSERT INTO person (id, name, email) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                (account.id, account.name, account.email),
            )
    return subject


def read(db: Database, person: UUID) -> SavedDriver:
    with db.transaction() as conn:
        row = conn.execute(
            "SELECT version, profile FROM driver_card WHERE person_id=%s", (person,)
        ).fetchone()
    if not row:
        return SavedDriver()
    return SavedDriver(version=row["version"], profile=DriverCard.model_validate(row["profile"]))


def keep(db: Database, person: UUID, change: SaveDriver) -> SavedDriver:
    version = uuid4()
    profile = Jsonb(change.profile.model_dump(mode="json"))
    with db.transaction() as conn:
        if not conn.execute(
            "SELECT id FROM person WHERE id=%s FOR KEY SHARE", (person,)
        ).fetchone():
            raise denied()
        if change.version is None:
            result = conn.execute(
                "INSERT INTO driver_card (person_id, version, profile) VALUES (%s, %s, %s) "
                "ON CONFLICT DO NOTHING RETURNING version",
                (person, version, profile),
            )
        else:
            result = conn.execute(
                "UPDATE driver_card SET version=%s, profile=%s WHERE person_id=%s AND version=%s "
                "RETURNING version",
                (version, profile, person, change.version),
            )
        if not result.fetchone():
            raise changed()
    return SavedDriver(version=version, profile=change.profile)
