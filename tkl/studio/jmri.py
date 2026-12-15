"""A Layout Editor panel as a proposal in Rita (TKL41, STUDIO-15).

The connections in the drawing, not screen proximity, determine topology.
A turnout contributes its own legs. A mast on one leg faces the approaching
segment. Only the standard interlocking derives routes, never JMRI logic.
"""

from __future__ import annotations

import hashlib
import math
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from xml.etree.ElementTree import Element

from pydantic import ValidationError

from contracts.station_model import (
    Lever,
    LineExit,
    Node,
    NodeType,
    Origin,
    Point,
    Position,
    Signal,
    SignalType,
    SlipPart,
    Source,
    StationModel,
    StationTrack,
    Switch,
    SwitchControl,
    SwitchPath,
    SwitchType,
    TrackPiece,
)
from contracts.tkl import TklDrawing, TklJmri, TklJmriPanel
from tkl.standard import LayoutError
from tkl.studio import jmri_file, rita
from tkl.studio.jmri_file import Unreadable

TYPES = {"RH_TURNOUT": "höger", "LH_TURNOUT": "vänster", "WYE_TURNOUT": "Y"}
MASTS = {
    "hsi": SignalType.HSI,
    "hdvsi": SignalType.HDVSI,
    "dvsi": SignalType.DVSI,
    "fsi": SignalType.FSI,
    "ssi": SignalType.STOP_LAMP,
}


def _origin(ref: str) -> Origin:
    return Origin(source=Source.JMRI, ref=ref, note=rita.READ)


def _ident(item: Element) -> str:
    value = item.get("ident", "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", value):
        raise Unreadable("Ett spårobjekt saknar ett läsbart id.")
    return value


def _index(items: Iterable[Element]) -> dict[str, Element]:
    result: dict[str, Element] = {}
    for item in items:
        key = _ident(item)
        if key in result:
            raise Unreadable(f"Två spårobjekt har samma id, {key}.")
        result[key] = item
    return result


def _xy(item: Element, suffix: str = "") -> Point:
    try:
        x = float(item.get("x" + suffix, ""))
        y = float(item.get("y" + suffix, ""))
        if max(abs(x), abs(y)) <= 1_000_000 and math.isfinite(x) and math.isfinite(y):
            return x, y
    except ValueError:
        pass
    raise Unreadable(f"Kan inte läsa läget för {_ident(item)}.")


def _number(value: str, names: dict[str, str]) -> str:
    key = value.strip()
    name = names.get(key, key)
    if not name or name in names:
        raise Unreadable("Ange ett eget namn på växeln i JMRI innan du läser panelen.")
    return re.sub(r"^V[xX]\s*(?=\d)", "", name)


def _track(block: str) -> str | None:
    """Only explicit track labels or a Swedish station block like SIIIa.
    Entries like S22a may instead belong to a switch."""
    match = re.fullmatch(r"S([IVX]+[a-z]?)", block) or re.fullmatch(
        r"(?:Spår|Track)\s+([a-z0-9][a-z0-9._:-]{0,79})", block, re.I
    )
    return match[1] if match else None


