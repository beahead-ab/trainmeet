"""En låtsad TMBox över MQTT, för provet utan hårdvara (#74, BOX-24).

Boxen gör det firmware 0.9.3 gör: den säger hello med en ny session, väntar på sin första bild
och skickar livstecken, och visar raderna den får. CI kör den mot Pi-paketet med en riktig
Mosquitto; hemma går den att köra mot Pi:n bredvid de riktiga boxarna:

    python deploy/tmbox_prov.py --host trainmeet.local --box prov-1

Med --strict krävs en läsbar bild inom tio sekunder och ett svar på ett livstecken.
Välj --display 20x4 för att prova den större skärmen.
"""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import threading
import time
from typing import Any

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

PREFIX = "tmbox/terminal/device/"


def _bounded(value: object, high: int) -> bool:
    return type(value) is int and 0 <= value <= high


def check_lcd(view: dict[str, Any], rows: int, cols: int) -> None:
    lcd = view.get("lcd")
    if not isinstance(lcd, dict):
        raise ValueError("Bildens tecken saknas.")
    cells = lcd.get("cells")
    if not isinstance(cells, list) or len(cells) != rows:
        raise ValueError("Fel antal teckenrader.")
    for row in cells:
        if not isinstance(row, list) or len(row) != cols or not all(_bounded(c, 126) for c in row):
            raise ValueError("Ogiltig teckenrad.")
    glyphs = lcd.get("glyphs", [])
    if not isinstance(glyphs, list) or len(glyphs) > 8:
        raise ValueError("Ogiltigt antal specialtecken.")
    for glyph in glyphs:
        if not isinstance(glyph, dict) or not _bounded(glyph.get("slot"), 7):
            raise ValueError("Ogiltig plats för specialtecken.")
        bits = glyph.get("rows")
        if not isinstance(bits, list) or len(bits) != 8 or not all(_bounded(c, 31) for c in bits):
            raise ValueError("Ogiltigt specialtecken.")


def check_picture(frame: object, rows: int, cols: int) -> None:
    """Prova rådata som ServerTerminal::validate i firmware 0.9.3.
    En modell med standardvärden skulle kunna dölja precis det fel vi letar efter.
    """
    if not isinstance(frame, dict) or frame.get("profile") != "server-16x2":
        raise ValueError("Boxen kräver profilen server-16x2.")
    if any(
        type(frame.get(k)) is not int or frame[k] != v for k, v in (("rows", rows), ("cols", cols))
    ):
        raise ValueError(f"Boxen fick inte den valda storleken {cols}×{rows}.")
    lines = frame.get("lines")
    if (
        not isinstance(lines, list)
        or len(lines) != rows
        or not all(isinstance(line, str) and len(line) == cols for line in lines)
    ):
        raise ValueError("Textraderna stämmer inte med skärmens mått.")
    check_lcd(frame, rows, cols)
    entry = frame.get("entry")
    if frame.get("waiting") is True:
        if entry is not None or frame.get("keys"):
            raise ValueError("En väntande box ska sakna inmatning och knappar.")
        return
    if not isinstance(entry, dict) or any(
        type(entry.get(k)) is not int or entry[k] != v
        for k, v in (("row", 0), ("column", 5), ("max_length", 5))
    ):
        raise ValueError("Boxen kan inte visa inmatningen av tågnummer.")
    check_lcd(entry, rows, cols)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=1883)
    parser.add_argument("--box", default="prov-1", help="boxens id, 3–64 tecken")
    parser.add_argument("--seconds", type=float, default=10.0, help="hur länge boxen är med")
    parser.add_argument("--strict", action="store_true", help="kräv läsbar bild och livstecken")
    parser.add_argument("--display", choices=("16x2", "20x4"), default="16x2")
    args = parser.parse_args(argv)

    boot = secrets.token_hex(4)
    rows, cols = (4, 20) if args.display == "20x4" else (2, 16)
    frames = 0
    nonce = ""
    invalid = threading.Event()
    alive = threading.Event()
    first = threading.Event()

    def message(_client: Any, _data: Any, msg: mqtt.MQTTMessage) -> None:
        nonlocal frames
        if msg.retain:
            return
        try:
            body = json.loads(msg.payload)
        except (ValueError, RecursionError):
            return
        if not isinstance(body, dict) or body.get("boot") != boot:
            return
        if msg.topic.endswith("/alive") and nonce and body.get("nonce") == nonce:
            alive.set()
        elif msg.topic.endswith("/frame"):
            frame = body.get("frame")
            if args.strict:
                try:
                    if len(msg.payload) > 8192:
                        raise ValueError("Meddelandet överstiger boxens gräns på 8 192 byte.")
                    check_picture(frame, rows, cols)
                except ValueError as error:
                    print(str(error), file=sys.stderr, flush=True)
                    invalid.set()
                    first.set()
                    return
            if not isinstance(frame, dict) or not isinstance(frame.get("lines"), list):
                return
            frames += 1
            first.set()
            print("\n".join(str(line) for line in frame["lines"]), flush=True)
            print("-" * cols, flush=True)

    box = mqtt.Client(
        callback_api_version=CallbackAPIVersion.VERSION2,
        client_id=args.box,
        protocol=mqtt.MQTTv311,
        clean_session=True,
    )
    box.on_message = message
    box.connect(args.host, args.port, keepalive=10)
    box.loop_start()
    for leaf in ("alive", "frame", "ack"):
        box.subscribe(PREFIX + args.box + "/" + leaf, qos=1)
    time.sleep(0.3)
    hello = {
        "device_code": args.box,
        "model": "Låtsad TMBox",
        "firmware_version": "prov",
        "hardware_version": "server-16x2",
        "display": {"rows": rows, "cols": cols},
        "boot": boot,
    }
    box.publish(PREFIX + args.box + "/hello", json.dumps(hello), qos=1)
    got_frame = first.wait(10)
    deadline = time.monotonic() + args.seconds
    n = 0
    while not invalid.is_set() and time.monotonic() < deadline:
        n += 1
        nonce = f"{boot}-p{n}"
        presence = {"nonce": nonce, "boot": boot}
        box.publish(PREFIX + args.box + "/presence", json.dumps(presence), qos=1)
        invalid.wait(min(5.0, max(0.0, deadline - time.monotonic())))
    box.disconnect()
    box.loop_stop()
    if invalid.is_set():
        return 1
    if args.strict and not (got_frame and alive.is_set()):
        print("Ingen bild eller inget livstecken från hubben.", file=sys.stderr)
        return 1
    unit = "bild" if frames == 1 else "bilder"
    print(f"{frames} {unit}, livstecken: {'ja' if alive.is_set() else 'nej'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
