"""Belastningsprovet (DRIFT-20, steg 5): many boxes and station clients against one hub at
once, as at a big meet, and how fast Drift answers them.

    uv run python -m deploy.belastning --hub http://localhost:8080 --pin 123456 --start

Hemmaprovet (#77, SYNK-29, H36): 30 stationer, 40 boxar och 100 telefoner mot Pi:n i en timme,
med ett läge var femte minut, från en dator på träffens nät:

    uv run python -m deploy.belastning --hub http://trainmeet.local --pin 123456 \
        --clients 30 --boxes 40 --assign-boxes --phones 100 \
        --seconds 3600 --report-every 300 --strict

With --start it starts the hub's meet with Provbanan first. Never run it against a meet that is
on: the clients it makes are approved under Klienter like real ones. It runs only against a hub
on the meet's network or on this computer (an address ending in .local, localhost or a private
IP address), never against the cloud or production (#77). Each station client
fetches its snapshot every other second and looks up a train now and then; each box fetches
its frame every second. By default boxes wait for assignment. With --assign-boxes each
one works at a place in the test meet. With --import FILE --meet MEET the file is imported
into the meet repeatedly to see that an import never holds Drift up (DRIFT-20). At the
end: the answers per kind, the median, p95, p99 and the slowest, and the errors.

A phone (the TMBox app) fetches its place's snapshot every fifth second, as the app does
between the hub's hints. Only the standard library, so that it runs on a Pi as it is. No key is
ever written out.
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import random
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from http.client import HTTPMessage
from threading import Event, Lock, Thread, current_thread
from typing import IO, Any
from urllib.parse import quote, urlsplit

NOT_HERE = (
    "{what} körs bara mot en hubb på träffens nät eller på den här datorn, aldrig mot molnet "
    "eller produktionen. Kontrollera {host}. Ange den direkta adressen med http eller https "
    "utan inloggningsuppgifter, frågetecken eller sidankare. Använd till exempel "
    "http://trainmeet.local, localhost eller en privat IP-adress."
)


def on_the_meets_network(address: str) -> bool:
    """A hub on the meet's network or on this computer: an address ending in .local (the Pi is
    trainmeet.local), localhost, or a private, loopback or link-local IP address. The cloud and
    production have none of these (#77: no load against production)."""
    try:
        parts = urlsplit(address)
        if (
            any(c.isspace() or c in "?#" for c in address)
            or parts.scheme not in ("http", "https")
            or parts.username is not None
            or parts.port == 0
            or parts.netloc.endswith(":")
        ):
            return False
        host = (parts.hostname or "").lower().removesuffix(".")
    except ValueError:
        return False
    if host == "localhost" or (host.endswith(".local") and all(host.split("."))):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local


def must_be_on_the_meets_network(address: str, what: str) -> None:
    if not on_the_meets_network(address):
        try:
            parts = urlsplit(address)
            host = parts.hostname if parts.username is None else None
        except ValueError:
            host = None
        raise SystemExit(NOT_HERE.format(what=what, host=host or "den angivna adressen"))


@dataclass
class Tally:
    seconds: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    errors: Counter[str] = field(default_factory=Counter)
    expected: dict[str, int] = field(default_factory=dict)
    by_client: dict[str, dict[Thread, list[float]]] = field(
        default_factory=lambda: defaultdict(dict)
    )
    lock: Lock = field(default_factory=Lock)

    def took(self, kind: str, spent: float, status: int, *, valid: bool = True) -> None:
        with self.lock:
            if not 200 <= status < 300:
                self.errors[f"{kind} {status}"] += 1
            elif not valid:
                self.errors[f"{kind} ogiltigt svar"] += 1
            else:
                self.seconds[kind].append(spent)
                # One worker per simulated client. Never retain keys in the report.
                if kind in self.expected or kind == "kommando":
                    self.by_client[kind].setdefault(current_thread(), []).append(spent)

    def missing(self) -> list[str]:
        missing = []
        for kind, count in self.expected.items():
            answered = len(self.by_client.get(kind, {}))
            if answered < count:
                missing.append(f"{kind} ({answered} av {count})")
        return missing


def _valid_reply(kind: str, path: str, sent: Any, answer: Any) -> bool:
    """Check the replies we time without requiring the app's dependencies on the Pi."""
    if not isinstance(answer, dict):
        return False
    if kind == "boxens bild":
        rows, cols, lines = answer.get("rows"), answer.get("cols"), answer.get("lines")
        return (
            rows in (2, 4)
            and cols in (16, 20)
            and isinstance(lines, list)
            and len(lines) == rows
            and all(isinstance(line, str) and len(line) == cols for line in lines)
        )
    if kind == "kommando":
        # Looking up an unknown train can legitimately be rejected.
        if not isinstance(sent, dict) or answer.get("message_id") != sent.get("message_id"):
            return False
        if answer.get("status") not in ("accepted", "duplicate", "rejected"):
            return False
        expected = sent.get("place")
        answer = answer.get("snapshot")
        if not isinstance(answer, dict):
            return False
    else:
        expected = path.rsplit("/", 1)[-1]
    place, context, clock = answer.get("place"), answer.get("context"), answer.get("clock")
    return (
        isinstance(place, dict)
        and isinstance(expected, str)
        and place.get("place") == expected
        and isinstance(context, dict)
        and {"meet_id", "version", "game_day", "epoch"} <= context.keys()
        and isinstance(clock, dict)
        and isinstance(clock.get("running"), bool)
        and isinstance(answer.get("calls"), list)
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Only the original address was checked. Never send a test to a redirect target."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: HTTPMessage,
        newurl: str,
    ) -> None:
        return None


class Hub:
    def __init__(self, base: str, tally: Tally) -> None:
        self.base = base.rstrip("/")
        self.tally = tally
        self.opener = urllib.request.build_opener(_NoRedirect)

    def call(
        self,
        method: str,
        path: str,
        body: Any = None,
        key: str | None = None,
        kind: str | None = None,
        raw: bytes | None = None,
    ) -> tuple[int, Any]:
        headers = {
            "Content-Type": "application/json" if raw is None else "application/octet-stream"
        }
        if key:
            headers["Authorization"] = f"Bearer {key}"
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        request = urllib.request.Request(
            self.base + path, data=data, headers=headers, method=method
        )
        began = time.monotonic()
        try:
            with self.opener.open(request, timeout=30) as response:
                status, answer = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, answer = error.code, error.read()
        except (urllib.error.URLError, TimeoutError, OSError):
            status, answer = 599, b""
        spent = time.monotonic() - began
        try:
            reply = json.loads(answer) if answer else None
        except ValueError:
            reply = None
        if kind is not None:
            valid = kind == "import" or _valid_reply(kind, path, body, reply)
            self.tally.took(kind, spent, status, valid=valid)
            if not valid:
                return status, None
        return status, reply


def _must(answer: tuple[int, Any], what: str) -> Any:
    status, body = answer
    if 300 <= status < 400:
        raise SystemExit(
            f"{what} stoppades vid en omdirigering ({status}). Ange den lokala Hubbens egen adress."
        )
    if not 200 <= status < 300:
        detail = body.get("detail") if isinstance(body, dict) else None
        raise SystemExit(f"{what} gick inte ({status}): {detail or 'inget svar'}")
    return body


@dataclass
class Client:
    client_id: str
    place: str
    key: str


def station_clients(
    hub: Hub,
    admin: str,
    code: str,
    places: list[str],
    count: int,
    kind: str = "tkl",
    name: str = "Belastning",
) -> list[Client]:
    made = []
    for n in range(count):
        place = places[n % len(places)]
        request = {
            "kind": kind,
            "name": f"{name} {n + 1}",
            "software": "belastning 1",
            "wants": [place],
            "code": code,
        }
        client_id = _must(hub.call("POST", "/api/station/1/connect", request), "Ansluta")[
            "client_id"
        ]
        approval = {"client_id": client_id, "places": [place]}
        _must(hub.call("POST", "/api/drift/1/clients/approve", approval, admin), "Godkänna")
        key = _must(hub.call("GET", f"/api/station/1/connect/{client_id}"), "Nyckeln")["key"]
        made.append(Client(client_id, place, key))
    return made


def box_keys(hub: Hub, admin: str, code: str, count: int, places: list[str] | None) -> list[str]:
    """Wait for assignment (None), or work at each of the given places in turn."""
    keys = []
    for n in range(count):
        box = _must(
            hub.call("POST", "/api/terminal/session", {"name": f"Box {n + 1}", "code": code}),
            "En box",
        )
        if places is not None:
            assignment = {"client_id": box["client_id"], "places": [places[n % len(places)]]}
            _must(hub.call("POST", "/api/drift/1/clients/assign", assignment, admin), "Tilldela")
        keys.append(box["session_key"])
    return keys


def run_client(
    hub: Hub,
    client: Client,
    stop: Event,
    every: float = 2.0,
    kind: str = "ögonblicksbild",
    lookups: bool = True,
) -> None:
    round_ = 0
    stop.wait(random.uniform(0, every))
    while not stop.is_set():
        status, snapshot = hub.call(
            "GET", f"/api/station/1/places/{client.place}", key=client.key, kind=kind
        )
        round_ += 1
        if lookups and status == 200 and snapshot is not None and round_ % 5 == 0:
            command = {
                "message_id": f"belastning-{client.client_id}-{round_}",
                "client_id": client.client_id,
                "place": client.place,
                "context": snapshot["context"],
                "action": "train.lookup",
                "payload": {"train_number": str(random.randint(1, 300))},
            }
            hub.call("POST", "/api/station/1/commands", command, client.key, kind="kommando")
        stop.wait(every)


def run_box(hub: Hub, key: str, stop: Event) -> None:
    stop.wait(random.uniform(0, 1))
    while not stop.is_set():
        hub.call("GET", "/api/terminal/frame", key=key, kind="boxens bild")
        stop.wait(1.0)


def run_import(hub: Hub, admin: str, meet: str, data: bytes, name: str, stop: Event) -> None:
    """The file over and over, each time a little different at the end, so that the hub reads
    it anew: the worst case, an import that never stops."""
    path = f"/api/planering/1/meets/{quote(meet, safe='')}/sources?name={quote(name)}"
    round_ = 0
    while not stop.is_set():
        round_ += 1
        hub.call("POST", path, key=admin, kind="import", raw=data + f"\n%{round_}\n".encode())
        stop.wait(0.5)


def run_reports(tally: Tally, began: float, every: float, stop: Event) -> None:
    """Ett läge under provet, så att en timmes prov går att följa medan det pågår."""
    while not stop.wait(every):
        with tally.lock:
            seen = Tally(
                seconds=defaultdict(list, {k: list(v) for k, v in tally.seconds.items()}),
                errors=Counter(tally.errors),
                expected=tally.expected,
                by_client={
                    k: {t: list(times) for t, times in group.items()}
                    for k, group in tally.by_client.items()
                },
            )
        print(report(seen, time.monotonic() - began), flush=True)
        print(flush=True)


def percentile(ordered: list[float], percent: int) -> float:
    """The first sample at or above the requested rank in a sorted, nonempty list."""
    return ordered[(percent * len(ordered) - 1) // 100]


def report(tally: Tally, seconds: float) -> str:
    lines = [f"Belastningsprovet, {seconds:.0f} sekunder", ""]
    slow = []
    lines.append(f"{'Anrop':<16}{'antal':>8}{'median':>10}{'p95':>10}{'p99':>10}{'längst':>10}")
    for kind, spent in sorted(tally.seconds.items()):
        ordered = sorted(spent)

        median, p95, p99 = (percentile(ordered, p) * 1000 for p in (50, 95, 99))
        if kind != "import" and p99 > 1000:
            slow.append(kind)
        lines.append(
            f"{kind:<16}{len(ordered):>8}{median:>8.0f}ms{p95:>8.0f}ms"
            f"{p99:>8.0f}ms{ordered[-1] * 1000:>8.0f}ms"
        )
    lines.append("")
    delayed = False
    if tally.by_client:
        lines.append("Per klient som fått svar")
        for kind, clients in sorted(tally.by_client.items()):
            counts = [len(times) for times in clients.values()]
            times99 = [percentile(sorted(times), 99) for times in clients.values()]
            late = sum(t > 1 for t in times99)
            delayed |= late > 0
            worst = max(times99) * 1000
            shown = ">1000" if worst > 1000 and round(worst) == 1000 else f"{worst:.0f}"
            how_many = "1 klient" if len(clients) == 1 else f"{len(clients)} klienter"
            low, high = min(counts), max(counts)
            span = str(low) if low == high else f"{low}–{high}"
            lines.append(
                f"{kind} ({how_many}) · {span} svar · högsta p99 {shown} ms"
                f" · {late} av {len(clients)} över en sekund"
            )
        lines.append("")
    if tally.errors:
        lines.append("Fel: " + ", ".join(f"{k} × {n}" for k, n in sorted(tally.errors.items())))
    if slow:
        lines.append("Över en sekund vid p99: " + ", ".join(slow) + ".")
    if missing := tally.missing():
        lines.append("Saknar svar för " + ", ".join(missing) + ".")
    elif not tally.errors and not slow:
        answered = any(values for kind, values in tally.seconds.items() if kind != "import")
        if answered and tally.expected:
            lines.append(f"Alla {sum(tally.expected.values())} klienter har fått svar.")
        if delayed:
            lines.append("Grupperna klarar tidsgränsen. Se väntetiden för enskilda klienter.")
        else:
            lines.append("Inga fel." if answered else "Inga svar från Drift.")
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Belastningsprovet mot en hubb (DRIFT-20).")
    parser.add_argument("--hub", default="http://localhost:8080")
    parser.add_argument("--pin", required=True, help="Hubbens PIN-kod. Skrivs aldrig ut.")
    parser.add_argument("--start", action="store_true", help="Starta träffen med Provbanan.")
    parser.add_argument("--boxes", type=int, default=40)
    parser.add_argument(
        "--assign-boxes", action="store_true", help="Tilldela boxarna platser före provet."
    )
    parser.add_argument("--clients", type=int, default=30)
    parser.add_argument("--phones", type=int, default=0, help="Telefoner med TMBox-appen.")
    parser.add_argument("--seconds", type=float, default=60.0)
    parser.add_argument(
        "--report-every", type=float, default=0.0, help="Ett läge med så många sekunders mellanrum."
    )
    parser.add_argument("--import", dest="imported", help="En fil att importera under tiden.")
    parser.add_argument("--meet", help="Träffen i Planering som filen importeras till.")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Kräv ett giltigt svar per klient, inga fel från Drift och p99 högst en sekund.",
    )
    args = parser.parse_args(argv)
    must_be_on_the_meets_network(args.hub, "Belastningsprovet")
    tally = Tally(
        expected={
            "ögonblicksbild": args.clients,
            "telefonens bild": args.phones,
            "boxens bild": args.boxes,
        }
    )
    hub = Hub(args.hub, tally)
    admin = _must(hub.call("POST", "/api/hub/login", {"pin": args.pin}), "Logga in")["session_key"]
    if args.start:
        seen = hub.call("GET", "/api/drift/1/now")
        expected = None if seen[0] == 404 else _must(seen, "Läs körningen")["run_key"]
        choice = {"version": 1, "expected_run": expected}
        _must(hub.call("POST", "/api/drift/1/start", choice, admin), "Starta träffen")
    code = _must(hub.call("GET", "/api/drift/1/connect", key=admin), "Koden")["code"]
    package = _must(hub.call("GET", "/api/drift/1/package"), "Träffpaketet")
    places = [p["id"] for p in package["places"] if p["kind"] != "halt"]
    if not places and (args.clients or args.phones or (args.assign_boxes and args.boxes)):
        parser.error("Det finns ingen plats att tilldela i träffpaketet.")
    clients = station_clients(hub, admin, code, places, args.clients)
    phones = station_clients(hub, admin, code, places, args.phones, "tmbox_app", "Telefon")
    boxes = box_keys(hub, admin, code, args.boxes, places if args.assign_boxes else None)
    mode = "tilldelade" if args.assign_boxes else "väntande"
    print(
        f"{len(clients)} stationsklienter, {len(boxes)} {mode} boxar och {len(phones)} telefoner "
        f"mot {hub.base}.",
        flush=True,
    )
    stop = Event()
    threads = [Thread(target=run_client, args=(hub, c, stop), daemon=True) for c in clients]
    threads += [
        Thread(target=run_client, args=(hub, p, stop, 5.0, "telefonens bild", False), daemon=True)
        for p in phones
    ]
    threads += [Thread(target=run_box, args=(hub, key, stop), daemon=True) for key in boxes]
    if args.imported:
        if not args.meet:
            raise SystemExit("Säg vilken träff filen importeras till, med --meet.")
        with open(args.imported, "rb") as file:
            data = file.read()
        name = args.imported.rsplit("/", 1)[-1]
        threads.append(
            Thread(target=run_import, args=(hub, admin, args.meet, data, name, stop), daemon=True)
        )
    began = time.monotonic()
    if args.report_every > 0:
        threads.append(
            Thread(target=run_reports, args=(tally, began, args.report_every, stop), daemon=True)
        )
    for thread in threads:
        thread.start()
    stop.wait(args.seconds)
    stop.set()
    for thread in threads:
        thread.join(timeout=35)
    print(report(tally, time.monotonic() - began))
    return 1 if args.strict and not acceptable(tally) else 0


def acceptable(tally: Tally) -> bool:
    """Drift answered every call, and 99 of 100 within a second. The import's own answers do
    not count: a file the meet cannot take yet is told so."""
    if tally.missing() or any(not kind.startswith("import") for kind in tally.errors):
        return False
    samples = [spent for kind, spent in tally.seconds.items() if kind != "import" and spent]
    return bool(samples) and all(percentile(sorted(spent), 99) <= 1.0 for spent in samples)


if __name__ == "__main__":
    sys.exit(main())