def _switch(item: Element, legs: dict[str, str], aliases: dict[str, str]) -> Switch:
    key = _ident(item)
    kind = item.get("type", "")
    if item.tag == "layoutturnout" and kind in TYPES:
        sense = item.get("continuing", "2")
        if sense not in ("2", "4") or set(legs) != set("abc"):
            raise Unreadable(f"Kontrollera lägen och de tre benen vid växel {key}.")
        return Switch(
            number=_number(item.get("turnoutname") or key, aliases),
            node=key,
            type=SwitchType.Y if TYPES[kind] == "Y" else SwitchType.ORDINARY,
            trunk=legs["a"],
            straight=legs["b" if sense == "2" else "c"],
            diverging=legs["c" if sense == "2" else "b"],
            design=TYPES[kind],
            origin=_origin(key),
        )
    if item.tag == "levelxing" and set(legs) == set("abcd"):
        return Switch(
            number=key,
            node=key,
            type=SwitchType.CROSSING,
            origin=_origin(key),
            paths=[SwitchPath(between=(legs[a], legs[b])) for a, b in ("ac", "bd")],
        )
    if item.tag != "layoutSlip" or set(legs) != set("abcd"):
        raise Unreadable(f"Växeltypen eller anslutningarna vid {key} stöds inte.")
    kind = item.get("slipType", "")
    if kind not in ("DOUBLE_SLIP", "SINGLE_SLIP"):
        raise Unreadable(f"Kontrollera typen av korsningsväxel vid {key}.")
    names = {
        field: _number(item.findtext(field, ""), aliases)
        for field in ("turnout", "turnoutB")
        if item.findtext(field)
    }
    paths: list[SwitchPath] = []
    positions = {"2": Position.PLUS, "4": Position.MINUS}
    for path in item.findall("states/*"):
        pair = path.tag.lower().split("-")
        states = {
            name: positions[state]
            for field, name in names.items()
            if (state := path.findtext(field, "").strip()) in positions
        }
        if len(states) != len(names) or not states:
            raise Unreadable(f"Kontrollera lägena i korsningsväxeln {key}.")
        paths.append(SwitchPath(between=(legs[pair[0]], legs[pair[1]]), positions=states))
    pairs = {p.between for p in paths}
    if len(pairs) != (4 if kind == "DOUBLE_SLIP" else 3) or len(pairs) != len(paths):
        raise Unreadable(f"Vägarna genom korsningsväxel {key} är ofullständiga.")
    return Switch(
        number="/".join(names.values()),
        node=key,
        type=SwitchType.DOUBLE_SLIP if kind == "DOUBLE_SLIP" else SwitchType.SINGLE_SLIP,
        parts=[SlipPart(number=name) for name in names.values()],
        paths=paths,
        origin=_origin(key),
    )


def _rail(panel: Element) -> tuple[dict[str, Element], dict[str, Element], int]:
    """Panels also contain disconnected strokes for borders and decorations.
    Keep every connected group with a railway object, including hidden track."""
    segments = _index(panel.findall("tracksegment"))
    points = _index(p for p in panel if p.tag != "tracksegment")
    if points.keys() & segments.keys():
        raise Unreadable("En punkt och en spårbit har samma id.")
    if not segments:
        raise Unreadable("Panelen saknar spårbitar.")
    by_point: dict[str, list[str]] = defaultdict(list)
    for name, e in segments.items():
        for key in ("connect1name", "connect2name"):
            where = e.get(key, "")
            if where not in points:
                raise Unreadable(f"Spårbit {name} når ett okänt eller saknat objekt.")
            by_point[where].append(name)
    todo = [
        key
        for key, pt in points.items()
        if pt.get("type") != "ANCHOR" or any(name.endswith("signalmast") for name in pt.attrib)
    ]
    if not todo:
        todo = list(by_point)
    selected: set[str] = set()
    while todo:
        name = todo.pop()
        if name in selected:
            continue
        selected.add(name)
        for seg in by_point[name]:
            edge = segments[seg]
            todo.extend([edge.attrib["connect1name"], edge.attrib["connect2name"]])
    selected_segments = {k: e for k, e in segments.items() if e.attrib["connect1name"] in selected}
    if not selected_segments or len(selected_segments) > 512 or len(selected) > 600:
        raise Unreadable("Välj en sammanhängande panel med 1–512 spårbitar.")
    return (
        {key: p for key, p in points.items() if key in selected},
        selected_segments,
        len(segments) - len(selected_segments),
    )


@dataclass
class Proposal:
    model: StationModel
    notes: list[str]
    levers: dict[str, list[str]]


