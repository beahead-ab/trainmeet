"""The local interlockings on this Pi (STV-40, TKL54), and the remote interlocking (FR46).

``/etc/trainmeet/stationer`` names the stations. This starts one local TKL for each of them,
on its own port and in its own directory, and one screen each in the kiosk from the two HDMI
outputs. They share one LocoNet. With no LocoBuffer named, that bus is only between the
stations. A named LocoBuffer that cannot be opened stays missing: the stations still start,
and the bus is not turned into the local echo. A missing file or an empty list starts
nothing, and the screens stay as they are. A file that does not validate starts nothing
either.

``/etc/trainmeet/fjarr`` names the remote area. Without that file, or with an empty area, the
remote interlocking stays off and nothing here changes. When it is on it is one more TKL, on
its own port and in its own directory, with its own kiosk window when the screens are on. It
joins the same LocoNet as the stations when at least one station runs, and it is pointed at
the Hub on this Pi.
"""

from __future__ import annotations

import os
import shlex
import signal
import subprocess
import sys
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from pydantic import ValidationError

from contracts.pi_remote import BAD_FILE as REMOTE_BAD
from contracts.pi_remote import FILE as REMOTE_FILE
from contracts.pi_remote import PiRemote
from contracts.pi_remote import load as read_remote
from contracts.pi_stations import FILE, LoconetSharing, PiStations
from tkl.loconet.share import SHARE_PORT, ShareServer, open_device
from tkl.loconet.transports import Transport, TransportError

PORT_BASE = 8090
"""The first station. The next ones follow, up to the file's own limit of 64."""
REMOTE_PORT = 8190
"""The remote interlocking. Fixed, so a new station never moves it."""
LOCAL_HUB = "http://127.0.0.1"
"""The Hub on this Pi. The remote interlocking uses it, as the stations do."""
REMOTE_DIR = ".fjarr"
"""One directory for the remote interlocking. Not a station id: an id cannot start with a dot."""
OUTPUTS = 2
DATA_ROOT = Path("/var/lib/trainmeet/tkl")
WEB_DIR = "/opt/trainmeet/current/web/tkl"
BIND = "0.0.0.0"
SCREENS_HOME = "var/lib/trainmeet-skarm"
BAD_FILE = "Filen med stationer går inte att läsa. Inget ställverk startas."
BAD_ID = (
    "Stationens id får bara vara bokstäver, siffror, punkt, understreck, kolon och "
    "bindestreck, och måste börja med en bokstav eller siffra."
)


class StationsRefused(Exception):
    """The file is there and it is not a choice this Pi can start."""


class RemoteRefused(Exception):
    """The remote file is there and it is not a choice this Pi can start."""


class Child(Protocol):
    """What the supervisor needs of a process. The tests give their own."""

    def poll(self) -> int | None: ...

    def wait(self, timeout: float | None = None) -> int: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...


Spawn = Callable[[list[str], Mapping[str, str]], Child]


@dataclass(frozen=True)
class Instance:
    """One local TKL: one station, one port, one directory, one kiosk window."""

    station_id: str
    index: int
    port: int
    data_dir: Path
    output: int
    url: str


@dataclass(frozen=True)
class RemoteInstance:
    """The remote interlocking: one area, one port, one directory, one kiosk window."""

    area: str
    port: int
    data_dir: Path
    output: int
    url: str


@dataclass(frozen=True)
class Plan:
    """What to start. An empty plan starts nothing and changes no screen."""

    instances: tuple[Instance, ...]
    loconet: LoconetSharing
    share: bool
    remote: RemoteInstance | None = None


@dataclass
class Held:
    args: list[str]
    env: dict[str, str]
    proc: Child


@dataclass
class Launch:
    code: int
    server: ShareServer | None
    held: list[Held]

    def close(self) -> None:
        for item in self.held:
            if item.proc.poll() is None:
                item.proc.terminate()
        for item in self.held:
            try:
                item.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                item.proc.kill()
        if self.server is not None:
            self.server.close()


