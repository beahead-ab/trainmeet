"""The Hub's and TKL's copy in the bucket across a normal and a rolling restart (ST26).

Two real spegla.py processes, each starting a small synthetic program that writes rows in
SQLite, against a fake S3 in the test's own process that records every request in order, with
the access key that made it. No real bucket, no key and no network: the fake answers on
127.0.0.1 and never checks a signature.

A normal restart is Centrera's promise (the old container stops before the new one starts):
the old one sends its last copy when it gets SIGTERM, and the new one reads it. A rolling
restart is what Kubernetes does by default: the new container starts, and is ready, before the
old one is stopped. The tests measure the order of the requests in both, and print it.
"""

from __future__ import annotations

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

import pytest

from deploy.centrera import spegla

ROOT = Path(__file__).resolve().parents[1]
SPEGLA = ROOT / "deploy" / "centrera" / "spegla.py"
COPY = "hubben.tar.gz"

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


@dataclass
class Event:
    at: float
    who: str
    what: str
    name: str = ""
    rows: frozenset[str] | None = None


@dataclass
class FakeS3:
    """A bucket in memory that records every request, in the order they came."""

    objects: dict[str, bytes] = field(default_factory=dict)
    events: list[Event] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)
    started: float = field(default_factory=time.monotonic)
    port: int = 0

    def note(
        self, who: str, what: str, name: str = "", found: frozenset[str] | None = None
    ) -> None:
        with self.lock:
            self.events.append(Event(time.monotonic() - self.started, who, what, name, found))

    def seed(self, tmp: Path, lines: list[str]) -> None:
        folder = tmp / "fro"
        folder.mkdir()
        with sqlite3.connect(folder / "prov.sqlite3") as db:
            db.execute("CREATE TABLE rad (text TEXT PRIMARY KEY)")
            db.executemany("INSERT INTO rad VALUES (?)", [(line,) for line in lines])
        db.close()
        self.objects[COPY] = spegla.snapshot(folder)

    def puts(self, who: str, name: str = COPY) -> list[Event]:
        return [e for e in self.events if e.who == who and e.what == "PUT" and e.name == name]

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
            lines.append(text)
        return "\n".join(lines)


def _handler(s3: FakeS3) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def _who_and_name(self) -> tuple[str, str]:
            credential = self.headers.get("Authorization", "").split("Credential=")[-1]
            return credential.split("/")[0], self.path.split("/", 2)[-1]

        def _answer(self, status: int, body: bytes = b"") -> None:
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            who, name = self._who_and_name()
            with s3.lock:
                data = s3.objects.get(name)
            s3.note(
                who,
                "GET" if data is not None else "GET (ingen)",
                name,
                rows(data) if data is not None and name == COPY else None,
            )
            self._answer(200, data) if data is not None else self._answer(404)

        def do_PUT(self) -> None:
            who, name = self._who_and_name()
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            with s3.lock:
                s3.objects[name] = body
            s3.note(who, "PUT", name, rows(body) if name == COPY else None)
            self._answer(200)

    return Handler


@pytest.fixture
def s3() -> Iterator[FakeS3]:
    fake = FakeS3()
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(fake))
    server.daemon_threads = True
    fake.port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()
    server.server_close()
    print(f"\nOrdningen:\n{fake.timeline()}")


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
        self, name: str, s3: FakeS3, tmp: Path, seconds: float, closing: float = 0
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
            "CENTRERA_DATA_S3_ENDPOINT": f"http://127.0.0.1:{s3.port}",
            "CENTRERA_DATA_S3_BUCKET": "tm-prov",
            "CENTRERA_DATA_S3_ACCESS_KEY": name,
            "CENTRERA_DATA_S3_SECRET_KEY": "syntetisk",
            "CENTRERA_DATA_SECONDS": str(seconds),
            "PROV_INKORG": str(self.inbox),
            "PROV_REDO": str(self.ready_file),
            "PROV_STANG": str(closing),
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
def instances(s3: FakeS3, tmp_path: Path) -> Iterator[list[Instance]]:
    started: list[Instance] = []
    yield started
    for instance in started:
        instance.kill()
        print(f"\n{instance.name}:\n{instance.output()}")
        instance.log.close()


def start(
    started: list[Instance], name: str, s3: FakeS3, tmp: Path, seconds: float, closing: float = 0
) -> Instance:
    instance = Instance(name, s3, tmp, seconds, closing)
    started.append(instance)
    return instance


def marker(what: str) -> str:
    return f"{what}-{uuid.uuid4().hex[:8]}"


def test_a_normal_restart_keeps_the_last_change(
    s3: FakeS3, instances: list[Instance], tmp_path: Path
) -> None:
    """The old container stops, and sends its last copy, before the new one starts."""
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
    assert final.at < read.at and read.rows == frozenset({"forsta", last})


def test_a_rolling_restart_loses_the_last_change_today(
    s3: FakeS3, instances: list[Instance], tmp_path: Path
) -> None:
    """Kubernetes' default: the new container is ready before the old one gets SIGTERM. The
    new one reads the copy before the old one has sent its last change, and then both write
    the same copy: the new one's first change overwrites the old one's last."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=30)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    new = start(instances, "B", s3, tmp_path, seconds=0.5)
    new.wait_ready()
    assert old.stop() == 0
    after = marker("efter")
    new.write(after)
    wait(lambda: any(after in (e.rows or ()) for e in s3.puts("B")), 10, "B:s kopia")

    read = s3.first("B", "GET")
    final_old = s3.puts("A")[-1]
    first_new = s3.puts("B")[0]
    assert read.rows == frozenset({"forsta"})
    assert read.at < final_old.at < first_new.at
    assert final_old.rows == frozenset({"forsta", last})
    assert first_new.rows == frozenset({"forsta", after})
    assert last not in new.rows()
    assert rows(s3.objects[COPY]) == frozenset({"forsta", after})


def test_a_new_container_that_reads_while_the_old_one_closes_misses_its_last_change_today(
    s3: FakeS3, instances: list[Instance], tmp_path: Path
) -> None:
    """The old container gets SIGTERM and takes a while to close, as uvicorn does with the
    requests it has; the new one starts at the same moment and reads the copy first."""
    s3.seed(tmp_path, ["forsta"])
    old = start(instances, "A", s3, tmp_path, seconds=30, closing=1.5)
    old.wait_ready()
    last = marker("sista")
    old.write(last)
    s3.note("A", "SIGTERM")
    old.process.send_signal(signal.SIGTERM)
    new = start(instances, "B", s3, tmp_path, seconds=0.5)
    new.wait_ready()
    assert old.process.wait(timeout=30) == 0
    s3.note("A", "slutade")
    after = marker("efter")
    new.write(after)
    wait(lambda: any(after in (e.rows or ()) for e in s3.puts("B")), 10, "B:s kopia")

    read = s3.first("B", "GET")
    final_old = s3.puts("A")[-1]
    assert read.at < final_old.at and read.rows == frozenset({"forsta"})
    assert last not in new.rows()
    assert rows(s3.objects[COPY]) == frozenset({"forsta", after})