def _group(switches: list[Switch], points: dict[str, Element]) -> dict[str, list[str]]:
    """Offer adjacent suffixes only when one part has its own control in
    the panel. Similar names alone do not link switches."""
    parts: dict[str, list[str]] = defaultdict(list)
    controls: set[str] = set()
    taken: set[str] = set()
    for switch in switches:
        for number in [p.number for p in switch.parts] or [switch.number]:
            if number in taken:
                raise Unreadable("Flera växeldelar har samma nummer.")
            taken.add(number)
            match = re.fullmatch(r"(\d+)[a-z]", number)
            if not match or switch.control != SwitchControl.TKL:
                continue
            parts[match[1]].append(number)
            if points[switch.node].get("disabled") != "yes":
                controls.add(number)
    return {
        key: sorted(items)
        for key, items in parts.items()
        if key not in taken
        and len(items) >= 2
        and len(controls.intersection(items)) == 1
        and sorted(items) == [key + chr(ord("a") + i) for i in range(len(items))]
    }


class _Plan:
    def __init__(self, layout: jmri_file.Layout):
        self.masts = layout.masts
        self.internal = layout.internal
        self.turnout_names = layout.turnout_names
        self.signals: list[Signal] = []
        self.notes: list[str] = []
        self.pieces: list[TrackPiece] = []
        self.tracks: dict[str, list[str]] = defaultdict(list)
        self.touch: dict[str, dict[str, Point]] = defaultdict(dict)
        self.blocks: dict[str, set[str]] = defaultdict(set)
        self.legs: dict[str, dict[str, str]] = defaultdict(dict)
        self.locations: dict[str, Point] = {}

    def signal(self, name: str, node: str, approach: str) -> None:
        # Only known catalogue symbols. Do not copy any hardware address.
        kind = self.masts.get(name, "").split("(")[0].split(":")[-1].lower()
        match = re.fullmatch(r"(hsi|hdvsi|dvsi|fsi|ssi)_([1-9])(\+dvsi)?", kind)
        if not match:
            self.notes.append(f"Okänd signaltyp vid {node}. Lägg in signalen i Rita.")
            return
        signal_type = SignalType.HDVSI if match[3] else MASTS[match[1]]
        self.signals.append(
            Signal(
                name=name,
                type=signal_type,
                lamps=int(match[2]) if signal_type == SignalType.HSI else None,
                node=node,
                approach=approach,
                origin=_origin(name),
            )
        )

    def piece(self, name: str, a: str, b: str, block: str, track: str | None = None) -> None:
        if a == b:
            raise Unreadable(f"Spårbit {name} slutar där den börjar.")
        self.pieces.append(
            TrackPiece(
                id=name,
                start=a,
                end=b,
                track=track,
                geometry=[self.locations[a], self.locations[b]],
                origin=_origin(name),
            )
        )
        self.touch[a][name] = self.locations[b]
        self.touch[b][name] = self.locations[a]
        self.blocks[a].add(block)
        self.blocks[b].add(block)
        if track:
            self.tracks[track].append(name)

    def end(self, point: Element, port: str, segment: str) -> str:
        key = _ident(point)
        if point.tag == "positionablepoint":
            self.locations[key] = _xy(point)
            return key
        leg = port.split("_")[-1].lower()
        if leg not in ("a", "b", "c", "d") or leg in self.legs[key]:
            raise Unreadable(f"Ben saknas eller används två gånger vid {key}.")
        if point.get(f"connect{leg}name", segment) != segment:
            raise Unreadable(f"Anslutningen mellan {segment} och {key} stämmer inte.")
        center = self.locations[key] = _xy(point, "cen")
        if (
            leg in ("c", "d")
            and point.tag in ("layoutSlip", "levelxing")
            and not point.get("x" + leg)
        ):
            opposite = _xy(point, "a" if leg == "c" else "b")
            xy = (2 * center[0] - opposite[0], 2 * center[1] - opposite[1])
        else:
            xy = _xy(point, leg)
        number = f"{key}.{leg}"
        self.legs[key][leg] = number
        self.locations[number] = xy
        return number

    def segment(self, segment: Element, points: dict[str, Element]) -> None:
        """A segment between two coincident turnout legs is just a joint."""
        key = _ident(segment)
        a, b = [points[segment.attrib[f"connect{i}name"]] for i in [1, 2]]
        start = self.end(a, segment.get("type1", ""), key)
        end = self.end(b, segment.get("type2", ""), key)
        same = self.locations[start] == self.locations[end] and "." in start and "." in end
        for item, number in ((a, start), (b, end)):
            if "." not in number:
                continue
            arm = number[-1]
            joint = start if same else number
            self.piece(number, _ident(item), joint, item.get("blockname", ""))
            mast = item.findtext("signal" + arm.upper() + "Mast", "").strip()
            if mast:
                approach = (end if number == start else start) if same else key
                self.signal(mast, joint, approach)
        if not same:
            block = segment.get("blockname", "").strip()
            self.piece(key, start, end, block, _track(block))

    def point_masts(self, where: str, item: Element) -> None:
        # East goes to the right, or down on a vertical line.
        ends = self.touch[where]
        if not ends:
            return
        order = sorted(ends, key=lambda e: ends[e])
        for attr, toward in (("eastboundsignalmast", order[0]), ("westboundsignalmast", order[-1])):
            if mast := item.get(attr):
                self.signal(mast.strip(), where, toward)

    def finish(self, points: dict[str, Element], station_id: str, name: str) -> StationModel:
        exits: list[LineExit] = []
        switches: list[Switch] = []
        stops: set[str] = set()
        for key, p in points.items():
            if p.tag != "positionablepoint":
                switch = _switch(p, self.legs[key], self.turnout_names)
                user = p.get("turnoutname", "").strip()
                if p.tag == "layoutturnout" and self.turnout_names.get(user, user) in self.internal:
                    switch = switch.model_copy(
                        update={
                            "control": SwitchControl.MANUAL,
                            "note": "Intern växel i JMRI. Granska om den ska vara manuell.",
                        }
                    )
                switches.append(switch)
                continue
            self.point_masts(key, p)
            kind = p.get("type")
            if kind in {"END_BUMPER", "EDGE_CONNECTOR"} and len(self.touch[key]) != 1:
                raise Unreadable(f"Kontrollera spåränden {key}.")
            if kind == "END_BUMPER":
                stops.add(key)
            elif kind == "EDGE_CONNECTOR":
                toward = p.get("linkedpanel", "").strip()
                exit_id = re.sub(r"-sida$", "", toward) or key
                if any(e.id == exit_id for e in exits):
                    exit_id = key
                if any(e.id == exit_id for e in exits):
                    raise Unreadable("Flera utfarter har samma id.")
                exits.append(LineExit(id=exit_id, node=key, origin=_origin(key)))
            elif kind != "ANCHOR":
                raise Unreadable(f"Okänd punkt i spårplanen vid {key}.")
        if len(switches) > 80 or len(self.signals) > 160:
            raise Unreadable("Välj en panel med högst 80 växlar och 160 signaler.")
        has_signal = {s.node for s in self.signals}
        by_exit = {e.node for e in exits}
        nodes = []
        for node, ends in self.touch.items():
            kind_at = NodeType.JOINT
            if node in self.legs:
                kind_at = NodeType.CROSSING if points[node].tag == "levelxing" else NodeType.SWITCH
            elif node in stops:
                kind_at = NodeType.BUFFER_STOP
            elif node in by_exit:
                kind_at = NodeType.LINE_EXIT
            elif len(ends) > 2:
                raise Unreadable(f"Fler än två spår möts vid {node} utan en växel.")
            elif node in has_signal:
                kind_at = NodeType.SIGNAL_POINT
            elif len(self.blocks[node]) > 1:
                kind_at = NodeType.BLOCK_BOUNDARY
            nodes.append(Node(id=node, type=kind_at))
        if not self.tracks:
            self.notes.append("Ange stationsspåren i Rita.")
        if len(switches) != len({s.number for s in switches}):
            raise Unreadable("Flera växlar har samma nummer.")
        if len(self.signals) != len({s.name for s in self.signals}):
            raise Unreadable("Flera signaler har samma namn.")
        return StationModel(
            station_id=station_id,
            name=name,
            level=2 if self.signals else 1,
            basis=["Spårplan från JMRI Layout Editor"],
            nodes=nodes,
            switches=switches,
            pieces=self.pieces,
            signals=self.signals,
            line_exits=exits,
            station_tracks=[
                StationTrack(id=track, label="Spår " + track, pieces=pieces)
                for track, pieces in self.tracks.items()
            ],
        )


