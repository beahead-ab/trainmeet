"""The remote interlocking on this Pi (FR46, TKL80).

At home the Hub, the local interlockings and the remote interlocking run on the same Pi, so
remote control at home takes the same path as at the meet. The installation writes the choice
to ``/etc/trainmeet/fjarr``. Without that file the remote interlocking is off, and an update
leaves a choice that is already there. ``python -m tkl.hemma`` starts it only when the file
names a remote area.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

from pydantic import Field, ValidationError

from contracts.common import Contract, Id

FILE = Path("/etc/trainmeet/fjarr")
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$")
_AREA_PROBLEM = (
    "Fjärrområdets id får bara vara bokstäver, siffror, punkt, understreck, kolon och "
    "bindestreck, och måste börja med en bokstav eller siffra."
)
BAD_FILE = "Filen med fjärrställverket går inte att läsa. Fjärrställverket startas inte."


class PiRemote(Contract):
    """Whether this Pi runs the remote interlocking, and for which remote area (FR46)."""

    area: Id | None = Field(
        default=None,
        description="Planens fjärrområde. Tomt: fjärrställverket startas inte.",
    )


def choice_from_text(text: str) -> PiRemote:
    """The area the installation asked for. Empty text turns the remote interlocking off."""
    item = text.strip()
    if item == "":
        return PiRemote()
    if _ID.fullmatch(item) is None:
        raise ValueError(_AREA_PROBLEM)
    return PiRemote(area=item)


def dumps(choice: PiRemote) -> str:
    body = choice.model_dump(mode="json")
    return json.dumps(body, ensure_ascii=False, indent=2) + "\n"


def load(path: Path) -> PiRemote:
    """The choice in the file. A missing file is off. A broken file is refused."""
    if not path.is_file():
        return PiRemote()
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as err:
        raise ValueError(BAD_FILE) from err
    try:
        return PiRemote.model_validate_json(text)
    except ValidationError as err:
        raise ValueError(_say(err)) from err


def save(path: Path, choice: PiRemote) -> None:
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
    if args[:1] == ["--check-file"] and len(args) == 2:
        return _reject_file(Path(args[1]))
    if args[:1] == ["--file"] and len(args) == 3 and args[2] == "--av":
        save(Path(args[1]), PiRemote())
        return 0
    if args[:1] == ["--file"] and len(args) == 3:
        if _reject(args[2]) != 0:
            return 1
        save(Path(args[1]), choice_from_text(args[2]))
        return 0
    print(
        "Användning: python -m contracts.pi_remote --file SÖKVÄG FJÄRROMRÅDE",
        file=sys.stderr,
    )
    print("python -m contracts.pi_remote --file SÖKVÄG --av", file=sys.stderr)
    print("python -m contracts.pi_remote --check FJÄRROMRÅDE", file=sys.stderr)
    print("python -m contracts.pi_remote --check-file SÖKVÄG", file=sys.stderr)
    print("Utan fjärrområde, eller med --av, är fjärrställverket av.", file=sys.stderr)
    return 2


def _reject(text: str) -> int:
    try:
        choice_from_text(text)
    except ValueError as err:
        print(str(err), file=sys.stderr)
        return 1
    return 0


def _reject_file(path: Path) -> int:
    try:
        load(path)
    except ValueError as err:
        print(str(err), file=sys.stderr)
        return 1
    return 0


def _say(err: ValidationError) -> str:
    for item in err.errors():
        if str(item.get("type", "")) == "string_pattern_mismatch":
            return _AREA_PROBLEM
        loc = item.get("loc") or ()
        if "area" in loc:
            return _AREA_PROBLEM
    return BAD_FILE


if __name__ == "__main__":
    sys.exit(main())
