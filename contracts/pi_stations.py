"""Which stations this Pi runs (STV-40, TKL54).

At home one local TKL runs every station of the layout on the same Pi, and they share one
LocoNet. The installation writes the choice to ``/etc/trainmeet/stationer``. Without that
file the list is empty: nobody has chosen yet, and an update leaves a choice that is already
there. ``python -m tkl.hemma`` opens one local TKL per station. The remote interlocking on
the same Pi (FR46) is chosen separately, in ``/etc/trainmeet/fjarr``, and stays off until that
file names a remote area. The Hub already runs on the Pi.
"""

from __future__ import annotations

import json
import os
import re
import sys
from enum import StrEnum
from pathlib import Path

from pydantic import Field, ValidationError, model_validator

from contracts.common import Contract, Id

# A guard against a broken argument, not a limit in the spec. STV-40 says every station of
# the layout, and names no maximum.
MAX_STATIONS = 64
FILE = Path("/etc/trainmeet/stationer")
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$")
_ID_PROBLEM = (
    "Stationens id får bara vara bokstäver, siffror, punkt, understreck, kolon och "
    "bindestreck, och måste börja med en bokstav eller siffra."
)


class LoconetSharing(StrEnum):
    """How the stations on this Pi reach LocoNet (STV-40)."""

    SHARED = "shared"
    """One LocoNet for every station on the Pi."""


class PiStations(Contract):
    """The stations this computer runs, in the order the installation was given them."""

    stations: list[Id] = Field(
        default_factory=list,
        max_length=MAX_STATIONS,
        description="Stationernas id, i den ordning installationen fick dem. Varje id en gång. "
        "Tom lista: Pi:n kör inga stationer här.",
    )
    loconet: LoconetSharing = Field(
        default=LoconetSharing.SHARED,
        description="Ett LocoNet för alla stationer på Pi:n (STV-40). Inget annat läge här.",
    )

    @model_validator(mode="after")
    def _once_each(self) -> PiStations:
        if len(set(self.stations)) != len(self.stations):
            raise ValueError("En station får bara stå en gång.")
        return self


def parse_ids(text: str) -> list[str]:
    """The installation's comma-separated list. Empty text is no stations."""
    if text.strip() == "":
        return []
    found: list[str] = []
    for raw in text.split(","):
        item = raw.strip()
        if item == "":
            raise ValueError("Ett stations-id saknas.")
        if _ID.fullmatch(item) is None:
            raise ValueError(_ID_PROBLEM)
        found.append(item)
    if len(found) > MAX_STATIONS:
        raise ValueError(f"Högst {MAX_STATIONS} stationer.")
    if len(set(found)) != len(found):
        raise ValueError("En station får bara stå en gång.")
    return found


def choice_from_text(text: str) -> PiStations:
    """The choice the installation asked for, with the one shared LocoNet."""
    return PiStations(stations=parse_ids(text))


def dumps(choice: PiStations) -> str:
    body = choice.model_dump(mode="json")
    return json.dumps(body, ensure_ascii=False, indent=2) + "\n"


def load(path: Path) -> PiStations:
    """The choice in the file. A missing file is an empty list, still one shared LocoNet."""
    if not path.is_file():
        return PiStations()
    return PiStations.model_validate_json(path.read_text(encoding="utf-8"))


def save(path: Path, choice: PiStations) -> None:
    """Write the choice in place. The previous file stays if the write does not finish."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(dumps(choice), encoding="utf-8")
    os.chmod(temporary, 0o644)
    os.replace(temporary, path)


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["--check"] and len(args) == 2:
        return _reject(args[1])
    if args[:1] != ["--file"] or len(args) != 3:
        print(
            "Användning: python -m contracts.pi_stations --file SÖKVÄG ID,ID",
            file=sys.stderr,
        )
        print("python -m contracts.pi_stations --check ID,ID", file=sys.stderr)
        print("En tom lista skriver inga stationer.", file=sys.stderr)
        return 2
    if _reject(args[2]) != 0:
        return 1
    save(Path(args[1]), choice_from_text(args[2]))
    return 0


def _reject(text: str) -> int:
    try:
        choice_from_text(text)
    except (ValueError, ValidationError) as err:
        print(_say(err), file=sys.stderr)
        return 1
    return 0


def _say(err: Exception) -> str:
    text = str(err)
    if "En station får bara stå en gång." in text:
        return "En station får bara stå en gång."
    if "Ett stations-id saknas." in text:
        return "Ett stations-id saknas."
    if text.startswith("Högst "):
        return text
    if _ID_PROBLEM in text:
        return _ID_PROBLEM
    return _ID_PROBLEM


if __name__ == "__main__":
    sys.exit(main())
