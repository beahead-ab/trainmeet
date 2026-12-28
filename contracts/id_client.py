"""Return page and display rules for the Hub, CAD and Catalog after TrainMeet ID login."""

from collections.abc import Mapping


def safe_next(value: str | None) -> str:
    """Return to a page in the same app. ID itself also excludes its realm paths."""
    if (
        not value
        or len(value) > 500
        or not value.startswith("/")
        or value.startswith("//")
        or value.startswith("/api/")
        or "\\" in value
        or any(ord(char) < 32 or ord(char) == 127 for char in value)
    ):
        return "/"
    return value


def display_name(claims: Mapping[str, object]) -> str:
    """Use only the name fields of claims already checked by the app."""
    name = claims.get("name")
    if not isinstance(name, str) or not name.strip():
        parts = [claims.get("given_name"), claims.get("family_name")]
        name = " ".join(part for part in parts if isinstance(part, str))
    return " ".join(name.split())[:80].strip() or "Utan namn"


def initials(name: str) -> str:
    parts = [part for part in name.split() if part[:1].isalnum()]
    letters = "".join(part[0] for part in parts[:2]).upper()
    return letters or "?"
