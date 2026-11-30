"""Överlåtelse (CAT-216, C26): the owner offers, the new owner accepts.

No `from __future__ import annotations` here, as in fleet_api.py: FastAPI reads the local
dependencies from the annotations.

The offer is the owner's, including a club's administrator (CAT-51). Accepting and declining
are the person's own, in their own fleet, never with ?fleet=.
"""

from collections.abc import Callable
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends

from catalog.access import Access, Right, Work
from catalog.fleet import Fleet, Refused
from catalog.fleet_api import needs
from catalog.transfer import Transfers
from contracts.catalog import (
    Account,
    ProblemCode,
    Removed,
    TransferOffer,
    TransferRequest,
    TransferState,
    Vehicle,
)

API = "/api/catalog/1"


def router(
    transfers: Transfers,
    fleet: Fleet,
    logged_in: Callable[..., Account | None],
    access: Access,
) -> APIRouter:
    def person(account: Annotated[Account | None, Depends(logged_in)]) -> UUID:
        if account is None:
            raise Refused(401, ProblemCode.LOGIN, "Logga in först.")
        return account.id

    Person = Annotated[UUID, Depends(person)]
    Own = Annotated[Work, Depends(needs(access, logged_in, Right.OWNER))]
    routes = APIRouter(prefix=API)

    @routes.post("/vehicles/{vehicle}/transfer")
    def offer(vehicle: UUID, body: TransferRequest, work: Own) -> TransferState:
        return transfers.offer(work.owner, work.person, vehicle, body)

    @routes.get("/vehicles/{vehicle}/transfer")
    def state(vehicle: UUID, work: Own) -> TransferState:
        return transfers.state(work.owner, vehicle)

    @routes.delete("/vehicles/{vehicle}/transfer")
    def cancel(vehicle: UUID, version: int, work: Own) -> Removed:
        transfers.cancel(work.owner, vehicle, version)
        return Removed(id=vehicle)

    @routes.get("/transfers")
    def incoming(me: Person) -> list[TransferOffer]:
        return transfers.incoming(me)

    @routes.post("/transfers/{offer}/accept")
    def accept(offer: UUID, me: Person) -> Vehicle:
        vehicle = transfers.accept(me, offer)
        return fleet.get(me, vehicle)

    @routes.post("/transfers/{offer}/decline")
    def decline(offer: UUID, me: Person) -> Removed:
        transfers.decline(me, offer)
        return Removed(id=offer)

    return routes
