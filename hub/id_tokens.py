"""TrainMeets AI i Hubben (#79, TOKEN-28, TK7, TK12): saldot och mätaren i TrainMeet ID.

The cloud hub never holds TrainMeet's AI key (TK7). Someone logged in with TrainMeet ID may
choose TrainMeets AI for a scanned file when the hub has no own AI, or instead of it: each page
is reserved from the balance of the one who owns the meet (TK16), the club for a meet in ID or
else the person, and read by the meter in ID, which draws 12 tokens a page. A page that is
already written down is never sent again and costs nothing (IMPORT-15).
"""

from __future__ import annotations

import base64
import logging
import secrets
import threading
import time
from collections.abc import Callable, Sequence
from uuid import UUID

import httpx
from fastapi import HTTPException

from contracts.tokens import (
    MeterAnswer,
    TokenBalance,
    TokenOwner,
    TokenOwnerKind,
    TokenReservation,
    TokenReservationState,
)
from hub.id_roles import IdRoles, unavailable
from integrationer import ai

LOGGER = logging.getLogger("hub.id")

READ_TIMEOUT = 180.0
"""The meter waits for Claude; the hub waits for the meter a little longer."""


def refused(answer_status: int, body: object) -> HTTPException:
    """What ID said, as ID said it, for the planner: no tokens, or the AI did not answer."""
    message = body.get("message") if isinstance(body, dict) else None
    if answer_status in (402, 409, 422, 502, 503) and isinstance(message, str):
        return HTTPException(answer_status, message)
    LOGGER.warning("ID:s mätare svarade %s.", answer_status)
    return unavailable()


class NewQuoteNeeded(Exception):
    """The recipient or price changed. Do not retry the operation automatically."""


class PaidAnswerExpired(Exception):
    """Only an explicit request for a new transcription may incur another charge."""


