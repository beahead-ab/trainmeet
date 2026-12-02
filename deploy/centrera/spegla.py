"""Keeps a service's SQLite files across restarts on Centrera (ST26), where only /tmp can be
written and /tmp is lost when the container stops: the Hub's and TKL's data folder is copied to
a bucket of its own, and read back from it when the container starts.

    python deploy/centrera/spegla.py -- <kommando> [argument ...]

Before the command starts, the last copy is fetched from the bucket and unpacked into the data
folder; with no copy there, the service starts empty. While it runs, the folder is copied every
CENTRERA_DATA_SECONDS seconds, and once more when it stops. A copy is sent only when something
has changed. The SQLite files are copied with SQLite's own backup, so a copy is whole even while
the service writes. If the bucket cannot be read at the start, the command never starts: an
empty service would otherwise overwrite the last good copy.

Only one container at a time may run with the same copy. At worst the changes since the last
copy are lost, when the container is stopped without warning.

CENTRERA_DATA_DIR        The data folder, in /tmp, for example /tmp/data.
CENTRERA_DATA_NAME       The copy's name in the bucket, for example hubben: hubben.tar.gz.
CENTRERA_DATA_S3_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY and _SECRET_KEY
                         The bucket, as Catalog's (deploy/centrera/README.md). Without it the
                         command runs as is, and the log says that the data is lost at restart.
CENTRERA_DATA_SECONDS    How often, default 60.

Only the standard library. A key or an address is never written out.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import os
import signal
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import FrameType

if __package__:
    from deploy.centrera import prov_hink
else:  # Run as a file, as the start commands do.
    import prov_hink  # type: ignore[import-not-found, no-redef]

SKIPPED = ("-wal", "-shm", "-journal")
"""SQLite's own side files: the backup has what they hold."""
LIMIT = 512_000_000
"""The largest copy fetched, in bytes."""


def _is_sqlite(path: Path) -> bool:
    with path.open("rb") as file:
        return file.read(16) == b"SQLite format 3\0"


def snapshot(folder: Path) -> bytes:
    """The folder as a gzipped tar, the same bytes for the same content: the SQLite files
    through SQLite's backup, the others as they are, in a fixed order and without times."""
    out = io.BytesIO()
    with (
        tempfile.TemporaryDirectory(dir=folder.parent) as scratch,
        gzip.GzipFile(fileobj=out, mode="wb", mtime=0) as packed,
        tarfile.open(fileobj=packed, mode="w", format=tarfile.PAX_FORMAT) as tar,
    ):
        for path in sorted(p for p in folder.rglob("*") if p.is_file()):
            if path.name.endswith(SKIPPED):
                continue
            name = path.relative_to(folder).as_posix()
            source = path
            if _is_sqlite(path):
                source = Path(scratch) / "kopia.sqlite3"
                source.unlink(missing_ok=True)
                with sqlite3.connect(path) as live, sqlite3.connect(source) as copy:
                    live.backup(copy)
                live.close()
                copy.close()
            info = tarfile.TarInfo(name)
            info.size = source.stat().st_size
            info.mode = 0o600
            with source.open("rb") as data:
                tar.addfile(info, data)
    return out.getvalue()


