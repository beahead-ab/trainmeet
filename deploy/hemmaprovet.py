"""Hemmaprovet (#77, H64): omstarten mitt i träffen, kontrollerad före och efter.

Före omstarten skriver `fore` ner hubbens läge i en fil. Det är träffen, versionen, ett avtryck
av körningen, trafikdagen och speldygnet, klockan, de öppna klareringarna och de godkända
klienterna. Efter omstarten väntar `efter` tills hubben svarar igen och jämför. Det ska vara samma
körning, träff, version, trafikdag och speldygn. Klockan ska stå still och klienterna ska finnas
kvar med sina driftplatser. Stod klockan still redan i `fore` ska också klockslaget och
klareringarna vara desamma. Gick den, stannar den vid Drifts senaste händelse före omstarten, och
provet visar tidsskillnaden och eventuella ändringar i klareringarna. När tiden går kan någon
ha hunnit svara eller rapportera en avgång efter `fore`.

    python3 -m deploy.hemmaprovet fore --hub http://trainmeet.local --pin <PIN>
    # Dra ur strömmen till Pi:n, vänta tio sekunder och sätt i den igen.
    python3 -m deploy.hemmaprovet efter --hub http://trainmeet.local --pin <PIN>

Det körs bara mot en hubb på träffens nät eller på den här datorn, aldrig mot molnet eller
produktionen, som belastningsprovet. Bara standardbiblioteket, så att det går på en Pi som den
är. PIN-koden och nycklarna skrivs aldrig ut, och filen har inga namn och inga nycklar.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Sequence
from hashlib import sha256
from pathlib import Path
from typing import Any

from deploy.belastning import Hub, Tally, _must, must_be_on_the_meets_network

FILE = "hemmaprov-omstart.json"
NO_RUN = "Filen saknar uppgift om körningen. Gör om provet med fore före omstarten."


def login(hub: Hub, pin: str) -> str:
    return str(_must(hub.call("POST", "/api/hub/login", {"pin": pin}), "Logga in")["session_key"])


def state(hub: Hub, admin: str) -> dict[str, Any]:
    """What must be the same after the restart: no names and no keys, only ids."""
    now = _must(hub.call("GET", "/api/drift/1/now"), "Nu")
    run = now.get("run_key") if isinstance(now, dict) else None
    if not isinstance(run, str) or not run:
        raise SystemExit("Hubben saknar uppgift om körningen. Kontrollera Hubbens version.")
    clients = _must(hub.call("GET", "/api/drift/1/clients", key=admin), "Klienterna")
    # Clients are fetched separately. Don't mix the clients of a new run into the first one.
    latest = _must(hub.call("GET", "/api/drift/1/now"), "Nu")
    if not isinstance(latest, dict) or latest.get("run_key") != run:
        raise SystemExit("Körningen byttes under kontrollen. Gör om provet med fore.")
    clock = now["clock"]
    return {
        "run_digest": sha256(run.encode()).hexdigest(),
        "meet": now["meet_id"],
        "version": now["version"],
        "traffic_day": now["traffic_day"],
        "game_day": now["game_day"],
        "clock": {"time": clock["time"], "seconds": clock["seconds"], "running": clock["running"]},
        "clearances": sorted(c["clearance_id"] for c in now["clearances"]),
        "clearance_states": {
            c["clearance_id"]: [c["status"], c["departed"]] for c in now["clearances"]
        },
        "clients": sorted(
            [c["client_id"], c["kind"], sorted(c["places"])]
            for c in clients
            if c["status"] == "approved"
        ),
    }


def wait_for(hub: Hub, seconds: float) -> float:
    """Seconds until the hub answers again, or SystemExit."""
    began = time.monotonic()
    while time.monotonic() - began < seconds:
        reply = hub.call("GET", "/healthz")
        if 300 <= reply[0] < 400:
            _must(reply, "Kontrollen av Hubben")
        if reply[0] == 200:
            return time.monotonic() - began
        time.sleep(2)
    raise SystemExit(f"Hubben svarade inte inom {seconds:.0f} sekunder.")


def _clearances(before: dict[str, Any], after: dict[str, Any]) -> tuple[bool, str]:
    """A waiting request, a clear signal and a departure share the same id."""
    old, new = set(before["clearances"]), set(after["clearances"])
    states = "clearance_states" in before and "clearance_states" in after
    changed = 0
    if states:
        changed = sum(
            before["clearance_states"][key] != after["clearance_states"][key] for key in old & new
        )
    if old != new or changed:
        return False, (
            f"Antal öppna klareringar före {len(old)} och efter {len(new)}. "
            f"{len(old - new)} saknas, {len(new - old)} har tillkommit"
            + (f" och {changed} har ändrat läge." if states else ".")
        )
    if not states and old:
        return True, "Samma öppna klareringar. Den äldre provfilen innehåller bara id."
    if not old:
        return True, "Inga öppna klareringar före eller efter omstarten."
    return True, f"Alla öppna klareringar finns kvar ({len(old)}). Samma svar och avgångsläge."


def _difference(before: int, after: int) -> str:
    if before == after:
        return "samma modellsekund"
    seconds = abs(after - before)
    if seconds < 60:
        amount = "1 modellsekund" if seconds == 1 else f"{seconds} modellsekunder"
    else:
        minutes, rest = divmod(seconds, 60)
        amount = f"{minutes} min {rest:02d} s i modelltid"
    return amount + (" tidigare" if after < before else " senare")


def compare(before: dict[str, Any], after: dict[str, Any]) -> list[tuple[bool, str]]:
    """Compare the same run, clients and traffic without printing personal details."""
    if not before.get("run_digest"):
        return [(False, NO_RUN)]
    same_run = before["run_digest"] == after.get("run_digest")
    checks = [
        (
            same_run,
            "Samma körning som före omstarten."
            if same_run
            else "Hubben visar en annan körning än före omstarten.",
        ),
        (
            (before["meet"], before["version"]) == (after["meet"], after["version"]),
            f"Samma träff och version ({after['meet']}, version {after['version']}).",
        ),
        (
            (before["traffic_day"], before["game_day"])
            == (after["traffic_day"], after["game_day"]),
            f"Samma trafikdag och speldygn ({after['traffic_day']}, dygn {after['game_day']}).",
        ),
        (
            not after["clock"]["running"],
            f"Klockan går på {after['clock']['time']} men ska stå still efter omstarten."
            if after["clock"]["running"]
            else f"Klockan står still på {after['clock']['time']} tills någon startar den.",
        ),
    ]
    clients = {tuple(map(str, c[:2])) for c in after["clients"]}
    lost = [c for c in before["clients"] if (str(c[0]), str(c[1])) not in clients]
    moved = [c for c in before["clients"] if c not in after["clients"] and c not in lost]
    checks.append(
        (
            not lost and not moved,
            f"Alla {len(before['clients'])} godkända klienter finns kvar med sina driftplatser."
            if not lost and not moved
            else f"{len(lost)} godkända klienter saknas och {len(moved)} har bytt driftplats.",
        )
    )
    if not before["clock"]["running"]:
        same_time = after["clock"]["seconds"] == before["clock"]["seconds"]
        checks.append(
            (
                same_time,
                f"Samma klockslag som före omstarten ({before['clock']['time']})."
                if same_time
                else "Klockan visar "
                + _difference(before["clock"]["seconds"], after["clock"]["seconds"])
                + ".",
            )
        )
        if same_run:
            checks.append(_clearances(before, after))
    return checks


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Hemmaprovets omstart, före och efter (#77).")
    parser.add_argument("steg", choices=["fore", "efter"], help="Före eller efter omstarten.")
    parser.add_argument("--hub", default="http://trainmeet.local")
    parser.add_argument("--pin", required=True, help="Hubbens PIN-kod. Skrivs aldrig ut.")
    parser.add_argument("--fil", default=FILE, help="Filen med läget före omstarten.")
    parser.add_argument(
        "--vanta", type=float, default=300.0, help="Sekunder att vänta på hubben efter omstarten."
    )
    args = parser.parse_args(argv)
    must_be_on_the_meets_network(args.hub, "Hemmaprovet")
    hub = Hub(args.hub, Tally())
    saved = Path(args.fil)
    if args.steg == "fore":
        before = state(hub, login(hub, args.pin))
        saved.write_text(json.dumps(before, indent=2) + "\n", encoding="utf-8")
        clock = before["clock"]
        print(
            f"Läget före omstarten: {before['meet']} version {before['version']}, klockan "
            f"{clock['time']} {'går' if clock['running'] else 'står still'}, "
            f"{len(before['clearances'])} öppna klareringar och {len(before['clients'])} "
            f"godkända klienter. Sparat i {saved}."
        )
        print("Dra nu ur strömmen till Pi:n, vänta tio sekunder och sätt i den igen.")
        return 0
    if not saved.exists():
        raise SystemExit(f"Hittar inte {saved}. Kör fore före omstarten.")
    before = json.loads(saved.read_text(encoding="utf-8"))
    if not before.get("run_digest"):
        raise SystemExit(NO_RUN)
    print("Väntar på hubben …", flush=True)
    print(f"Hubben svarar igen efter {wait_for(hub, args.vanta):.0f} sekunder.")
    after = state(hub, login(hub, args.pin))
    checks = compare(before, after)
    for ok, line in checks:
        print(("✓ " if ok else "✗ ") + line)
    if before["run_digest"] == after["run_digest"] and before["clock"]["running"]:
        if not after["clock"]["running"]:
            gap = _difference(before["clock"]["seconds"], after["clock"]["seconds"])
            print(
                f"Klockan gick före omstarten ({before['clock']['time']}) och stannade på "
                f"{after['clock']['time']}, {gap}. "
                "Den stannar vid Drifts senaste händelse före omstarten."
            )
        unchanged, line = _clearances(before, after)
        print(line)
        if not unchanged:
            print(
                "Kontrollera ändringarna i Logg. När klockan gick kan något ha hänt "
                "mellan avläsningen och avbrottet."
            )
    if all(ok for ok, _ in checks):
        print("Träffen står kvar efter omstarten.")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
