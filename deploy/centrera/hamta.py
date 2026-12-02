"""Fetches a file for an image built on Centrera with Railpack and checks it against its SHA-256,
as catalog/Dockerfile does with the background removal's model (CAT-127). Another file stops the
build. Only the standard library, so that it runs before anything is installed.

    python deploy/centrera/hamta.py <adress> <sha256> <fil>
"""

from __future__ import annotations

import hashlib
import sys
import urllib.request
from pathlib import Path

LIMIT = 64_000_000
"""The largest file fetched, in bytes: a wrong address never fills the build's disk."""


def fetch(address: str, expected: str, target: Path) -> None:
    if not address.startswith("https://"):
        raise SystemExit(f"{address}: bara https.")
    with urllib.request.urlopen(address, timeout=120) as answer:
        data = answer.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise SystemExit(f"{address}: större än {LIMIT} byte.")
    found = hashlib.sha256(data).hexdigest()
    if found != expected.lower():
        raise SystemExit(f"{target.name}: fel SHA-256 {found}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def main(argv: list[str]) -> None:
    if len(argv) != 4:
        raise SystemExit(__doc__)
    fetch(argv[1], argv[2], Path(argv[3]))


if __name__ == "__main__":
    main(sys.argv)
