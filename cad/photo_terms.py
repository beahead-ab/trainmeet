"""Approval for one CAD photo operation (TOKEN-31). No keys, URLs or photos in the receipt."""

from __future__ import annotations

import hashlib
import json
import struct
from uuid import UUID

from cad.errors import unavailable
from contracts.cad import PhotoRead
from contracts.tokens import TOKENS_PER_PAGE, TokenBalance, TokenOwner


def terms_for(
    person: UUID,
    payer: TokenOwner,
    balance: TokenBalance,
    text: str,
    recipient: str,
) -> str:
    """The ID connection changes on reconnect, including the same model at another provider."""
    if not balance.ai_revision or balance.owner != payer:
        raise unavailable()
    scope = [
        text,
        str(person),
        payer.kind.value,
        str(payer.id),
        balance.title,
        balance.ai_revision,
        balance.own_ai,
        None if balance.own_ai else recipient,
        0 if balance.own_ai else TOKENS_PER_PAGE,
    ]
    return "photo-" + hashlib.sha256(json.dumps(scope).encode()).hexdigest()[:32]


def _quote(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def read_quote(terms: str, job: UUID, ask: PhotoRead) -> str:
    """Match the browser's DataView exactly, independent of JSON decimal formatting.
    The immutable upload is identified by its job. A new frame needs a new request."""
    corners = b"".join(struct.pack(">dd", x or 0, y or 0) for x, y in ask.corners)
    return _quote(
        terms,
        "read",
        str(job),
        str(ask.kant1),
        str(ask.gable_a if ask.gable_a is not None else -1),
        str(ask.frame if ask.frame is not None else -1),
        corners.hex(),
    )


def closeup_quote(terms: str, job: UUID, key: str, data: bytes) -> str:
    return _quote(terms, "closeup", str(job), key, hashlib.sha256(data).hexdigest())
