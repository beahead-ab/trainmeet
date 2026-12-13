"""Run one local TKL. Keep the hub, the kiosk and other stations out of its update.

The Pi service already runs as the unprivileged trainmeet user. Its child here stays alive
across a change of TKL. The last confirmed build remains selected until the new server answers.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from contextlib import closing, suppress
from pathlib import Path
from typing import Any
from urllib.request import urlopen

from tkl import program

ARCHIVE = "trainmeet-hub-pi.tar.gz"
DATABASES = ("tkl.sqlite3", "fjarr.sqlite3")
FAILED = "Uppdateringen misslyckades. TKL använder den förra versionen."
INTERRUPTED = "Uppdateringen avbröts. Den förra versionen är kvar."


class Failed(Exception):
    pass


def download(target: str, package: Path) -> None:
    """The published Pi package, including its locked requirements and TKL's web app."""
    if not program.BUILD.fullmatch(target) or program.latest() != target:
        raise Failed("Utgåvan har ändrats eller kunde inte hämtas. Läs om uppdateringen.")
    with urlopen(program.RELEASE + ARCHIVE + ".sha256", timeout=15) as result:
        checksum = result.read(256).decode("ascii").split()
    with tempfile.TemporaryFile() as archive:
        digest = hashlib.sha256()
        with urlopen(program.RELEASE + ARCHIVE, timeout=30) as result:
            while chunk := result.read(128 * 1024):
                if archive.tell() + len(chunk) > 128 * 1024 * 1024:
                    raise Failed("Paketet är för stort.")
                archive.write(chunk)
                digest.update(chunk)
        if checksum != [digest.hexdigest(), ARCHIVE]:
            raise Failed("Paketets kontrollsumma stämmer inte. Ingenting ändrades.")
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode="r:gz") as source:
            for member in source:
                if not (member.isfile() or member.isdir()) or not member.name.startswith(
                    "package/"
                ):
                    if member.isdir() and member.name == "package":
                        continue
                    raise Failed("Paketets innehåll stämmer inte.")
                source.extract(member, package, filter="data")
    root = package / "package"
    if (root / "BUILD").read_text().strip() != target or not (
        root / "web/tkl/index.html"
    ).is_file():
        raise Failed("Paketet innehåller en annan version eller saknar webbappen.")
    # Older builds without the station supervisor must not start against live data.
    unit = root / "pi/trainmeet-stallverk.service"
    if "Environment=TKL_PROGRAM_UPDATE=1" not in unit.read_text(encoding="utf-8").splitlines():
        raise Failed("Utgåvan saknar stöd för uppdatering av en station.")
    [wheel] = (root / "wheel").glob("*.whl")
    subprocess.run(
        [sys.executable, "-I", "-m", "venv", str(root / "venv")], check=True, timeout=120
    )
    install = [
        str(root / "venv/bin/python"),
        "-I",
        "-m",
        "pip",
        "--isolated",
        "install",
        "--disable-pip-version-check",
        "--no-input",
        "--quiet",
    ]
    subprocess.run(
        [*install, "--require-hashes", "-r", str(root / "requirements.txt")],
        check=True,
        timeout=600,
        cwd=root,
    )
    subprocess.run([*install, "--no-deps", str(wheel)], check=True, timeout=120, cwd=root)


def stop(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=12)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def answers(port: int, build: str) -> bool:
    try:
        url = f"http://127.0.0.1:{port}"
        with urlopen(url + "/api/version", timeout=1) as response:
            if response.headers.get("X-TrainMeet-TKL-Launcher") != "1":
                return False
            version = json.load(response)
        with urlopen(url + "/", timeout=1) as response:
            web = response.status == 200 and b"<html" in response.read(2048).lower()
        return bool(
            web and version.get("product") == "TrainMeet TKL" and version.get("commit") == build
        )
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return False


def copy_database(source: Path, destination: Path) -> None:
    # SQLite's backup includes committed WAL pages. Never copy a live database as a plain file.
    with (
        closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src,
        closing(sqlite3.connect(destination)) as dst,
    ):
        src.backup(dst)


