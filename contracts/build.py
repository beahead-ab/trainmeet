"""Samma version (#348): which change a page, a Pi and the cloud were built from, and whether two
of them are the same.

During a meet the Pi and the cloud run the same version, and an older client is told to update.
Nothing stops because two differ: the protocols say what does not go together (GRUND-18). This
only lets each say what it is, so that the person sees it before the meet.
"""

from __future__ import annotations

import re
from typing import Final

META: Final = "trainmeet-build"  # read by apps/design/src/NyVersion.tsx
_COMMIT = re.compile(r"[0-9a-f]{7,40}")


def known(commit: str | None) -> str | None:
    """The commit, if it is one: a local build says nothing."""
    found = (commit or "").strip().lower()
    return found if _COMMIT.fullmatch(found) else None


def same(one: str | None, other: str | None) -> bool | None:
    """Whether two were built from the same change. None when either does not say."""
    first, second = known(one), known(other)
    if first is None or second is None:
        return None
    length = min(len(first), len(second))
    return first[:length] == second[:length]


def with_build(html: str, commit: str | None) -> str:
    """The web app's page, saying which version it is from. A page left open across an update,
    or one the browser kept, compares it with /api/version."""
    found = known(commit)
    if found is None:
        return html
    return html.replace("<head>", f'<head><meta name="{META}" content="{found}">', 1)