class IdTokens:
    def __init__(self, roles: IdRoles) -> None:
        self.roles = roles
        self.shown = ShownBalance(self)

    def balance(self, person: str, owner: TokenOwner) -> TokenBalance:
        answer = self.roles.call(
            "GET", "tokens", params={"person": person, "owner": f"{owner.kind}:{owner.id}"}
        )
        if answer.status_code != 200:
            raise refused(answer.status_code, _json(answer))
        return TokenBalance.model_validate(answer.json())

    def read(
        self,
        person: str,
        owner: TokenOwner,
        prompt: str,
        image: ai.Image | Sequence[ai.Image],
        what: str,
        max_tokens: int,
        amount: int = 12,
        *,
        hold: bool = False,
        ai_revision: str | None = None,
        request_key: str | None = None,
        before_send: Callable[[UUID], None] | None = None,
    ) -> MeterAnswer:
        """One page through the meter, or up to four read together (a driver's paper, LOK-29):
        reserved, read and drawn, or given back by ID when the AI does not answer. With own AI
        on the account nothing is reserved (TK4). With hold, the meter reads and draws nothing:
        the hub draws the answer's cost when it could use it, and gives it all back when not
        (TOKEN-24)."""
        images = [image] if isinstance(image, ai.Image) else list(image)
        body = {
            "person": person,
            "owner": owner.model_dump(mode="json"),
            "amount": amount,
            "key": request_key or f"hubben-{secrets.token_hex(12)}",
            "what": what[:120],
        }
        if ai_revision is not None:
            body["ai_revision"] = ai_revision
        held = self.roles.call("POST", "tokens/reservations", body=body)
        if held.status_code == 409 and ai_revision is not None:
            raise NewQuoteNeeded()
        if held.status_code != 201:
            raise refused(held.status_code, _json(held))
        reservation = TokenReservation.model_validate(held.json())
        if ai_revision is not None and (
            reservation.ai_revision != ai_revision
            or reservation.owner != owner
            or reservation.amount != amount
        ):
            self.give_back(reservation.id)
            raise NewQuoteNeeded()
        if before_send is not None:
            before_send(reservation.id)
            if reservation.state == TokenReservationState.RETURNED:
                raise NewQuoteNeeded()
            if reservation.state == TokenReservationState.DRAWN:
                return self._paid(owner, reservation.id)
        asked = {
            "reservation": str(reservation.id),
            "prompt": prompt,
            "images": [
                {"media_type": found.media_type, "data": base64.b64encode(found.data).decode()}
                for found in images
            ],
            "max_tokens": max_tokens,
            "hold": hold,
        }
        try:
            read = self.roles.call("POST", "meter", body=asked, timeout=READ_TIMEOUT)
        except HTTPException:
            self.give_back(reservation.id)
            raise
        if read.status_code != 200:
            if hold or ai_revision is not None:
                self.give_back(reservation.id)
            if read.status_code == 409 and ai_revision is not None:
                raise NewQuoteNeeded()
            raise refused(read.status_code, _json(read))
        # The header shows the balance after the reading, not a minute later.
        self.shown.forget(person)
        return MeterAnswer.model_validate(read.json())

    def recover_page(self, owner: TokenOwner, reservation: UUID) -> MeterAnswer | None:
        """Under the page lock after an interruption. ID either releases an unfinished
        reservation or confirms it was drawn. Never assume a network failure means free."""
        answer = self.roles.call("POST", f"tokens/reservations/{reservation}/return")
        if answer.status_code == 200:
            return None
        if answer.status_code != 409:
            raise unavailable()
        return self._paid(owner, reservation)

    def _paid(self, owner: TokenOwner, reservation: UUID) -> MeterAnswer:
        found = self.roles.call("GET", f"meter/{reservation}/answer")
        if found.status_code == 410:
            raise PaidAnswerExpired()
        if found.status_code != 200:
            raise unavailable()
        answer = MeterAnswer.model_validate(found.json())
        paid = answer.reservation
        if (
            paid.id != reservation
            or paid.owner != owner
            or paid.state != TokenReservationState.DRAWN
        ):
            raise unavailable()
        return answer

    def draw(self, person: str, reservation: UUID, amount: int) -> None:
        """Draw what a held reading cost, now that it is used. If ID does not answer, the
        reservation goes back by itself after a while, and the reading cost nothing."""
        try:
            drawn = self.roles.call(
                "POST", f"tokens/reservations/{reservation}/draw", body={"amount": amount}
            )
        except HTTPException:
            LOGGER.warning("Reservationen gick inte att dra; den går tillbaka av sig själv.")
            return
        if drawn.status_code != 200:
            LOGGER.warning("ID drog inte reservationen: %s.", drawn.status_code)
        self.shown.forget(person)

    def give_back(self, reservation: UUID) -> None:
        """Nothing is drawn: the reading failed, or was not used."""
        try:
            self.roles.call("POST", f"tokens/reservations/{reservation}/return")
        except HTTPException:
            LOGGER.warning("Reservationen gick inte att lämna tillbaka; den går ut av sig själv.")


class ShownBalance:
    """Saldot i sidhuvudet (TOKEN-01): the tokens left on the person's own account, asked of ID
    at most once a minute per person, since the header asks the hub often. None when ID does
    not answer; the header then leaves it out."""

    def __init__(
        self,
        tokens: IdTokens,
        seconds: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.tokens = tokens
        self.seconds = seconds
        self.clock = clock
        self._seen: dict[str, tuple[float, int | None]] = {}
        self._lock = threading.Lock()

    def __call__(self, person: str) -> int | None:
        now = self.clock()
        with self._lock:
            seen = self._seen.get(person)
        if seen is not None and now - seen[0] < self.seconds:
            return seen[1]
        try:
            owner = TokenOwner(kind=TokenOwnerKind.PERSON, id=UUID(person))
            available: int | None = self.tokens.balance(person, owner).available
        except (HTTPException, ValueError):
            available = None
        with self._lock:
            if len(self._seen) > 1000:
                self._seen.clear()
            self._seen[person] = (now, available)
        return available

    def forget(self, person: str) -> None:
        with self._lock:
            self._seen.pop(person, None)


def _json(answer: httpx.Response) -> object:
    try:
        found: object = answer.json()
    except ValueError:
        return None
    return found
