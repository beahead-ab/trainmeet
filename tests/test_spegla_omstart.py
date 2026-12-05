"""The Hub's and TKL's copy in the bucket across a normal and a rolling restart (ST26).

Two real spegla.py processes, each starting a small synthetic program that writes rows in
SQLite, against a fake S3 in the test's own process that records every request in order, with
the container that made it. No real bucket, no key and no network: the fake answers on
127.0.0.1 and never checks a signature. With PROV_S3_ENDPOINT, PROV_S3_ACCESS_KEY and
PROV_S3_SECRET_FILE the same requests go on, unchanged, to a new bucket in a real S3 server
(the check "Centreras villkor" runs the tests so against its Versity S3 Gateway).

A normal restart is Centrera's promise (the old container stops before the new one starts):
the old one sends its last copy when it gets SIGTERM, and the new one reads it. A rolling
restart is what Kubernetes does by default: the new container starts before the old one is
stopped. Without the lease the new one read the copy before the old one had sent its last
change, and then both wrote the same copy, the new one's first change over the old one's last
(the first commit of this test, against spegla.py before the lease). With the lease the new one
waits for the old one's last copy. The tests measure the order of the requests and print it.
"""

from __future__ import annotations

import http.client
import json
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from deploy.centrera import prov_hink, spegla

ROOT = Path(__file__).resolve().parents[1]
SPEGLA = ROOT / "deploy" / "centrera" / "spegla.py"
COPY = "hubben.tar.gz"
LEASE = "hubben.lease"

PROGRAM = """\
import os, signal, sqlite3, sys, time
from pathlib import Path

data = Path(os.environ["CENTRERA_DATA_DIR"])
inbox = Path(os.environ["PROV_INKORG"])
db = sqlite3.connect(data / "prov.sqlite3", isolation_level=None)
db.execute("CREATE TABLE IF NOT EXISTS rad (text TEXT PRIMARY KEY)")
stopping = False


def stop(_signum, _frame):
    global stopping
    stopping = True


signal.signal(signal.SIGTERM, stop)
Path(os.environ["PROV_REDO"]).write_text(str(os.getpid()))
done = 0
while not stopping:
    lines = inbox.read_text().splitlines() if inbox.exists() else []
    for line in lines[done:]:
        db.execute("INSERT OR IGNORE INTO rad VALUES (?)", (line,))
    if len(lines) != done:
        done = len(lines)
        Path(str(inbox) + ".klar").write_text(str(done))
    time.sleep(0.02)
# As uvicorn, which lets the requests it has finish before it ends.
time.sleep(float(os.environ.get("PROV_STANG", "0")))
db.close()
"""


def rows(data: bytes) -> frozenset[str]:
    """The rows in a copy of the synthetic program's folder."""
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch) / "data"
        spegla.restore(folder, data)
        with sqlite3.connect(folder / "prov.sqlite3") as db:
            found = frozenset(r for (r,) in db.execute("SELECT text FROM rad"))
        db.close()
    return found


def describe(name: str, data: bytes) -> tuple[frozenset[str] | None, str]:
    """The rows in a copy, or the state of the lease."""
    if name == COPY:
        return rows(data), ""
    lease = json.loads(data)
    if lease.get("failed"):
        return None, "misslyckad"
    return None, "släppt" if lease["released"] else f"slag {lease['beat']}"


@dataclass
class Event:
    at: float
    who: str
    what: str
    name: str = ""
    rows: frozenset[str] | None = None
    detail: str = ""


