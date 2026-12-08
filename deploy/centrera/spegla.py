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

Only one container at a time writes the copy. The object <name>.lease in the same bucket names
the container that may; it renews it every time it copies, and releases it after its last copy.
A new container waits before it reads the copy and starts the command: until the old one has
released the lease, or until the lease has not been renewed for three times CENTRERA_DATA_SECONDS
by the new container's own clock, when the old one is taken to be gone. A restart in the same
container (the same HOSTNAME) does not wait. A container that finds that another has taken the
lease writes nothing more and stops its command. So a rolling update, where the new container
starts before the old one is stopped, reads the old one's last change instead of losing it, and
two containers never write the same copy in turn; the new one is not ready until the old one has
stopped, so a platform that waits for the new one to be ready before it stops the old one waits
for ever: stop the old one first. At worst the changes since the last copy are lost, when the
container is stopped without warning. The lease is read before every write; a container that
stood still for longer than the lease between that read and its write could still write once
over the new one, which only a bucket with conditional writes could stop. The first start with
the lease, after one without, must also stop the old container first: the old one has none.

The last copy is tried again, with longer and longer pauses, for CENTRERA_DATA_STOP_SECONDS after
the stop. Only a saved last copy releases the lease. When it cannot be saved the handover has
failed: the lease says so, and frees the copy for the next container, which starts from the last
copy that was saved and writes in its log that the old container's last changes are missing.
The old one then never ends with 0.

CENTRERA_DATA_DIR        The data folder, in /tmp, for example /tmp/data.
CENTRERA_DATA_NAME       The copy's name in the bucket, for example hubben: hubben.tar.gz.
CENTRERA_DATA_S3_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY and _SECRET_KEY
                         The bucket, as Catalog's (deploy/centrera/README.md). Without it the
                         command runs as is, and the log says that the data is lost at restart.
CENTRERA_DATA_SECONDS    How often, default 60. The lease is renewed as often, and taken over
                         after three times as long without a renewal.
CENTRERA_DATA_STOP_SECONDS
                         How long the last copy is tried after the stop, default 20: within
                         the 30 seconds the container has after SIGTERM.
HOSTNAME                 The container's name, which Docker and Kubernetes set.

Only the standard library. A key or an address is never written out.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import os
import secrets
import signal
import socket
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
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

    def read(self, name: str) -> tuple[int, bytes]:
        """The status and the object; the status is 0 when the bucket cannot be reached."""
        try:
            with urllib.request.urlopen(self._request("GET", name), timeout=60) as answer:
                status: int = answer.status
                data: bytes = answer.read(LIMIT + 1)
        except urllib.error.HTTPError as error:
            return error.code, b""
        except (urllib.error.URLError, OSError):
            return 0, b""
        return status, data

    def get(self, name: str) -> bytes | None:
        """The copy, or None when the bucket has none. Anything else stops the start."""
        status, data = self.read(name)
        if status == 404:
            return None
        if status == 0:
            raise SystemExit("Hinken går inte att nå; tjänsten startar inte.")
        if status != 200:
            raise SystemExit(f"Kopian kunde inte läsas ur hinken: {status}.")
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


class Lease:
    """Which container may write the copy (the module's docstring): <name>.lease in the bucket,
    with the holder, how often it is renewed and whether it has been released."""

    def __init__(self, bucket: Bucket, name: str, ttl: float, host: str) -> None:
        self.bucket, self.object, self.ttl, self.host = bucket, f"{name}.lease", ttl, host
        self.holder = f"{host}/{secrets.token_hex(6)}"
        self.beat = 0

    def _get(self) -> tuple[int, bytes, dict[str, object] | None]:
        status, data = self.bucket.read(self.object)
        if status != 200:
            return status, data, None
        try:
            value = json.loads(data)
        except ValueError:
            value = {}
        return status, data, value if isinstance(value, dict) else {}

    def _body(self, released: bool = False, failed: bool = False) -> bytes:
        body = {
            "holder": self.holder,
            "beat": self.beat,
            "ttl": self.ttl,
            "released": released,
            "failed": failed,
        }
        return json.dumps(body).encode()

    def _put(self, released: bool = False, failed: bool = False) -> bool:
        return self.bucket.put(self.object, self._body(released, failed)) == 200

    def acquire(self, stopping: Callable[[], bool]) -> bool:
        """Waits until this container may write the copy; False if it is stopped first. A
        lease that cannot be read stops the start, as a copy that cannot be read does."""
        poll, settle = min(1.0, self.ttl / 10), min(1.0, self.ttl / 6)
        seen, since, said = b"", time.monotonic(), 0.0
        while not stopping():
            status, data, current = self._get()
            if status not in (200, 404):
                raise SystemExit(
                    f"Låset {self.object} kunde inte läsas ur hinken "
                    f"({status or 'ingen kontakt'}); tjänsten startar inte."
                )
            if data != seen or status == 404:
                seen, since = data, time.monotonic()
            waited = time.monotonic() - since
            holder = str(current.get("holder", "")) if current else ""
            ttl = _seconds(current.get("ttl") if current else None, self.ttl)
            if current is not None and current.get("failed") is True:
                why = "förra containern kunde inte spara sin sista kopia"
            elif current is None or current.get("released") is True:
                why = "ledigt"
            elif holder.split("/")[0] == self.host:
                why = "förra processen i samma container är borta"
            elif waited >= ttl:
                why = f"inte förnyat på {waited:.0f} s, den förra containern antas stoppad"
            else:
                if not said or time.monotonic() - said >= 15:
                    said = time.monotonic()
                    print(
                        f"Spegla: {self.object} hålls av en annan container; väntar på att den "
                        f"sparar sin sista kopia och släpper låset ({waited:.0f} s av högst "
                        f"{ttl:.0f} s utan förnyelse).",
                        flush=True,
                    )
                time.sleep(poll)
                continue
            # Two that start at once both write; the one whose name is left has it.
            status = self.bucket.put(self.object, self._body())
            if status != 200:
                raise SystemExit(
                    f"Låset {self.object} kunde inte skrivas i hinken "
                    f"({status or 'ingen kontakt'}); tjänsten startar inte."
                )
            time.sleep(settle)
            if self.holds():
                print(f"Spegla: låset {self.object} taget ({why}).", flush=True)
                if current is not None and current.get("failed") is True:
                    print(
                        "Spegla: överlämnandet misslyckades. Tjänsten startar med den senaste "
                        "sparade kopian, utan förra containerns sista ändringar.",
                        flush=True,
                    )
                return True
            seen = b""
            time.sleep(poll)
        return False

    def holds(self) -> bool | None:
        """Whether this container still holds the lease; None when the bucket cannot say."""
        status, _data, current = self._get()
        if status not in (200, 404):
            return None
        if not current:
            return False
        return current.get("holder") == self.holder and current.get("released") is not True

    def renew(self) -> None:
        self.beat += 1
        if not self._put():
            print(f"Spegla: låset {self.object} kunde inte förnyas.", flush=True)

    def release(self) -> None:
        if self._put(released=True):
            print(f"Spegla: låset {self.object} släppt.", flush=True)

    def fail(self) -> None:
        """After a last copy that could not be saved: the lease says so, and is free."""
        if self._put(released=True, failed=True):
            print(f"Spegla: låset {self.object} säger att den sista kopian saknas.", flush=True)
        else:
            print(
                f"Spegla: låset {self.object} kunde inte heller skrivas; nästa container tar "
                f"över när det inte har förnyats på {self.ttl:.0f} s.",
                flush=True,
            )