def load_choice(path: Path) -> PiStations:
    """The file. Missing is an empty list. A broken file is refused, never read as empty."""
    if not path.is_file():
        return PiStations()
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as err:
        raise StationsRefused(BAD_FILE) from err
    try:
        return PiStations.model_validate_json(text)
    except ValidationError as err:
        raise StationsRefused(_swedish(err)) from err


def plan_for(choice: PiStations, *, data_root: Path, remote: PiRemote | None = None) -> Plan:
    """One instance per station, in the file's order. Two or more share the bus.

    The remote interlocking, when an area is named, joins that bus as soon as one station
    runs. With no station there is no bus to join, and the remote interlocking still starts.
    """
    instances: list[Instance] = []
    root = data_root.resolve()
    for index, station_id in enumerate(choice.stations):
        port = PORT_BASE + index
        directory = _station_dir(root, station_id)
        instances.append(
            Instance(
                station_id=station_id,
                index=index,
                port=port,
                data_dir=directory,
                output=(index % OUTPUTS) + 1,
                url=f"http://127.0.0.1:{port}/",
            )
        )
    remote_inst = _remote_instance(root, remote, len(instances))
    return Plan(
        instances=tuple(instances),
        loconet=choice.loconet,
        share=len(instances) >= 2 or (remote_inst is not None and len(instances) >= 1),
        remote=remote_inst,
    )