@dataclass
class S3:
    """The bucket the containers copy to. Each container reaches it on a port of its own, so
    that every request is recorded, in the order it came, with the container that made it. The
    bucket is in memory, or, with PROV_S3_ENDPOINT, a new bucket in a real S3 server that the
    requests are passed on to unchanged (the check "Centreras villkor" does that with its Versity
    S3 Gateway)."""

    upstream: spegla.Bucket | None = None
    objects: dict[str, bytes] = field(default_factory=dict)
    events: list[Event] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)
    started: float = field(default_factory=time.monotonic)
    servers: dict[str, ThreadingHTTPServer] = field(default_factory=dict)
    faults: dict[tuple[str, str], int] = field(default_factory=dict)
    """Writes that fail with 503 before they reach the bucket, per container and object: how
    many more, or -1 for every one."""

    @property
    def bucket(self) -> str:
        return self.upstream.bucket if self.upstream else "tm-prov"

    @property
    def keys(self) -> tuple[str, str]:
        return (self.upstream.access, self.upstream.secret) if self.upstream else ("prov", "prov")

    def endpoint(self, who: str) -> str:
        if who not in self.servers:
            server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(self, who))
            server.daemon_threads = True
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.servers[who] = server
        return f"http://127.0.0.1:{self.servers[who].server_address[1]}"

    def close(self) -> None:
        for server in self.servers.values():
            server.shutdown()
            server.server_close()

    def get(self, name: str) -> bytes | None:
        if self.upstream:
            status, data = self.upstream.read(name)
            assert status in (200, 404), status
            return data if status == 200 else None
        with self.lock:
            return self.objects.get(name)

    def note(
        self,
        who: str,
        what: str,
        name: str = "",
        found: frozenset[str] | None = None,
        detail: str = "",
    ) -> None:
        with self.lock:
            at = time.monotonic() - self.started
            self.events.append(Event(at, who, what, name, found, detail))

    def seed(self, tmp: Path, lines: list[str]) -> None:
        folder = tmp / "fro"
        folder.mkdir()
        with sqlite3.connect(folder / "prov.sqlite3") as db:
            db.execute("CREATE TABLE rad (text TEXT PRIMARY KEY)")
            db.executemany("INSERT INTO rad VALUES (?)", [(line,) for line in lines])
        db.close()
        if self.upstream:
            assert self.upstream.put(COPY, spegla.snapshot(folder)) == 200
        else:
            self.objects[COPY] = spegla.snapshot(folder)

    def fail(self, who: str, name: str, times: int) -> None:
        """The container's next writes of the object fail, as an S3 server that is briefly
        unavailable (times) or stays so (-1)."""
        with self.lock:
            self.faults[(who, name)] = times
        self.note(who, f"S3 felar för {name}: {'alltid' if times < 0 else f'{times} gång'}")

    def _faulted(self, who: str, name: str) -> bool:
        with self.lock:
            left = self.faults.get((who, name), 0)
            if left:
                self.faults[(who, name)] = left - 1 if left > 0 else left
            return left != 0

    def puts(self, who: str, name: str = COPY) -> list[Event]:
        return [e for e in self.events if e.who == who and e.what == "PUT" and e.name == name]

    def failed(self, who: str, name: str = COPY) -> list[Event]:
        """The container's writes of the object that the bucket did not keep."""
        return [
            e for e in self.events if e.who == who and e.what.startswith("PUT (") and e.name == name
        ]

    def writes(self, who: str) -> list[Event]:
        """Every write by the container, the copy and the lease."""
        return [e for e in self.events if e.who == who and e.what == "PUT"]

    def taken(self, who: str) -> Event:
        """When the container took the lease."""
        return next(e for e in self.puts(who, LEASE) if e.detail == "slag 0")

    def released(self, who: str) -> Event:
        return next(e for e in self.puts(who, LEASE) if e.detail == "släppt")

    def first(self, who: str, what: str, name: str = COPY) -> Event:
        return next(e for e in self.events if e.who == who and e.what == what and e.name == name)

    def timeline(self) -> str:
        lines = []
        for e in self.events:
            text = f"{e.at:7.3f} s  {e.who}  {e.what}"
            if e.name:
                text += f" {e.name}"
            if e.rows is not None:
                text += f"  [{', '.join(sorted(r.split('-')[0] for r in e.rows))}]"
            if e.detail:
                text += f"  ({e.detail})"
            lines.append(text)
        return "\n".join(lines)


