"""Studio, Lokal frigivning in Dela stationen (TKL44, TKL103, STD-14, STV-51): the owner sets up
an area that the dispatcher can release for a while, on the same kind of area as a part.

A part (delställverk) is fixed and has its own operator; a local release is temporary and is
switched on by the dispatcher, or by whoever controls the station remotely. Both are chosen on
the panel section by section, and both are data in the station model: the release is a panel
function (PanelFunctionType.LOCAL_RELEASE) with its area, the switches that go to the buttons on
the modules, the levers locked meanwhile and the signals that show shunting. The interlocking
runs it (tkl.stallverk); here Studio works out what the area suggests, and checks it:

- Local switches: those with all their pieces in the area, when every switch on the same lever is.
- Protection: a lever with a switch that has one leg leading into the area, locked in the
  position that leads away from it. A switch met from its points, or with both legs in, cannot
  lead away and is not suggested.
- Signals: the dwarf signals in the area, which can show shunting.

Pure Python without I/O, using only the contracts and the engine. No code here names a station
(RS13).
"""

from __future__ import annotations

from collections import Counter

from contracts.station_model import (
    PanelFunction,
    PanelFunctionType,
    Position,
    StationModel,
    StationPart,
    SwitchControl,
)
from contracts.tkl import TklDela, TklDelaCheck, TklDelaRefKind, TklReleaseFound
from tkl.stallverk.parts import parts_of
from tkl.stallverk.plant import DWARFS, Plant
from tkl.standard.levers import own_parts
from tkl.studio.dela import MOST_STEPS, area_of, components, edge, signal_inside, switch_pieces

Ref = TklDelaRefKind
AWAY = {Position.PLUS: Position.MINUS, Position.MINUS: Position.PLUS}


def releases_of(model: StationModel) -> list[PanelFunction]:
    """The station's local releases, in the model's order."""
    return [f for f in model.functions if f.type == PanelFunctionType.LOCAL_RELEASE]


def renamed(model: StationModel, releases: list[PanelFunction]) -> dict[str, str]:
    """The releases that have another name now: the one at the same place, when its old name is
    gone and the new one is new."""
    before = [f.name for f in releases_of(model)]
    after = [f.name for f in releases]
    return {
        old: new
        for old, new in zip(before, after, strict=False)
        if old not in after and new not in before
    }


def with_releases(model: StationModel, releases: list[PanelFunction]) -> StationModel:
    """The model with these releases: in place among the panel's functions, new ones after the
    last, so that the other functions keep their order."""
    if releases_of(model) == releases:
        return model
    left = list(releases)
    functions: list[PanelFunction] = []
    last = None
    for function in model.functions:
        if function.type != PanelFunctionType.LOCAL_RELEASE:
            functions.append(function)
        elif left:
            functions.append(left.pop(0))
            last = len(functions)
    at = len(functions) if last is None else last
    functions[at:at] = left
    update: dict[str, object] = {"functions": functions}
    names = renamed(model, releases)
    if model.panel is not None and names.keys() & model.panel.function_sides.keys():
        sides = {names.get(name, name): s for name, s in model.panel.function_sides.items()}
        update["panel"] = model.panel.model_copy(update={"function_sides": sides})
    return model.model_copy(update=update)


# --- what the area suggests -------------------------------------------------------------------


def _leads_in(plant: Plant, node: str, piece: str, area: set[str]) -> bool:
    """Whether a piece leaving a switch reaches the area before another switch."""
    graph = plant.graph
    step = graph.leaving(piece, node)
    for _ in range(MOST_STEPS):
        if step.piece in area:
            return True
        if graph.end_node(step) in graph.switch_at:
            return False
        moves = graph.moves(step)
        if len(moves) != 1:
            return False
        step = moves[0].step
    return False


def _own(plant: Plant, lever_id: str) -> set[str]:
    return set(own_parts(plant.levers.levers[lever_id]))


def _switch_parts(plant: Plant, numbers: list[str]) -> set[str]:
    return {part for number in numbers for part in parts_of(plant, number)}


