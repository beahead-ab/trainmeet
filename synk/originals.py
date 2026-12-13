"""Transport of the original pages of a duty (LF13). Never public attachments."""

from __future__ import annotations

import base64
import hashlib
from typing import Protocol

from contracts.meet import MeetPackage
from contracts.sync import SourceFile
from synk.store import SyncError


class Originals(Protocol):
    def original(self, meet: str, duty: str, digest: str) -> bytes | None: ...

    def keep_original(self, meet: str, duty: str, data: bytes) -> None: ...


def expected(meet: str, package: MeetPackage | None) -> dict[str, str]:
    if package is None:
        return {}
    if package.meet.id != meet:
        raise SyncError("Träffpaketet hör till en annan träff.")
    return {d.id: d.original_sha256 for d in package.duties if d.original_sha256}


def pack(store: Originals | None, meet: str, package: MeetPackage | None) -> list[SourceFile]:
    """Only for an authenticated transfer of the meet's home or a newly published version."""
    files = []
    for duty, digest in expected(meet, package).items():
        data = store.original(meet, duty, digest) if store else None
        if data is None:
            raise SyncError("Köruppdragets original saknas på hubben.")
        files.append(SourceFile(id=duty, data=base64.b64encode(data).decode("ascii")))
    return files


def receive(
    store: Originals, meet: str, package: MeetPackage | None, files: list[SourceFile]
) -> None:
    needed = expected(meet, package)
    if len(files) != len(needed) or {f.id for f in files} != set(needed):
        raise SyncError("Köruppdragens original stämmer inte med träffpaketet.")
    for item in files:
        try:
            data = base64.b64decode(item.data, validate=True)
        except ValueError as error:
            raise SyncError("Köruppdragets original går inte att läsa.") from error
        keep(store, meet, item.id, needed[item.id], data)


def keep(store: Originals, meet: str, duty: str, digest: str, data: bytes) -> None:
    if (
        not data.startswith(b"%PDF-")
        or not data.rstrip().endswith(b"%%EOF")
        or hashlib.sha256(data).hexdigest() != digest
    ):
        raise SyncError("Köruppdragets original stämmer inte med versionen.")
    store.keep_original(meet, duty, data)