def instance_env(
    inst: Instance,
    *,
    share: str | None,
    status: str | None = None,
    web_dir: str,
    base: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """The child's environment. The shared bus is the same address for every station.

    ``status`` is the line that says whether the bus is local, open, missing or broken.
    The data address alone is not that line.
    """
    env = dict(base if base is not None else os.environ)
    env["TKL_DATA_DIR"] = str(inst.data_dir)
    env["TKL_MODE"] = "local"
    env["TKL_STATION"] = inst.station_id
    env["TKL_WEB_DIR"] = web_dir
    env.pop("TRAINMEET_LOCONET", None)
    if share:
        env["TKL_LOCONET_SHARE"] = share
    else:
        env.pop("TKL_LOCONET_SHARE", None)
    if status:
        env["TKL_LOCONET_STATUS"] = status
    else:
        env.pop("TKL_LOCONET_STATUS", None)
    return env


def remote_env(
    remote: RemoteInstance,
    *,
    share: str | None,
    web_dir: str,
    status: str | None = None,
    hub: str = LOCAL_HUB,
    base: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """The remote interlocking's environment: the same bus, and the Hub on this Pi."""
    env = dict(base if base is not None else os.environ)
    env["TKL_DATA_DIR"] = str(remote.data_dir)
    env["TKL_MODE"] = "local"
    env["TKL_ROLE"] = "remote"
    env["TKL_REMOTE_AREA"] = remote.area
    env["TKL_LOCAL_HUB"] = hub
    env["TKL_WEB_DIR"] = web_dir
    env.pop("TKL_STATION", None)
    env.pop("TRAINMEET_LOCONET", None)
    if share:
        env["TKL_LOCONET_SHARE"] = share
    else:
        env.pop("TKL_LOCONET_SHARE", None)
    if status:
        env["TKL_LOCONET_STATUS"] = status
    else:
        env.pop("TKL_LOCONET_STATUS", None)
    return env


def argv(inst: Instance | RemoteInstance, host: str = BIND) -> list[str]:
    return [
        sys.executable,
        *(["-m", "tkl.launcher"] if os.environ.get("TKL_PROGRAM_UPDATE") == "1" else []),
        "-m",
        "uvicorn",
        "tkl.app:from_environment",
        "--factory",
        "--host",
        host,
        "--port",
        str(inst.port),
        "--no-server-header",
    ]


def launch(
    path: Path,
    *,
    data_root: Path | None = None,
    spawn: Spawn | None = None,
    share_port: int = SHARE_PORT,
    web_dir: str | None = None,
    host: str = BIND,
    remote_path: Path | None = None,
) -> Launch:
    """Start the plan. An empty choice and a missing file return without a process.

    A broken remote file does not start the remote interlocking. The stations still start.
    """
    try:
        choice = load_choice(path)
    except StationsRefused as err:
        print(str(err), file=sys.stderr)
        return Launch(1, None, [])
    remote_file = (
        remote_path
        if remote_path is not None
        else Path(os.environ.get("TRAINMEET_FJARR", str(REMOTE_FILE)))
    )
    remote_choice = PiRemote()
    try:
        remote_choice = load_remote(remote_file)
    except RemoteRefused as err:
        print(str(err), file=sys.stderr)
    plan = plan_for(choice, data_root=data_root or _data_root(), remote=remote_choice)
    if not plan.instances and plan.remote is None:
        print("Inga stationer är valda. Ingen lokal TKL startas.")
        return Launch(0, None, [])
    server: ShareServer | None = None
    address: str | None = None
    status: str | None = None
    if plan.share:
        server, address = _bus(share_port)
        if server is None or address is None:
            return Launch(1, None, [])
        status = server.status_address
    web = web_dir or os.environ.get("TKL_WEB_DIR", "").strip() or WEB_DIR
    starter = spawn or _spawn
    held: list[Held] = []
    try:
        if not plan.instances:
            print("Inga stationer är valda. Ingen lokal TKL startas.")
        for inst in plan.instances:
            _prepare(inst.data_dir)
            args = argv(inst, host)
            env = instance_env(inst, share=address, status=status, web_dir=web)
            print(f"Startar ställverket för {inst.station_id} på port {inst.port}.", flush=True)
            held.append(Held(args, env, starter(args, env)))
        if plan.remote is not None:
            _prepare(plan.remote.data_dir)
            args = argv(plan.remote, host)
            env = remote_env(plan.remote, share=address, status=status, web_dir=web)
            print(
                f"Startar fjärrställverket för {plan.remote.area} på port {plan.remote.port}.",
                flush=True,
            )
            held.append(Held(args, env, starter(args, env)))
    except OSError as err:
        print(f"Ställverket startade inte: {err.strerror or err}.", file=sys.stderr)
        done = Launch(1, server, held)
        done.close()
        return Launch(1, None, [])
    return Launch(0, server, held)


def supervise(
    path: Path,
    *,
    data_root: Path | None = None,
    spawn: Spawn | None = None,
    stop: threading.Event | None = None,
    pause: float = 1.0,
    share_port: int = SHARE_PORT,
    remote_path: Path | None = None,
) -> int:
    """Run until the process is asked to stop, and start a station again when it exits."""
    started = launch(
        path,
        data_root=data_root,
        spawn=spawn,
        share_port=share_port,
        remote_path=remote_path,
    )
    if started.code != 0 or not started.held:
        started.close()
        return started.code
    end = stop or threading.Event()
    try:
        while not end.is_set():
            for item in started.held:
                if item.proc.poll() is not None:
                    if item.env.get("TKL_ROLE") == "remote":
                        area = item.env.get("TKL_REMOTE_AREA", "")
                        print(f"Fjärrställverket för {area} startas om.", flush=True)
                    else:
                        station = item.env.get("TKL_STATION", "")
                        print(f"Ställverket för {station} startas om.", flush=True)
                    item.proc = (spawn or _spawn)(item.args, item.env)
            end.wait(pause)
    finally:
        started.close()
    return 0


def autostart(plan: Plan) -> str:
    """The kiosk lines. A station takes its HDMI output; an output with none keeps the hub.

    The remote interlocking takes the next output after the stations. An output nobody got
    keeps the hub's screen.
    """
    lines = ["#!/bin/sh"]
    covered = {inst.output for inst in plan.instances}
    if plan.remote is not None:
        covered.add(plan.remote.output)
    for inst in plan.instances:
        lines.append(
            "/usr/local/bin/trainmeet-stallverk "
            f"{shlex.quote(inst.station_id)} {inst.port} {inst.output} {inst.index + 1} &"
        )
    if plan.remote is not None:
        lines.append(f"/usr/local/bin/trainmeet-fjarr {plan.remote.port} {plan.remote.output} &")
    for output in range(1, OUTPUTS + 1):
        if output not in covered:
            lines.append(f"/usr/local/bin/trainmeet-skarm {output} &")
    lines.append("")
    return "\n".join(lines)


def window_rules(plan: Plan, outputs: tuple[str, str]) -> str:
    """labwc places each window. The hub's two rules stay, and each station has its own."""
    names = {1: outputs[0], 2: outputs[1]}
    rules: list[str] = []
    for number, name in names.items():
        rules.append(
            f"""    <windowRule identifier="trainmeet-skarm-{number}">
      <action name="MoveToOutput" output="{name}" />
      <action name="Fullscreen" />
    </windowRule>
    <windowRule title="Pi:ns skärm {number}">
      <action name="MoveToOutput" output="{name}" />
      <action name="Fullscreen" />
    </windowRule>"""
        )
    for inst in plan.instances:
        name = names[inst.output]
        rules.append(
            f"""    <windowRule identifier="trainmeet-stallverk-s{inst.index + 1}">
      <action name="MoveToOutput" output="{name}" />
      <action name="Fullscreen" />
    </windowRule>"""
        )
    if plan.remote is not None:
        name = names[plan.remote.output]
        rules.append(
            f"""    <windowRule identifier="trainmeet-fjarr">
      <action name="MoveToOutput" output="{name}" />
      <action name="Fullscreen" />
    </windowRule>"""
        )
    body = "\n".join(rules)
    return f"""<?xml version="1.0"?>
<labwc_config>
  <windowRules>
{body}
  </windowRules>
</labwc_config>
"""


def write_layout(root: Path) -> int:
    """The kiosk files, when stations are chosen and the screens are on. Otherwise nothing.

    A missing file and an empty list leave the directory as it is. Screens that were turned
    off stay off. A broken station file writes nothing. A broken remote file writes nothing
    either. The remote interlocking alone, with the screens on, gets its window.
    """
    flag = root / "etc/trainmeet/inga-skarmar"
    path = root / "etc/trainmeet/stationer"
    try:
        choice = load_choice(path)
    except StationsRefused as err:
        print(str(err), file=sys.stderr)
        return 1
    try:
        remote_choice = load_remote(root / "etc/trainmeet/fjarr")
    except RemoteRefused as err:
        print(str(err), file=sys.stderr)
        return 1
    plan = plan_for(choice, data_root=_data_root(), remote=remote_choice)
    if (not plan.instances and plan.remote is None) or flag.is_file():
        return 0
    try:
        outputs = _outputs(root / "etc/trainmeet/skarmar")
    except StationsRefused as err:
        print(str(err), file=sys.stderr)
        return 1
    home = root / SCREENS_HOME / ".config/labwc"
    home.mkdir(parents=True, exist_ok=True)
    script = home / "autostart"
    script.write_text(autostart(plan), encoding="utf-8")
    os.chmod(script, 0o755)
    rules = home / "rc.xml"
    rules.write_text(window_rules(plan, outputs), encoding="utf-8")
    os.chmod(rules, 0o644)
    return 0


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["--check"] and len(args) == 2:
        try:
            load_choice(Path(args[1]))
        except StationsRefused as err:
            print(str(err), file=sys.stderr)
            return 1
        return 0
    if args[:1] == ["--layout"] and len(args) == 2:
        return write_layout(Path(args[1]))
    if args:
        print(
            "Användning: python -m tkl.hemma [--check FIL] [--layout ROT]",
            file=sys.stderr,
        )
        return 2
    return _run(Path(os.environ.get("TRAINMEET_STATIONER", str(FILE))))


def _run(path: Path) -> int:
    stop = threading.Event()

    def _asked(signum: int, frame: object) -> None:
        del signum, frame
        stop.set()

    signal.signal(signal.SIGTERM, _asked)
    signal.signal(signal.SIGINT, _asked)
    return supervise(path, stop=stop)


def _bus(share_port: int) -> tuple[ShareServer | None, str | None]:
    upstream: Transport | None = None
    device = os.environ.get("TRAINMEET_LOCONET", "").strip()
    fault: str | None = None
    if device:
        try:
            upstream = open_device(device)
        except TransportError as err:
            fault = str(err)
            print(fault, file=sys.stderr)
    opener = (lambda: open_device(device)) if device else None
    server = ShareServer(
        share_port,
        upstream,
        device=device or None,
        opener=opener,
        fault=fault,
    )
    try:
        address = server.start()
    except OSError as err:
        print(
            f"Det gemensamma LocoNet kunde inte öppnas: {err.strerror or err}.",
            file=sys.stderr,
        )
        server.close()
        return None, None
    if device and upstream is None:
        print(
            f"LocoBuffern på {device} saknas. Ställverken startar och ekar inte lokalt.",
            flush=True,
        )
    elif device:
        print(f"Ett gemensamt LocoNet på {device}.", flush=True)
    else:
        print("Ett gemensamt LocoNet, bara mellan ställverken.", flush=True)
    return server, address


def _spawn(args: list[str], env: Mapping[str, str]) -> Child:
    return subprocess.Popen(list(args), env=dict(env))


def _data_root() -> Path:
    raw = os.environ.get("TRAINMEET_TKL_DATA", "").strip()
    return Path(raw) if raw else DATA_ROOT


def _station_dir(root: Path, station_id: str) -> Path:
    path = (root / station_id).resolve()
    if path.parent != root:
        raise StationsRefused(BAD_ID)
    return path


def _remote_instance(root: Path, remote: PiRemote | None, stations: int) -> RemoteInstance | None:
    if remote is None or remote.area is None:
        return None
    directory = (root / REMOTE_DIR).resolve()
    if directory.parent != root:
        raise RemoteRefused(REMOTE_BAD)
    return RemoteInstance(
        area=remote.area,
        port=REMOTE_PORT,
        data_dir=directory,
        output=(stations % OUTPUTS) + 1,
        url=f"http://127.0.0.1:{REMOTE_PORT}/",
    )


def load_remote(path: Path) -> PiRemote:
    """The remote file. Missing is off. A broken file is refused, never read as off."""
    try:
        return read_remote(path)
    except ValueError as err:
        raise RemoteRefused(str(err)) from err


def _prepare(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    os.chmod(directory, 0o700)


def _outputs(path: Path) -> tuple[str, str]:
    one, two = "HDMI-A-1", "HDMI-A-2"
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.startswith("UTGANG_1="):
                one = line.split("=", 1)[1].strip() or one
            elif line.startswith("UTGANG_2="):
                two = line.split("=", 1)[1].strip() or two
    for name in (one, two):
        if not _output_name(name):
            raise StationsRefused(
                "Namnet på en utgång får bara vara bokstäver, siffror och bindestreck."
            )
    return one, two


def _output_name(name: str) -> bool:
    allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-"
    return bool(name) and all(char in allowed for char in name)


def _swedish(err: ValidationError) -> str:
    for item in err.errors():
        kind = str(item.get("type", ""))
        if kind == "string_pattern_mismatch":
            return BAD_ID
        message = str(item.get("msg", ""))
        if "en gång" in message:
            return "En station får bara stå en gång."
        if kind == "too_long":
            return "Högst 64 stationer."
        loc = item.get("loc") or ()
        if "loconet" in loc:
            return "Stationerna delar ett LocoNet. Inget annat läge."
    return BAD_FILE


if __name__ == "__main__":
    sys.exit(main())
