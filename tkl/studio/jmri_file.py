"""Read the drawing from a JMRI Layout Editor file (TKL41), in memory.

No JMRI runtime, external documents, scripts, object tables for hardware, or
saved copy of the owner's file. Keep only the subtrees needed for a proposal.
"""

from __future__ import annotations

import io
import zipfile
import zlib
from dataclasses import dataclass
from typing import Final
from xml.etree.ElementTree import Element, TreeBuilder
from xml.parsers import expat

LIMIT: Final = 16 * 1024 * 1024
TOO_LARGE: Final = "JMRI-underlaget är för stort. Högst 16 MB, även efter uppackning."
MAX_PANELS: Final = 32
MAX_OBJECTS: Final = 4096
MAX_DEPTH: Final = 100
MAX_ELEMENTS: Final = 400_000


class Unreadable(ValueError):
    """What to tell the owner, without reproducing arbitrary XML."""


def _xml(data: bytes) -> bytes:
    if len(data) > LIMIT:
        raise Unreadable(TOO_LARGE)
    if not data.startswith(b"PK"):
        return data
    # Limit the central directory before allocating ZipInfo objects.
    if data.count(b"PK\x01\x02") > 64:
        raise Unreadable("Välj en zip-fil med en enda XML-fil från JMRI.")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            items = [
                i
                for i in archive.infolist()
                if not i.is_dir() and not i.filename.startswith("__MACOSX/")
            ]
            if len(items) != 1 or not items[0].filename.lower().endswith(".xml"):
                raise Unreadable("Välj en zip-fil med en enda XML-fil från JMRI.")
            info = items[0]
            if info.file_size > LIMIT:
                raise Unreadable(TOO_LARGE)
            if (
                info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or info.flag_bits & 1
            ):
                raise Unreadable("Packa upp filen och välj XML-filen från JMRI.")
            with archive.open(info) as member:
                result = member.read(LIMIT + 1)
            if len(result) > LIMIT:
                raise Unreadable(TOO_LARGE)
            return result
    except (
        zipfile.BadZipFile,
        zipfile.LargeZipFile,
        zlib.error,
        UnicodeError,
        OSError,
        EOFError,
        RuntimeError,
    ) as error:
        raise Unreadable("Zip-filen gick inte att läsa. Välj XML-filen från JMRI.") from error


@dataclass(frozen=True)
class Layout:
    panels: list[Element]
    masts: dict[str, str]
    internal: set[str]
    turnout_names: dict[str, str]


def read(data: bytes) -> Layout:
    """Parse only the drawing objects, the named signals and the slip paths."""
    raw = _xml(data)
    panels: list[Element] = []
    masts: dict[str, str] = {}
    internal: set[str] = set()
    turnout_names: dict[str, str] = {}
    tags: list[str] = []
    tree: TreeBuilder | None = None
    elements = 0
    kept = 0
    text_size = 0
    properties = 0
    drawings = {"tracksegment", "positionablepoint", "layoutturnout", "layoutSlip", "levelxing"}
    props = {
        "signalAMast",
        "signalBMast",
        "signalCMast",
        "signalDMast",
        "turnout",
        "turnoutB",
        "states",
        "userName",
        "systemName",
    }

    def selected() -> bool:
        depth = len(tags)
        if depth <= 4:
            return depth == 3 or tags[-1] in props
        return (
            depth in (5, 6)
            and tags[3] == "states"
            and tags[4] in {"A-C", "A-D", "B-C", "B-D"}
            and (depth == 5 or tags[5] in {"turnout", "turnoutB"})
        )

    def start(tag: str, attributes: dict[str, str]) -> None:
        nonlocal tree, elements, kept, text_size, properties
        elements += 1
        tags.append(tag)
        depth = len(tags)
        if elements > MAX_ELEMENTS or depth > MAX_DEPTH:
            raise Unreadable("För många objekt eller nivåer i JMRI-filen.")
        if depth == 1:
            if tag != "layout-config":
                if tag == "layout":
                    raise Unreadable("Det ser ut som en AnyRail-fil. Läs den i TrainMeet CAD.")
                raise Unreadable("Välj en XML-fil med en spårplan från JMRI Layout Editor.")
            return
        if depth == 2 and tag == "LayoutEditor":
            if len(panels) == MAX_PANELS:
                raise Unreadable(f"Välj en fil med högst {MAX_PANELS} paneler.")
            panels.append(Element(tag, {"name": attributes.get("name", "")}))
            return
        if depth == 3:
            if (
                (tags[1] == "LayoutEditor" and tag in drawings)
                or (tags[1] == "signalmasts" and tag.endswith("signalmast"))
                or (tags[1] == "turnouts" and tag == "turnout")
            ):
                tree = TreeBuilder()
            if tree is not None:
                kept += 1
                properties = 0
                text_size = 0
                if kept > MAX_OBJECTS:
                    raise Unreadable("För många spårobjekt i JMRI-filen.")
        if tree is not None and selected():
            properties += 1
            if (
                properties > 128
                or len(attributes) > 90
                or any(len(value) > 1024 for value in attributes.values())
            ):
                raise Unreadable("Ett spårobjekt innehåller för långa uppgifter.")
            tree.start(tag, attributes)

    def text(content: str) -> None:
        nonlocal text_size
        if tree is not None and selected() and tags[-1] in props:
            text_size += len(content)
            if text_size > 1024:
                raise Unreadable("Ett spårobjekt innehåller för långa uppgifter.")
            tree.data(content)

    def end(tag: str) -> None:
        nonlocal tree
        if tree is not None and selected():
            tree.end(tag)
            if len(tags) == 3:
                item = tree.close()
                tree = None
                if tags[1] == "LayoutEditor":
                    panels[-1].append(item)
                else:
                    name = item.findtext("userName") or item.get("userName")
                    kind = item.findtext("systemName") or item.get("systemName")
                    if name and kind and tags[1] == "signalmasts":
                        masts[name.strip()] = kind.strip()
                    elif kind and tags[1] == "turnouts":
                        # A panel can refer to a switch by system name. Resolve
                        # it in memory. Never save the address as its number.
                        user = (name or "").strip()
                        turnout_names[kind.strip()] = user
                        if kind.strip().startswith("IT") and user:
                            internal.add(user)
        tags.pop()

    def reject(*args: object) -> None:
        raise Unreadable("JMRI-filen får inte innehålla DTD eller egna entiteter.")

    parser = expat.ParserCreate()
    parser.StartElementHandler = start
    parser.CharacterDataHandler = text
    parser.EndElementHandler = end
    parser.StartDoctypeDeclHandler = reject
    parser.EntityDeclHandler = reject
    try:
        parser.Parse(raw, True)
    except Unreadable:
        raise
    except (expat.ExpatError, LookupError, ValueError) as error:
        raise Unreadable(
            "XML-filen gick inte att läsa. Exportera panelen från JMRI igen."
        ) from error
    if not panels:
        raise Unreadable("Ingen panel från Layout Editor i JMRI-filen.")
    return Layout(panels, masts, internal, turnout_names)