def restore(folder: Path, data: bytes) -> list[str]:
    """Unpacks a copy into the folder; returns the files."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        names = [member.name for member in tar.getmembers() if member.isfile()]
        tar.extractall(folder, filter="data")
    return names


@dataclass(frozen=True)
class Bucket:
    endpoint: str
    bucket: str
    region: str
    access: str
    secret: str

    @staticmethod
    def from_env(source: Mapping[str, str]) -> Bucket | None:
        prefix = "CENTRERA_DATA_S3"
        endpoint = source.get(f"{prefix}_ENDPOINT", "").strip().rstrip("/")
        bucket = source.get(f"{prefix}_BUCKET", "").strip()
        if not endpoint and not bucket:
            return None
        access = source.get(f"{prefix}_ACCESS_KEY", "").strip()
        secret = source.get(f"{prefix}_SECRET_KEY", "").strip()
        if not endpoint.startswith(("https://", "http://")) or not bucket or not access:
            raise SystemExit(
                f"{prefix}_ENDPOINT, _BUCKET, _ACCESS_KEY och _SECRET_KEY ska alla vara satta."
            )
        if not secret:
            raise SystemExit(f"{prefix}_SECRET_KEY saknas.")
        region = source.get(f"{prefix}_REGION", "").strip() or "us-east-1"
        return Bucket(endpoint, bucket, region, access, secret)

    def _request(self, method: str, name: str, body: bytes = b"") -> urllib.request.Request:
        address = f"{self.endpoint}/{self.bucket}/{name}"
        headers = prov_hink.signed(
            method, address, self.region, self.access, self.secret, datetime.now(UTC), body
        )
        return urllib.request.Request(
            address, data=body if method == "PUT" else None, method=method, headers=headers
        )

    def get(self, name: str) -> bytes | None:
        """The copy, or None when the bucket has none. Anything else stops the start."""
        try:
            with urllib.request.urlopen(self._request("GET", name), timeout=60) as answer:
                data: bytes = answer.read(LIMIT + 1)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise SystemExit(f"Kopian kunde inte läsas ur hinken: {error.code}.") from None
        except (urllib.error.URLError, OSError):
            raise SystemExit("Hinken går inte att nå; tjänsten startar inte.") from None
        if len(data) > LIMIT:
            raise SystemExit("Kopian i hinken är för stor.")
        return data

    def put(self, name: str, data: bytes) -> int:
        try:
            with urllib.request.urlopen(self._request("PUT", name, data), timeout=60) as answer:
                status: int = answer.status
        except urllib.error.HTTPError as error:
            status = error.code
        except (urllib.error.URLError, OSError):
            status = 0
        return status


class Mirror:
    def __init__(self, folder: Path, bucket: Bucket, name: str) -> None:
        self.folder, self.bucket, self.object = folder, bucket, f"{name}.tar.gz"
        self.sent = ""

    def fetch(self) -> None:
        data = self.bucket.get(self.object)
        if data is None:
            self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            print(f"Spegla: ingen kopia {self.object} i hinken; tjänsten börjar tom.", flush=True)
            return
        files = restore(self.folder, data)
        self.sent = hashlib.sha256(snapshot(self.folder)).hexdigest()
        print(f"Spegla: {len(files)} filer lästa ur {self.object}.", flush=True)

    def send(self) -> None:
        data = snapshot(self.folder)
        digest = hashlib.sha256(data).hexdigest()
        if digest == self.sent:
            return
        status = self.bucket.put(self.object, data)
        if status == 200:
            self.sent = digest
            print(f"Spegla: kopian {self.object} sparad ({len(data)} byte).", flush=True)
        else:
            print(f"Spegla: kopian kunde inte sparas ({status or 'ingen kontakt'}).", flush=True)


def main(argv: list[str]) -> int:
    if "--" not in argv or argv.index("--") == len(argv) - 1:
        raise SystemExit(__doc__)
    command = argv[argv.index("--") + 1 :]
    source = dict(os.environ)
    folder = Path(source.get("CENTRERA_DATA_DIR", "").strip() or "/tmp/data")
    bucket = Bucket.from_env(source)
    if bucket is None:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        print("Spegla: ingen hink; datan försvinner när containern startar om.", flush=True)
        os.execv(command[0], command)
    name = source.get("CENTRERA_DATA_NAME", "").strip()
    if not name.replace("-", "").isalnum():
        raise SystemExit("CENTRERA_DATA_NAME saknas eller har andra tecken än a–z, 0–9 och -.")
    seconds = float(source.get("CENTRERA_DATA_SECONDS", "") or 60)
    mirror = Mirror(folder, bucket, name)
    mirror.fetch()
    child = subprocess.Popen(command)
    stopping = False

    def stop(signum: int, _frame: FrameType | None) -> None:
        nonlocal stopping
        stopping = True
        if child.poll() is None:
            child.send_signal(signum)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    next_copy = time.monotonic() + seconds
    while child.poll() is None:
        time.sleep(0.5)
        if not stopping and time.monotonic() >= next_copy:
            mirror.send()
            next_copy = time.monotonic() + seconds
    code = child.wait()
    mirror.send()
    # Stopped by a signal, as uvicorn ends after SIGTERM: the shell's way, 128 + the signal.
    return 128 - code if code < 0 else code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