def _handler(s3: S3, who: str) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def _answer(self, status: int, body: bytes = b"") -> None:
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _upstream(self, body: bytes | None) -> tuple[int, bytes]:
            """The request as it came, signature and all, to the real S3 server."""
            assert s3.upstream is not None
            parts = urlsplit(s3.upstream.endpoint)
            connection = http.client.HTTPConnection(parts.netloc, timeout=30)
            try:
                connection.request(self.command, self.path, body, dict(self.headers.items()))
                answer = connection.getresponse()
                return answer.status, answer.read()
            finally:
                connection.close()

        def do_GET(self) -> None:
            name = self.path.split("/", 2)[-1]
            if s3.upstream:
                status, data = self._upstream(None)
            else:
                with s3.lock:
                    found = s3.objects.get(name)
                status, data = (200, found) if found is not None else (404, b"")
            if status == 200:
                s3.note(who, "GET", name, *describe(name, data))
            else:
                s3.note(who, "GET (ingen)" if status == 404 else f"GET ({status})", name)
            self._answer(status, data)

        def do_PUT(self) -> None:
            name = self.path.split("/", 2)[-1]
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            if s3._faulted(who, name):
                s3.note(who, "PUT (503, påhittat fel)", name, *describe(name, body))
                self._answer(503, b"<Error><Code>SlowDown</Code></Error>")
                return
            if s3.upstream:
                status, data = self._upstream(body)
            else:
                with s3.lock:
                    s3.objects[name] = body
                status, data = 200, b""
            if status == 200:
                s3.note(who, "PUT", name, *describe(name, body))
            else:
                s3.note(who, f"PUT ({status})", name)
            self._answer(status, data)

    return Handler


@pytest.fixture
def s3() -> Iterator[S3]:
    endpoint = os.environ.get("PROV_S3_ENDPOINT", "").strip()
    upstream = None
    if endpoint:
        access = os.environ["PROV_S3_ACCESS_KEY"]
        secret = Path(os.environ["PROV_S3_SECRET_FILE"]).read_text(encoding="utf-8").strip()
        name = f"tm-omstart-{uuid.uuid4().hex[:12]}"
        assert prov_hink.make_bucket(endpoint, name, "us-east-1", access, secret) == 200
        upstream = spegla.Bucket(endpoint, name, "us-east-1", access, secret)
    bucket = S3(upstream)
    yield bucket
    bucket.close()
    print(f"\nOrdningen{' mot en riktig S3-server' if upstream else ''}:\n{bucket.timeline()}")


def wait(condition: object, timeout: float, what: str) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():  # type: ignore[operator]
            return
        time.sleep(0.02)
    raise AssertionError(f"väntade förgäves: {what}")