def _proposal(panel: Element, layout: jmri_file.Layout, station_id: str, name: str) -> Proposal:
    points, segments, other = _rail(panel)
    plan = _Plan(layout)
    if other:
        plan.notes.append(
            f"{other} fristående linjer utan växlar, signaler eller spårändar lämnades utanför."
        )
    try:
        for seg in segments.values():
            plan.segment(seg, points)
        model = plan.finish(points, station_id, name)
    except ValidationError as error:
        raise Unreadable(
            "Ett namn eller id passar inte i TKL. Kontrollera panelen i JMRI."
        ) from error
    return Proposal(model, plan.notes, _group(model.switches, points))


def _key(digest: bytes, ordinal: int) -> str:
    return hashlib.sha256(ordinal.to_bytes(2) + digest).hexdigest()


def panels(data: bytes, station_id: str, name: str) -> TklJmri:
    layout = jmri_file.read(data)
    digest = hashlib.sha256(data).digest()
    result = []
    for i, panel in enumerate(layout.panels):
        key = _key(digest, i)
        title = " ".join(panel.get("name", "").split())[:120] or f"Panel {i + 1}"
        try:
            proposal = _proposal(panel, layout, station_id, name)
            model = proposal.model
            result.append(
                TklJmriPanel(
                    key=key,
                    name=title,
                    pieces=len(model.pieces),
                    switches=len(model.switches),
                    signals=len(model.signals),
                    tracks=[t.id for t in model.station_tracks],
                    exits=[e.id for e in model.line_exits],
                    manual=[s.number for s in model.switches if s.control == SwitchControl.MANUAL],
                    levers=proposal.levers,
                    notes=proposal.notes,
                )
            )
        except Unreadable as error:
            result.append(
                TklJmriPanel(
                    key=key,
                    name=title,
                    pieces=0,
                    switches=0,
                    signals=0,
                    tracks=[],
                    exits=[],
                    problem=str(error),
                )
            )
    return TklJmri(panels=result)


def drawing(
    data: bytes, key: str, station_id: str, name: str, *, group: bool = False
) -> TklDrawing:
    layout = jmri_file.read(data)
    digest = hashlib.sha256(data).digest()
    for i, panel in enumerate(layout.panels):
        if _key(digest, i) == key:
            proposal = _proposal(panel, layout, station_id, name)
            model = proposal.model
            if group:
                levers = [
                    Lever(
                        id=lever,
                        plus=dict.fromkeys(parts, Position.PLUS),
                        minus=dict.fromkeys(parts, Position.MINUS),
                    )
                    for lever, parts in proposal.levers.items()
                ]
                model = model.model_copy(update={"levers": levers})
            try:
                # The editor's coordinates guide the engine, but are screen
                # positions, not measurements in millimetres. Keep its grid.
                plan = rita.drawing_of(model).model.panel
            except LayoutError as error:
                raise Unreadable(
                    "Motorn kunde inte lägga ut spåren från den här panelen."
                ) from error
            pieces = [p.model_copy(update={"geometry": []}) for p in model.pieces]
            return TklDrawing(model=model.model_copy(update={"pieces": pieces, "panel": plan}))
    raise Unreadable("Filen eller panelen har ändrats. Välj XML-filen och granska panelerna igen.")