def _locals(plant: Plant, area: set[str]) -> list[str]:
    """The switches all in the area, when all on their lever are, in the model's order."""
    inside = {
        part
        for switch in plant.model.switches
        if switch.control == SwitchControl.TKL
        and (pieces := set(switch_pieces(plant, switch.number)))
        and pieces <= area
        for part in parts_of(plant, switch.number)
    }
    found = []
    for switch in plant.model.switches:
        own = parts_of(plant, switch.number)
        if not own or not set(own) <= inside:
            continue
        levers = {plant.lever_of(part)[0] for part in own}
        if None not in levers and all(_own(plant, lv) <= inside for lv in levers if lv):
            found.append(switch.number)
    return found


def _locks(plant: Plant, area: set[str], local: set[str]) -> dict[str, Position]:
    """The levers that can lead away from the area, and the position that does."""
    wanted: dict[str, dict[str, Position]] = {}
    for switch in plant.model.switches:
        if switch.control != SwitchControl.TKL:
            continue
        into = [
            position
            for leg, position in (
                (switch.straight, Position.PLUS),
                (switch.diverging, Position.MINUS),
            )
            if leg is not None and _leads_in(plant, switch.node, leg, area)
        ]
        if len(into) != 1:
            continue
        lever_id, _ = plant.lever_of(switch.number)
        if lever_id is None or _own(plant, lever_id) & local:
            continue
        wanted.setdefault(lever_id, {})[switch.number] = AWAY[into[0]]
    found: dict[str, Position] = {}
    for lever_id, positions in wanted.items():
        lever = plant.levers.levers[lever_id]
        for side, laid in ((Position.PLUS, lever.plus), (Position.MINUS, lever.minus)):
            if all(laid.get(part) == position for part, position in positions.items()):
                found[lever_id] = side
                break
    return found


def _on_lever(plant: Plant, lever_id: str) -> list[str]:
    """The switches a lever lays, by number, in the model's order."""
    own = _own(plant, lever_id)
    return [s.number for s in plant.model.switches if own & set(parts_of(plant, s.number))]


def found(plant: Plant, spec: PanelFunction) -> TklReleaseFound:
    """What Studio works out for a release from its area."""
    area = area_of(plant, spec)
    local = _locals(plant, area)
    taken = _switch_parts(plant, [*local, *spec.switches])
    locks = _locks(plant, area, taken) if area else {}
    levers: dict[str, list[str]] = {}
    for key in [*spec.locked, *locks]:
        lever_id, _ = plant.lever_of(key)
        if lever_id is not None:
            levers[key] = _on_lever(plant, lever_id)
    return TklReleaseFound(
        release=spec.name,
        edge=edge(plant, area),
        switches=local,
        locked=locks,
        levers=levers,
        signals=[
            s.name
            for s in plant.model.signals
            if s.type in DWARFS and signal_inside(plant, s.name, area)
        ],
    )


# --- the checks -----------------------------------------------------------------------------------


def _check(
    text: str, spec: PanelFunction, kind: Ref, ref: str, *, problem: bool = True
) -> TklDelaCheck:
    return TklDelaCheck(text=text, problem=problem, release=spec.name, kind=kind, id=ref)


def checks(
    plant: Plant, releases: list[PanelFunction], parts: list[StationPart]
) -> list[TklDelaCheck]:
    """Studio's checks of the local releases, the problems first."""
    others = [f.name for f in plant.model.functions if f.type != PanelFunctionType.LOCAL_RELEASE]
    found: list[TklDelaCheck] = []
    names = Counter([*others, *(r.name for r in releases)])
    for spec in {r.name: r for r in releases}.values():
        if names[spec.name] > 1:
            text = f"Två panelfunktioner heter {spec.name}. Ge dem olika namn."
            found.append(_check(text, spec, Ref.RELEASE, spec.name))
    for spec in releases:
        found += _release_checks(plant, spec, parts)
    return sorted(found, key=lambda c: not c.problem)