def _seconds(value: object, fallback: float) -> float:
    if isinstance(value, int | float) and 0 < value < 86_400:
        return float(value)
    return fallback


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

    def send(self) -> bool:
        """Whether the bucket now has the folder as it is."""
        data = snapshot(self.folder)
        digest = hashlib.sha256(data).hexdigest()
        if digest == self.sent:
            return True
        status = self.bucket.put(self.object, data)
        if status == 200:
            self.sent = digest
            print(f"Spegla: kopian {self.object} sparad ({len(data)} byte).", flush=True)
            return True
        print(f"Spegla: kopian kunde inte sparas ({status or 'ingen kontakt'}).", flush=True)
        return False

    def send_last(self, deadline: float) -> bool:
        """The last copy, tried again until it is saved or the deadline has passed."""
        pause = 0.5
        while not self.send():
            if time.monotonic() + pause > deadline:
                return False
            time.sleep(pause)
            pause = min(pause * 2, 4.0)
        return True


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
    stop_seconds = float(source.get("CENTRERA_DATA_STOP_SECONDS", "") or 20)
    host = source.get("HOSTNAME", "").strip() or socket.gethostname()
    lease = Lease(bucket, name, 3 * seconds, host)
    mirror = Mirror(folder, bucket, name)
    child: subprocess.Popen[bytes] | None = None
    stopping = False
    stopped: float | None = None

    def stop(signum: int, _frame: FrameType | None) -> None:
        nonlocal stopping, stopped
        stopping = True
        stopped = stopped or time.monotonic()
        if child is not None and child.poll() is None:
            child.send_signal(signum)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    if not lease.acquire(lambda: stopping):
        return 128 + signal.SIGTERM
    try:
        mirror.fetch()
    except SystemExit:
        lease.release()
        raise
    if stopping:
        lease.release()
        return 128 + signal.SIGTERM
    child = subprocess.Popen(command)
    taken = False
    next_copy = time.monotonic() + seconds
    while child.poll() is None:
        time.sleep(0.5)
        if stopping or time.monotonic() < next_copy:
            continue
        next_copy = time.monotonic() + seconds
        held = lease.holds()
        if held is None:
            print("Spegla: låset gick inte att läsa; ingen kopia den här gången.", flush=True)
        elif not held:
            taken = stopping = True
            print(
                f"Spegla: en annan container har tagit {lease.object}; den här sparar inget mer "
                "och stänger.",
                flush=True,
            )
            child.send_signal(signal.SIGTERM)
        else:
            mirror.send()
            lease.renew()
    code = child.wait()
    if not taken:
        for _attempt in range(3):
            held = lease.holds()
            if held is not None:
                break
            time.sleep(1)
        if held and mirror.send_last((stopped or time.monotonic()) + stop_seconds):
            lease.release()
        elif held:
            taken = True
            print(
                "Spegla: överlämnandet misslyckades: den sista kopian kunde inte sparas på "
                f"{stop_seconds:.0f} s, och ändringarna sedan förra kopian finns inte i hinken.",
                flush=True,
            )
            lease.fail()
        else:
            taken = True
            print(
                "Spegla: den sista kopian skickas inte: "
                + (
                    "låset gick inte att läsa." if held is None else "en annan container har låset."
                ),
                flush=True,
            )
    if taken and code == 0:
        return 1
    # Stopped by a signal, as uvicorn ends after SIGTERM: the shell's way, 128 + the signal.
    return 128 - code if code < 0 else code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
