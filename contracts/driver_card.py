"""LOK-16. Only the reusable part of the volunteer driver's profile, shared with ID."""

import base64
from typing import Self
from uuid import UUID

from pydantic import Field, model_validator

from contracts.common import Contract, Language, Text
from contracts.meet import DriverLevel

ICON_BYTES = 96 * 1024


def icon_type(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) > 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


class DriverCard(Contract):
    """No meet, train, position, state, login data or service belongs in this card."""

    name: Text = Field(max_length=40)
    level: DriverLevel
    language: Language
    photo_base64: str | None = Field(default=None, max_length=4 * (ICON_BYTES // 3))

    @model_validator(mode="after")
    def _checked(self) -> Self:
        if "\x00" in self.name or self.model_extra:
            raise ValueError("Ogiltigt fält i förarprofilen.")
        if self.photo_base64 is not None:
            data = base64.b64decode(self.photo_base64, validate=True)
            if len(data) > ICON_BYTES or not icon_type(data):
                raise ValueError("Välj en liten PNG-, JPEG- eller WebP-bild.")
        return self


class SavedDriver(Contract):
    """GET without a saved profile returns two nulls. A write compares the version."""

    version: UUID | None = None
    profile: DriverCard | None = None


class SaveDriver(Contract):
    version: UUID | None
    profile: DriverCard