def _release_checks(
    plant: Plant, spec: PanelFunction, parts: list[StationPart]
) -> list[TklDelaCheck]:
    name = spec.name
    said: list[TklDelaCheck] = []
    unknown = [p for p in spec.pieces if p not in plant.graph.pieces]
    unknown += [c for c in spec.track_circuits if c not in plant.sections]
    for piece in unknown:
        text = f"{name}: spårbiten {piece} finns inte i spårplanen."
        said.append(_check(text, spec, Ref.PIECE, piece))
    area = area_of(plant, spec)
    if not area and not unknown:
        if spec.switches:
            text = (
                f"{name} har inget område på panelen. Bara vägar över växlarna och till och från "
                "signalerna spärras."
            )
            said.append(_check(text, spec, Ref.RELEASE, name, problem=False))
        else:
            text = f"{name} har inget område. Klicka på spåren som ska kunna friges."
            said.append(_check(text, spec, Ref.RELEASE, name))
    groups = components(plant, area)
    if len(groups) > 1:
        text = (
            f"{name}: området hänger inte ihop, det är {len(groups)} delar. Ta med spåren mellan "
            "dem, eller gör en lokal frigivning av varje."
        )
        said.append(_check(text, spec, Ref.PIECE, groups[1][0]))
    said += _switch_checks(plant, spec, area)
    for signal in spec.signals:
        if signal not in plant.signals:
            said.append(_check(f"{name}: signal {signal} finns inte.", spec, Ref.SIGNAL, signal))
        elif area and not signal_inside(plant, signal, area):
            text = f"{name}: signal {signal} står utanför området."
            said.append(_check(text, spec, Ref.SIGNAL, signal, problem=False))
    for part in parts:
        if area & area_of(plant, part):
            text = (
                f"{name}: området ligger också i delen {part.name}, som har en egen operatör. "
                "Frigivningen gäller där med."
            )
            said.append(_check(text, spec, Ref.RELEASE, name, problem=False))
    return said


def _switch_checks(plant: Plant, spec: PanelFunction, area: set[str]) -> list[TklDelaCheck]:
    """The local switches and the locked levers."""
    name = spec.name
    said: list[TklDelaCheck] = []
    local = _switch_parts(plant, spec.switches)
    for number in spec.switches:
        own = parts_of(plant, number)
        if not own:
            said.append(_check(f"{name}: växel {number} finns inte.", spec, Ref.SWITCH, number))
            continue
        for part in own:
            lever_id, why = plant.lever_of(part)
            if lever_id is None:
                if why:
                    text = f"{name}: {why[:1].lower()}{why[1:]}"
                    said.append(_check(text, spec, Ref.SWITCH, number, problem=False))
                continue
            missing = sorted(_own(plant, lever_id) - local)
            if missing:
                text = (
                    f"{name}: växel {number} läggs med samma spak som {', '.join(missing)}. Alla "
                    "på spaken måste vara lokala."
                )
                said.append(_check(text, spec, Ref.SWITCH, number))
        if area and not set(switch_pieces(plant, number)) & area:
            text = f"{name}: växel {number} ligger utanför området."
            said.append(_check(text, spec, Ref.SWITCH, number, problem=False))
    locked: dict[str, Position] = {}
    for key, position in spec.locked.items():
        lever_id, why = plant.lever_of(key)
        if lever_id is None:
            text = (
                f"{name}: {why[:1].lower()}{why[1:]}"
                if why and (parts_of(plant, key) or key in plant.switch_by_number)
                else f"{name}: skyddsväxeln {key} finns inte."
            )
            said.append(_check(text, spec, Ref.SWITCH, key))
            continue
        locked[lever_id] = position
        lever = plant.levers.levers[lever_id]
        both = sorted(_own(plant, lever_id) & local)
        if both:
            text = f"{name}: växel {both[0]} kan inte både vara lokal och låst."
            said.append(_check(text, spec, Ref.SWITCH, both[0]))
        elif plant.levers.lay(dict(lever.plus if position == Position.PLUS else lever.minus)) is (
            None
        ):
            text = f"{name}: skyddsväxeln {key} kan inte läggas i {position.value}."
            said.append(_check(text, spec, Ref.SWITCH, key))
    for lever_id, position in _locks(plant, area, local).items() if area else ():
        if locked.get(lever_id) != position:
            text = (
                f"{name}: växel {lever_id} leder in i området. Lås den i {position.value} så att "
                "ingen kommer in den vägen medan området är frigivet."
            )
            said.append(_check(text, spec, Ref.SWITCH, lever_id, problem=False))
    return said


def with_view(view: TklDela, plant: Plant, releases: list[PanelFunction]) -> TklDela:
    """The page with the local releases beside the parts: what each area suggests, and the
    checks with the parts' own, the problems first."""
    both = [*view.checks, *checks(plant, releases, view.parts)]
    return view.model_copy(
        update={
            "releases": releases,
            "releases_found": [found(plant, r) for r in releases],
            "checks": sorted(both, key=lambda c: not c.problem),
        }
    )


__all__ = ["checks", "found", "releases_of", "renamed", "with_releases", "with_view"]