class Instance:
    """One container: spegla.py, which starts the synthetic program."""

    def __init__(
        self,
        name: str,
        s3: S3,
        tmp: Path,
        seconds: float,
        closing: float = 0,
        extra: dict[str, str] | None = None,
    ) -> None:
        self.name, self.s3 = name, s3
        self.dir = tmp / name
        self.dir.mkdir()
        self.data, self.inbox, self.ready_file = (
            self.dir / "data",
            self.dir / "inkorg",
            self.dir / "redo",
        )
        program = self.dir / "program.py"
        program.write_text(PROGRAM)
        env = {
            "PATH": os.environ.get("PATH", ""),
            "LANG": "C.UTF-8",
            "HOSTNAME": f"container-{name.lower()}",
            "CENTRERA_DATA_DIR": str(self.data),
            "CENTRERA_DATA_NAME": "hubben",
            "CENTRERA_DATA_S3_ENDPOINT": s3.endpoint(name),
            "CENTRERA_DATA_S3_BUCKET": s3.bucket,
            "CENTRERA_DATA_S3_ACCESS_KEY": s3.keys[0],
            "CENTRERA_DATA_S3_SECRET_KEY": s3.keys[1],
            "CENTRERA_DATA_SECONDS": str(seconds),
            "PROV_INKORG": str(self.inbox),
            "PROV_REDO": str(self.ready_file),
            "PROV_STANG": str(closing),
            **(extra or {}),
        }
        self.log = (self.dir / "spegla.log").open("w")
        s3.note(name, "startar")
        self.process = subprocess.Popen(
            [sys.executable, str(SPEGLA), "--", sys.executable, str(program)],
            env=env,
            stdout=self.log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.lines: list[str] = []

    def ready(self) -> bool:
        """As a readiness probe: the program has started."""
        return self.ready_file.exists()

    def wait_ready(self, timeout: float = 15) -> None:
        wait(self.ready, timeout, f"{self.name} redo")
        self.s3.note(self.name, "redo")

    def write(self, line: str) -> None:
        """A change through the service, committed in its SQLite before it returns."""
        self.lines.append(line)
        scratch = self.dir / "inkorg.ny"
        scratch.write_text("".join(f"{x}\n" for x in self.lines))
        os.replace(scratch, self.inbox)
        done = Path(f"{self.inbox}.klar")
        wait(lambda: done.exists() and int(done.read_text() or 0) >= len(self.lines), 10, line)
        self.s3.note(self.name, f"skrev {line.split('-')[0]}")

    def rows(self) -> frozenset[str]:
        with sqlite3.connect(self.data / "prov.sqlite3") as db:
            found = frozenset(r for (r,) in db.execute("SELECT text FROM rad"))
        db.close()
        return found

    def stop(self) -> int:
        """As Centrera and Kubernetes stop a container: SIGTERM, then wait."""
        self.s3.note(self.name, "SIGTERM")
        self.process.send_signal(signal.SIGTERM)
        code = self.process.wait(timeout=30)
        self.s3.note(self.name, f"slutade ({code})")
        return code

    def output(self) -> str:
        self.log.flush()
        return (self.dir / "spegla.log").read_text()

    def kill(self) -> None:
        """Stopped without warning, the synthetic program with it."""
        if self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
            self.process.wait(timeout=10)


@pytest.fixture
def instances(s3: S3, tmp_path: Path) -> Iterator[list[Instance]]:
    started: list[Instance] = []
    yield started
    for instance in started:
        instance.kill()
        print(f"\n{instance.name}:\n{instance.output()}")
        instance.log.close()


def start(
    started: list[Instance],
    name: str,
    s3: S3,
    tmp: Path,
    seconds: float,
    closing: float = 0,
    extra: dict[str, str] | None = None,
) -> Instance:
    instance = Instance(name, s3, tmp, seconds, closing, extra)
    started.append(instance)
    return instance


def marker(what: str) -> str:
    return f"{what}-{uuid.uuid4().hex[:8]}"


def test_a_normal_restart_keeps_the_last_change(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The old container stops, sends its last copy and releases the lease, before the new one
    starts; the new one takes the lease at once and reads the last change."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=30)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    assert old.stop() == 0
    new = start(instances, "B", s3, tmp_path, seconds=30)
    new.wait_ready()

    assert new.rows() == frozenset({"forsta", last})
    final = s3.puts("A")[-1]
    read = s3.first("B", "GET")
    assert final.rows == frozenset({"forsta", last})
    assert final.at < s3.released("A").at < s3.taken("B").at < read.at
    assert read.rows == frozenset({"forsta", last})
    assert "hålls av en annan container" not in new.output()


def rolling(
    s3: S3, instances: list[Instance], tmp_path: Path, closing: float
) -> tuple[Instance, Instance, str, str]:
    """The old container has a change that is only in its own SQLite (the next copy is a
    minute away) when the new one starts. Returns both, the change and the new one's first."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=30, closing=closing)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    return old, start(instances, "B", s3, tmp_path, seconds=0.5), last, marker("efter")


def assert_one_writer_after_the_other(s3: S3, new: Instance, last: str, after: str) -> None:
    final_old = s3.puts("A")[-1]
    read = s3.first("B", "GET")
    taken = s3.taken("B")
    assert final_old.rows == frozenset({"forsta", last})
    assert final_old.at < s3.released("A").at < taken.at < read.at
    assert read.rows == frozenset({"forsta", last})
    assert new.rows() >= {"forsta", last}
    # The old container wrote nothing, neither the copy nor the lease, after the new one took
    # it, and every copy the new one wrote has the old one's last change.
    assert all(e.at < taken.at for e in s3.writes("A"))
    assert all(last in (e.rows or ()) for e in s3.puts("B"))
    assert rows(s3.get(COPY) or b"") == frozenset({"forsta", last, after})


def test_a_rolling_restart_waits_for_the_old_container_and_keeps_its_last_change(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """Kubernetes' default order. The new container waits, and is not ready, while the old one
    holds the lease; so a readiness probe would hold the rollout until the old one is stopped
    some other way. Here it is stopped as Kubernetes would without a readiness probe."""
    old, new, last, after = rolling(s3, instances, tmp_path, closing=0)
    wait(lambda: "hålls av en annan container" in new.output(), 15, "B väntar på låset")
    s3.note("B", "väntar")
    time.sleep(1)
    assert not new.ready()
    assert old.stop() == 0
    new.wait_ready()
    new.write(after)
    wait(lambda: any(after in (e.rows or ()) for e in s3.puts("B")), 10, "B:s kopia")

    assert_one_writer_after_the_other(s3, new, last, after)
    assert "låset hubben.lease taget (ledigt)" in new.output()


def test_a_new_container_that_starts_while_the_old_one_closes_waits_for_its_last_copy(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The old container gets SIGTERM and takes a while to close, as uvicorn does with the
    requests it has; the new one starts at the same moment."""
    old, new, last, after = rolling(s3, instances, tmp_path, closing=1.5)
    s3.note("A", "SIGTERM")
    old.process.send_signal(signal.SIGTERM)
    new.wait_ready()
    assert old.process.wait(timeout=30) == 0
    s3.note("A", "slutade")
    new.write(after)
    wait(lambda: any(after in (e.rows or ()) for e in s3.puts("B")), 10, "B:s kopia")

    assert_one_writer_after_the_other(s3, new, last, after)
    assert s3.first("B", "GET", LEASE).at < s3.puts("A")[-1].at


def test_a_container_stopped_without_warning_is_taken_over_when_its_lease_runs_out(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """Killed, so the lease is never released: the new container waits three copy intervals
    without a renewal, and reads the last copy. What changed after it is lost, as before."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=0.5)
    old.wait_ready()
    copied = marker("kopierad")
    old.write(copied)
    wait(lambda: any(copied in (e.rows or ()) for e in s3.puts("A")), 10, "A:s kopia")
    old.kill()
    s3.note("A", "dödad")
    beat = s3.puts("A", LEASE)[-1]
    new = start(instances, "B", s3, tmp_path, seconds=0.5)
    new.wait_ready()

    taken = s3.taken("B")
    assert taken.at - beat.at >= 1.5
    assert new.rows() == frozenset({"forsta", copied})
    assert "den förra containern antas stoppad" in new.output()


def test_a_paused_container_whose_lease_was_taken_writes_nothing_more(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The old container's spegla.py stops (as a frozen node would) while its program goes on.
    The new one takes the lease when it runs out. When the old one wakes it finds the lease
    taken: it writes nothing, neither the copy nor the lease, and stops its program; what was
    written to it while it was frozen is lost, and never written over the new one's copy."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=0.5)
    old.wait_ready()
    before = marker("fore")
    old.write(before)
    wait(lambda: any(before in (e.rows or ()) for e in s3.puts("A")), 10, "A:s kopia")
    copy = s3.puts("A")[-1]
    wait(lambda: s3.puts("A", LEASE)[-1].at > copy.at, 10, "A förnyar låset")
    time.sleep(0.15)
    os.kill(old.process.pid, signal.SIGSTOP)
    s3.note("A", "SIGSTOP")
    frozen = marker("fryst")
    old.write(frozen)
    new = start(instances, "B", s3, tmp_path, seconds=0.5)
    new.wait_ready()
    after = marker("hosb")
    new.write(after)
    wait(lambda: any(after in (e.rows or ()) for e in s3.puts("B")), 10, "B:s kopia")
    os.kill(old.process.pid, signal.SIGCONT)
    s3.note("A", "SIGCONT")
    assert old.process.wait(timeout=15) == 1
    s3.note("A", "slutade (1)")

    taken = s3.taken("B")
    assert all(e.at < taken.at for e in s3.writes("A"))
    assert frozen not in new.rows()
    assert rows(s3.get(COPY) or b"") == frozenset({"forsta", before, after})
    assert "en annan container har tagit hubben.lease" in old.output()


def test_a_last_copy_saved_on_a_second_try_is_handed_over(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The bucket refuses the old container's last copy once. The old one tries again, and only
    then releases the lease; the new one reads the last change."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=30)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    s3.fail("A", COPY, 1)
    assert old.stop() == 0
    new = start(instances, "B", s3, tmp_path, seconds=30)
    new.wait_ready()

    refused, saved = s3.failed("A"), s3.puts("A")
    assert len(refused) == 1 and len(saved) == 1
    assert refused[0].rows == saved[0].rows == frozenset({"forsta", last})
    read = s3.first("B", "GET")
    assert refused[0].at < saved[0].at < s3.released("A").at < s3.taken("B").at < read.at
    assert read.rows == frozenset({"forsta", last})
    assert new.rows() == frozenset({"forsta", last})
    assert "kopian kunde inte sparas (503)" in old.output()
    assert "låset hubben.lease taget (ledigt)" in new.output()


def test_a_last_copy_that_cannot_be_saved_is_not_handed_over_as_saved(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The bucket refuses every last copy. The old one tries for CENTRERA_DATA_STOP_SECONDS,
    never releases the lease as saved, marks the handover as failed and ends with 1. The new
    one takes over at once, says that the last changes are missing, and reads the copy before
    them: the change is lost, and nothing claims otherwise."""
    s3.seed(tmp_path, ["forsta"])
    stop = {"CENTRERA_DATA_STOP_SECONDS": "2"}
    old = start(instances, "A", s3, tmp_path, seconds=30, extra=stop)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    s3.fail("A", COPY, -1)
    assert old.stop() == 1
    new = start(instances, "B", s3, tmp_path, seconds=30)
    new.wait_ready()

    refused = s3.failed("A")
    assert len(refused) >= 2 and all(e.rows == frozenset({"forsta", last}) for e in refused)
    assert s3.puts("A") == []
    leases = [e.detail for e in s3.puts("A", LEASE)]
    assert leases[-1] == "misslyckad" and "släppt" not in leases
    failed = s3.puts("A", LEASE)[-1]
    taken, read = s3.taken("B"), s3.first("B", "GET")
    assert refused[-1].at < failed.at < taken.at < read.at
    assert taken.at - failed.at < 5, "över direkt, inte när låset har gått ut efter 90 s"
    assert read.rows == frozenset({"forsta"})
    assert new.rows() == frozenset({"forsta"})
    assert rows(s3.get(COPY) or b"") == frozenset({"forsta"})
    assert "överlämnandet misslyckades: den sista kopian kunde inte sparas" in old.output()
    assert "låset hubben.lease släppt" not in old.output()
    assert "taget (förra containern kunde inte spara sin sista kopia)" in new.output()
    assert "överlämnandet misslyckades. Tjänsten startar med den senaste" in new.output()


def test_a_bucket_that_stays_unwritable_leaves_the_lease_to_run_out(
    s3: S3, instances: list[Instance], tmp_path: Path
) -> None:
    """The bucket refuses all the old container's writes, the copy and the lease, from just
    before its last change. It cannot mark the handover as failed either: it ends with 1, and
    the new one waits until the lease runs out, takes it as stopped, never as free, and reads
    the last copy that was saved."""
    s3.seed(tmp_path, ["forsta"])
    stop = {"CENTRERA_DATA_STOP_SECONDS": "1"}
    old = start(instances, "A", s3, tmp_path, seconds=0.5, extra=stop)
    old.wait_ready()
    wait(lambda: len(s3.puts("A", LEASE)) >= 2, 10, "A förnyar låset")
    s3.fail("A", COPY, -1)
    s3.fail("A", LEASE, -1)
    last = marker("sista")
    old.write(last)
    time.sleep(0.6)
    assert old.stop() == 1
    beat = s3.puts("A", LEASE)[-1]
    new = start(instances, "B", s3, tmp_path, seconds=0.5)
    new.wait_ready()

    assert s3.puts("A") == [] and beat.detail.startswith("slag")
    assert all(e.rows == frozenset({"forsta", last}) for e in s3.failed("A"))
    assert s3.failed("A", LEASE)[-1].detail == "misslyckad"
    assert s3.taken("B").at - beat.at >= 1.5
    assert new.rows() == frozenset({"forsta"})
    assert "kunde inte heller skrivas" in old.output()
    assert "den förra containern antas stoppad" in new.output()
    assert "taget (ledigt)" not in new.output()


def test_a_lease_that_cannot_be_read_stops_the_start() -> None:
    """As a copy that cannot be read: an empty service must never write over it."""
    bucket = spegla.Bucket("http://127.0.0.1:1", "tm-data", "us-east-1", "nyckel", "hemlighet")
    lease = spegla.Lease(bucket, "hubben", 180, "container")
    with pytest.raises(SystemExit, match="tjänsten startar inte") as error:
        lease.acquire(lambda: False)
    assert "hemlighet" not in str(error.value) and "127.0.0.1" not in str(error.value)
