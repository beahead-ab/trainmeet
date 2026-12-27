"""The exact packages a run can be replayed with. No migration of stored identities."""

from __future__ import annotations

import json
from importlib.resources import files

from contracts.common import checksum
from contracts.meet import MeetPackage

# The only change in #1094 was Åsen's overview. Pin both *whole* fixtures so that
# neither another drawing nor a later timetable can silently inherit these runs.
_COMPACT = "ae3632e333af2fdc3b04db70ee5fd78b88af68406f2eb5e8554b9e0fd14d2aaa"
_ORIGINAL = "91d8e1848b07611e1c8f5efd29333bccaf2ae76352b8c3832d7305276e06eb96"


class RunPackages:
    """Write the current key. Always replay a saved run with its own station diagram."""

    def __init__(
        self, package: MeetPackage, package_key: str | None, *, preview: bool, version: int
    ) -> None:
        self.key = package_key or checksum(package.model_dump(mode="json"))
        self.by_key = {self.key: package}
        self.read_keys = (self.key, self.key)
        if version != 1 or package.meet.id != "provbanan":
            return
        # A published version has its own identity, even with the same name and content.
        if package_key is not None and (not preview or package_key != _COMPACT):
            return
        source = files("contracts").joinpath("examples/provbanan.meet.json")
        data = json.loads(source.read_bytes())
        if checksum(data) != _COMPACT or MeetPackage.model_validate(data) != package:
            return

        # Keep only the old drawing. Verify the complete reconstructed file before use.
        station = next(place for place in data["places"] if place["id"] == "asn")
        drawing = files("drift").joinpath("provbanan_asen_1024.json")
        station["station"]["outside"]["overview"] = json.loads(drawing.read_bytes())
        if checksum(data) != _ORIGINAL:
            raise ValueError("Invalid original Provbanan package")
        original = MeetPackage.model_validate(data)
        # The Hub uses the file checksum. A standalone store hashes the validated model.
        old = _ORIGINAL if package_key is not None else checksum(original.model_dump(mode="json"))
        self.by_key[old] = original
        self.read_keys = (self.key, old)

    def station_package(self, active: MeetPackage) -> MeetPackage:
        """Use the run's drawing in Provbanan. Leave published station bindings pinned."""
        return active if len(self.by_key) > 1 else self.by_key[self.key]
