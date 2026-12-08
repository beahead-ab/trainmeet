"""Vem får göra vad i Hubben (#78).

- Hubbens PIN (H18): the hub's own administrator, who may do everything.
- Insläppt med engångskod (H56): Trafikledare in the meet that runs, and only there.
- Inloggad med TrainMeet ID: the roles at the meet come from ID, asked at every call (C35,
  hub/id_roles.py). On a meet's Pi they come from ID's signed ticket (KONTO-11, KONTO-37,
  hub/pi_login.py). The hub's meet is linked to ID's meet (Meet.id_meet, ID10). Administratör
  and Arrangör plan the meet; Administratör and the Arrangör with Får publicera publish it;
  only Administratör withdraws a version (PLAN-19, PLAN-24). Läsare looks at the plan and
  changes nothing (H16), which is what everyone may in Planering (S1, PLAN-37). Administratör
  and Trafikledare run it in Drift (ID3). A meet that is not linked to ID has no roles from ID:
  only the PIN plans it.
- Lokledare, from ID or let in with a one-time code: hands out and takes back the drivers'
  services in Förare, and runs no traffic (LOK-30, LF17).
"""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

from fastapi import HTTPException

from hub.id_roles import LEADS_DRIVERS, PLANS, RUNS, IdRoles, publishes, roles_of, withdraws
from hub.local import ADMIN, DISPATCHER, LOCO_LEAD, PERSON, LocalLogin

NOT_LOGGED_IN = "Logga in med hubbens PIN-kod eller med TrainMeet ID."
NO_ROLE = "Du har ingen roll på den här träffen i TrainMeet ID."
NO_PUBLISHING = (
    "Du får inte publicera den här träffen. Klubbens administratör ger rätten i TrainMeet ID."
)
NO_WITHDRAWING = "Bara klubbens administratör drar tillbaka en version."
NOT_FOR_YOUR_ROLE = "Din roll på träffen i TrainMeet ID ger inte rätt att ändra planen."


class Rights:
    def __init__(
        self,
        login: LocalLogin,
        roles: IdRoles | None = None,
        from_id: Callable[[str | None], None] | None = None,
    ) -> None:
        """from_id: on a meet's Pi, asks ID through the cloud what holds now, while the Pi has
        internet (hub/pi_login.py, RolesFromId)."""
        self.login = login
        self.roles = roles
        self.from_id = from_id

    def id_roles(self, token: str | None, id_meet: UUID | None) -> set[str]:
        """The roles ID gives the one logged in with ID at the meet, as ID says now. On a
        meet's Pi the session began with a ticket: with internet the roles are asked of ID
        through the cloud, and without, the ticket's roles or what ID said last hold. A role
        taken back in ID holds until the ticket runs out or the Pi has internet (KONTO-37, ID8)."""
        if id_meet is None:
            return set()
        person = self.login.person(token)
        if person is None:
            return set()
        if self.roles is None:
            if self.from_id is not None:
                self.from_id(token)
            from_ticket = self.login.ticket_roles(token) or {}
            return set(from_ticket.get(str(id_meet), set()))
        return self.roles.at_meet(person.id, id_meet)

    def roles_by_meet(self, token: str | None) -> dict[str, set[str]] | None:
        """The roles at each ID meet of the one logged in with ID, asked of ID once, or None
        for the hub's PIN, who may everything. Anyone else holds none."""
        if self.login.valid(token):
            return None
        person = self.login.person(token) if self.login.role(token) == PERSON else None
        if person is None or self.roles is None:
            return {}
        try:
            found = self.roles.meets(person.id)
        except HTTPException:
            return {}
        return {str(m.id): roles_of(m) for m in found}

    def may_plan(self, token: str | None, id_meet: UUID | None) -> bool:
        if self.login.valid(token):
            return True
        if self.login.role(token) != PERSON:
            return False
        return bool(self.id_roles(token, id_meet) & PLANS)

    def may_publish(self, token: str | None, id_meet: UUID | None) -> bool:
        if self.login.valid(token):
            return True
        if self.login.role(token) != PERSON:
            return False
        return publishes(self.id_roles(token, id_meet))

    def may_withdraw(self, token: str | None, id_meet: UUID | None) -> bool:
        if self.login.valid(token):
            return True
        if self.login.role(token) != PERSON:
            return False
        return withdraws(self.id_roles(token, id_meet))

    def may_run(self, token: str | None, run: str | None, id_meet: UUID | None) -> bool:
        role = self.login.role(token, run)
        if role in (ADMIN, DISPATCHER):
            return True
        return role == PERSON and bool(self.id_roles(token, id_meet) & RUNS)

    def may_lead_drivers(self, token: str | None, run: str | None, id_meet: UUID | None) -> bool:
        """Förare in Drift: whoever runs the meet, and the lokledare (LOK-30)."""
        role = self.login.role(token, run)
        if role in (ADMIN, DISPATCHER, LOCO_LEAD):
            return True
        return role == PERSON and bool(self.id_roles(token, id_meet) & LEADS_DRIVERS)

    def require_driver_lead(self, token: str | None, run: str | None, id_meet: UUID | None) -> None:
        if self.may_lead_drivers(token, run, id_meet):
            return
        self._refuse(token)

    def require_planner(self, token: str | None, id_meet: UUID | None) -> None:
        """Planering: the PIN, or Administratör or Arrangör at the meet in ID (PLAN-19)."""
        self._require(token, id_meet, lambda roles: bool(roles & PLANS), NOT_FOR_YOUR_ROLE)

    def require_publisher(self, token: str | None, id_meet: UUID | None) -> None:
        """Publicera: the PIN, Administratör, or the Arrangör with Får publicera (PLAN-24)."""
        self._require(token, id_meet, publishes, NO_PUBLISHING)

    def require_withdrawer(self, token: str | None, id_meet: UUID | None) -> None:
        """Dra tillbaka: the PIN or Administratör (PLAN-24)."""
        self._require(token, id_meet, withdraws, NO_WITHDRAWING)

    def _require(
        self,
        token: str | None,
        id_meet: UUID | None,
        allows: Callable[[set[str]], bool],
        planner_told: str,
    ) -> None:
        """The roles asked of ID once: allowed, or why not. Someone with a role at the meet is
        told what the role does not give; a planner, what is missing (PLAN-24)."""
        if self.login.valid(token):
            return
        if self.login.role(token) != PERSON:
            self._refuse(token)
        roles = self.id_roles(token, id_meet)
        if allows(roles):
            return
        if roles & PLANS:
            raise HTTPException(403, planner_told)
        if roles:
            raise HTTPException(403, NOT_FOR_YOUR_ROLE)
        self._refuse(token)

    def require_runner(self, token: str | None, run: str | None, id_meet: UUID | None) -> None:
        """Drift: the PIN, let in as Trafikledare (H56), or Administratör or Trafikledare at the
        meet in ID (ID3)."""
        if self.may_run(token, run, id_meet):
            return
        self._refuse(token)

    def _refuse(self, token: str | None) -> None:
        if self.login.role(token) == PERSON:
            raise HTTPException(403, NO_ROLE)
        raise HTTPException(401, NOT_LOGGED_IN)