class Station:
    def __init__(self, data: Path, base: str, port: int, args: list[str]):
        self.data = data.resolve()
        self.root = self.data / ".program"
        self.base = base
        self.port = port
        self.args = args

    def start(self, build: str) -> subprocess.Popen[bytes]:
        env = dict(
            os.environ, TKL_LAUNCHER="1", TRAINMEET_COMMIT=build, TKL_DATA_DIR=str(self.data)
        )
        python = [sys.executable]
        if build != self.base:
            if not program.BUILD.fullmatch(build):
                raise Failed("Programversionen går inte att läsa.")
            root = self.root / build / "package"
            env["TKL_WEB_DIR"] = str(root / "web/tkl")
            python = [str(root / "venv/bin/python"), "-I"]
        return subprocess.Popen([*python, *self.args], env=env)

    def rollback(self, state: dict[str, Any], reason: str) -> None:
        if state["state"] == "testing":
            for name in DATABASES:
                if (self.root / name).is_file():
                    copy_database(self.root / name, self.data / name)
        program.write(
            self.root,
            {
                "state": "failed",
                "message": reason,
                "base": state["base"],
                "active": state["active"],
            },
        )
        self.clear_backup()

    def clear_backup(self) -> None:
        # A safety copy may include PIN hashes and profiles. Only a pending probe needs it.
        for name in DATABASES:
            with suppress(OSError):
                (self.root / name).unlink(missing_ok=True)

    def recover(self) -> str:
        state = program.read(self.root)
        if state.get("state") in program.BUSY:
            self.rollback(state, INTERRUPTED)
        else:
            self.clear_backup()
        if state.get("base") != self.base:
            # A full installation on the computer supersedes an earlier per-station override.
            program.write(self.root, {"state": "idle", "active": self.base, "base": self.base})
            return self.base
        return str(state["active"])

    def disconnected(self) -> bool:
        with closing(
            sqlite3.connect((self.data / DATABASES[0]).as_uri() + "?mode=ro", uri=True)
        ) as db:
            return db.execute("SELECT 1 FROM connection LIMIT 1").fetchone() is None

    def apply(
        self, proc: subprocess.Popen[bytes], state: dict[str, Any], end: threading.Event
    ) -> subprocess.Popen[bytes]:
        active = state["active"]
        target = state["target"]
        try:
            if not program.BUILD.fullmatch(target) or target == active:
                raise Failed("Versionen har ändrats. Läs om uppdateringen.")
            if not self.disconnected():
                raise Failed(program.CONNECTED)
            package = self.root / target
            state = {**state, "state": "installing", "message": "Hämtar och kontrollerar paketet."}
            program.write(self.root, state)
            # Only a discarded, inactive installation of this exact build may be replaced.
            if target == self.base:
                if program.latest() != target:
                    raise Failed("Utgåvan har ändrats. Läs om uppdateringen.")
            else:
                if package.exists():
                    shutil.rmtree(package)
                package.mkdir(mode=0o700)
                download(target, package)
            if end.is_set():
                raise Failed(INTERRUPTED)
            if not self.disconnected():
                raise Failed(program.CONNECTED)
            stop(proc)
            for name in DATABASES:
                if (self.data / name).is_file():
                    copy_database(self.data / name, self.root / name)
                elif name == "fjarr.sqlite3":
                    (self.root / name).unlink(missing_ok=True)
                else:
                    raise Failed(FAILED)
            state = {**state, "state": "testing", "message": "Provar den nya versionen."}
            program.write(self.root, state)
            proc = self.start(target)
            deadline = time.monotonic() + 60
            while proc.poll() is None and not end.is_set() and time.monotonic() < deadline:
                if answers(self.port, target) and proc.poll() is None:
                    program.write(
                        self.root,
                        {
                            "base": self.base,
                            "active": target,
                            "state": "done",
                            "message": "TKL har startat med den nya versionen.",
                        },
                    )
                    self.clear_backup()
                    if active != self.base and program.BUILD.fullmatch(active):
                        with suppress(OSError):
                            shutil.rmtree(self.root / active)
                    return proc
                end.wait(0.5)
            raise Failed(FAILED)
        except (
            Failed,
            OSError,
            ValueError,
            tarfile.TarError,
            http.client.HTTPException,
            sqlite3.Error,
            subprocess.SubprocessError,
        ) as error:
            if state["state"] == "testing":
                stop(proc)
            self.rollback(state, str(error) if isinstance(error, Failed) else FAILED)
            if program.BUILD.fullmatch(target) and target not in (self.base, active):
                with suppress(OSError):
                    shutil.rmtree(self.root / target)
            return proc if proc.poll() is None or end.is_set() else self.start(active)

    def run(self, end: threading.Event) -> int:
        proc = self.start(self.recover())
        try:
            while not end.wait(1):
                if proc.poll() is not None:
                    return proc.wait()
                state = program.read(self.root)
                if state.get("state") == "requested":
                    proc = self.apply(proc, state, end)
        finally:
            stop(proc)
        return 0


def main(args: list[str]) -> int:
    import fcntl

    end = threading.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: end.set())
    base = os.environ.get("TRAINMEET_COMMIT", "")
    if not program.BUILD.fullmatch(base):
        raise SystemExit("Den installerade versionen saknar byggnummer.")
    port = int(args[args.index("--port") + 1])
    instance = Station(Path(os.environ["TKL_DATA_DIR"]), base, port, args)
    instance.root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (instance.root / "station.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Den här stationen kör redan TKL.") from None
        return instance.run(end)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
