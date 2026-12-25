"""The servers' texts in English (ST10).

The parts write their texts in Swedish: a no, a hint, the words on a key. An app that is shown in
English says so in the header ``X-TrainMeet-Language: en``, and ``EnglishAnswers`` translates the
texts of the answer on its way out. Without the header the answer is exactly what it was, so an
older app, the iOS app and another hub see no difference.

The phrases are the Swedish texts with {names} for the values, one file per part in
``contracts/english/``. They are in the contracts because a text often passes through several parts:
TKL shows the hub's no, and the hub shows CAD's. ``tests/test_engelska_servern.py`` fails when a
part has a text without a phrase.

Only the fields in ``FIELDS`` carry texts. The other fields are names, ids and values that the app
sends back or compares, and they are never touched. Nor is what a person writes in the app and the
app sends back when it is saved: a whole document (``DOCUMENTS``), what lies under a name in
``KEPT``, and the station's parts. Otherwise a track named "Spår 1" would be saved as "Track 1".
"""

from __future__ import annotations

import json
import re
from collections.abc import Collection, Iterable, Iterator, Mapping
from functools import cache, lru_cache
from typing import Any, NamedTuple

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from contracts import meet, station_model, station_outside

HEADER = "X-TrainMeet-Language"

FIELDS = frozenset(
    {
        "at",
        "author",
        "basis",
        "blocked",
        "blocking",
        "body",
        "detail",
        "error",
        "held",
        "info",
        "label",
        "left_out",
        "message",
        "missing",
        "note",
        "notes",
        "objects",
        "page_name",
        "payer",
        "problem",
        "problems",
        "question",
        "reason",
        "said",
        "seen",
        "short",
        "status",
        "step",
        "stop_reason",
        "stop_reasons",
        "text",
        "title",
        "top",
        "under",
        "usb_problem",
        "waiting",
        "warning",
        "warnings",
        "where",
    }
)
"""The fields of the answers that carry a text for the person."""

NAMES = frozenset({"name", "person", "place", "place_name", "station", "station_name"})
"""The values that someone has named. A place may be named as one of our words."""

DOCUMENTS = frozenset({meet.FORMAT, station_model.FORMAT, station_outside.FORMAT})
"""The documents that the person's own work is in: the meet, the station and its outside."""

KEPT = frozenset({"change", "changes", "labels", "origin"})
"""What the person has written, by the name it has in an answer: the changes in the plan and in
Drift, the texts in CAD's drawings, and where a part of the station comes from."""

ALSO = {
    "strip": frozenset({"value"}),
    "roles": frozenset({"name"}),
    "norms": frozenset({"name"}),
    "surfaces": frozenset({"name"}),
}
"""Texts whose names carry something else in other places: what a deck's dials stand on, the
roles a deck opens as, and CAD's norms and surfaces."""

OURS = frozenset({"mine", "shared", "all", "norm", "general"})
"""The kinds of libraries and gable profiles in CAD that TrainMeet has named. A club's library and
a person's own profile have names of their own."""

PART = frozenset({"own_place", "routes_out"})
"""The fields that only a part in Dela stationen has. It is sent back whole."""

PLACEHOLDER = re.compile(r"\{(\w+)(#?)\}")
SENTENCES = re.compile(r"(?<=[.!?…]) (?=\S)")
LISTS = (" → ", "; ", ", ")
SEPARATORS = ("\n", "  ", None, " · ", ": ", *LISTS)
"""How the code puts texts together, the strongest first. None is a new sentence, and two spaces
stand between the clock and the text on a deck's info line."""

WORDS = re.compile(
    r"\b[a-zåäö]{4,}|\b[a-z]{0,2}[åäö]|\b(?:av|den|det|en|ett|har|kan|med|mot|och|som)\b|[.!?…] \S"
)
"""What a name seldom has: small words, words with a small letter, a new sentence. As many of
them as are left in a text, so much of it is still in Swedish."""

SHORT = 12
"""A phrase with fewer letters than this says little by itself."""


class Said(NamedTuple):
    """A text in English, and how much of it is still in Swedish."""

    words: str
    left: int


class Template(NamedTuple):
    pattern: re.Pattern[str]
    names: tuple[str, ...]
    one: str
    many: str
    counted: str | None
    weight: int


def template(swedish: str, english: str) -> Template:
    """A text with values. ``{n#} train|{n#} trains`` is one or many by the value n."""
    names: list[str] = []
    parts, end, weight = [], 0, 0
    for found in PLACEHOLDER.finditer(swedish):
        literal = swedish[end : found.start()]
        name, end, weight = found[1], found.end(), weight + len(literal)
        parts.append(re.escape(literal))
        # A value right after a word or a sentence brings its own space, or is nothing.
        some = ".*?" if literal and (literal[-1].isalpha() or literal[-1] in ".!?") else ".+?"
        parts.append(f"(?P={name})" if name in names else f"(?P<{name}>{some})")
        if name not in names:
            names.append(name)
    parts.append(re.escape(swedish[end:]))
    used = {found[1] for found in PLACEHOLDER.finditer(english)}
    if unknown := used - set(names):
        raise ValueError(f"{swedish!r} har inget värde som heter {', '.join(sorted(unknown))}.")
    count = next((found[1] for found in PLACEHOLDER.finditer(english) if found[2]), None)
    one, _, many = english.replace("#}", "}").partition("|") if count else (english, "", "")
    return Template(
        re.compile("".join(parts), re.DOTALL),
        tuple(names),
        one,
        many or one,
        count,
        weight + len(swedish) - end,
    )


class Phrases:
    """Swedish texts and the same texts in English."""

    def __init__(self, texts: Mapping[str, str]) -> None:
        self.exact = {sv: en for sv, en in texts.items() if not PLACEHOLDER.search(sv)}
        self.starts: dict[str, list[Template]] = {}
        self.ends: dict[str, list[Template]] = {}
        self.others: list[Template] = []
        for swedish, translated in texts.items():
            if swedish in self.exact:
                continue
            made = template(swedish, translated)
            # Most texts are told apart by how they begin or end, so few patterns are tried.
            start, end = swedish.split("{", 1)[0], swedish.rsplit("}", 1)[1]
            if len(start) > 1:
                self.starts.setdefault(start[:2], []).append(made)
            elif len(end) > 1:
                self.ends.setdefault(end[-2:], []).append(made)
            else:
                self.others.append(made)
        self.said = lru_cache(maxsize=8192)(self._english)

    def english(self, text: str) -> str:
        """The text in English, or as it is when it is not one of ours."""
        return self.said(text).words

    def _english(self, text: str) -> Said:
        """The best way to say the text: the one that leaves the least of it in Swedish."""
        if text in self.exact:
            return Said(self.exact[text], 0)
        best = Said(text, len(WORDS.findall(text)))
        for said in self.ways(text):
            if said.left == 0:
                return said
            if said.left < best.left or (said.left == best.left and best.words == text):
                best = said
        return best

    def ways(self, text: str) -> Iterator[Said]:
        yield from self.phrase(text)
        # The code also puts a text first in a sentence, or ends it with a full stop.
        turned = text[:1].swapcase() + text[1:]
        if turned != text:
            for words, left in self.phrase(turned):
                first = words[:1].upper() if text[:1].isupper() else words[:1].lower()
                yield Said(first + words[1:], left)
        if text.endswith("."):
            for words, left in self.phrase(text[:-1]):
                yield Said(f"{words}.", left)
        body = text.removesuffix(".")
        if body.endswith(")") and " (" in body:
            before, _, within = body[:-1].rpartition(" (")
            outer, inner = self.said(before), self.said(within)
            if whole(within, inner):
                yield Said(f"{outer.words} ({inner.words}){text[len(body) :]}", outer.left)
        for separator in SEPARATORS:
            parts = SENTENCES.split(text) if separator is None else text.split(separator)
            if len(parts) > 1 and all(parts):
                said = [self.said(part) for part in parts]
                if separator not in LISTS or all(map(whole, parts, said)):
                    yield Said(
                        (separator or " ").join(one.words for one in said),
                        sum(one.left for one in said),
                    )
        # The next of the same: "Alla", "Alla 2".
        before, _, number = text.rpartition(" ")
        if number.isdigit():
            same = self.said(before)
            if same.words != before and same.left == 0:
                yield Said(f"{same.words} {number}", 0)

    def phrase(self, text: str) -> Iterator[Said]:
        """The text as one of the phrases, the most specific first."""
        if text in self.exact:
            yield Said(self.exact[text], 0)
            return
        tried = self.starts.get(text[:2], []) + self.ends.get(text[-2:], []) + self.others
        for made in sorted(tried, key=lambda one: -one.weight):
            found = made.pattern.fullmatch(text)
            if found is None:
                continue
            values = found.groupdict()
            if any(SENTENCES.search(values[name]) for name in values if named(name)):
                continue
            said = {name: self.value(name, value) for name, value in values.items()}
            # Nearly any text has "from" in it: a short phrase must fit with all its values.
            if made.weight < SHORT and not all(whole(values[name], said[name]) for name in said):
                continue
            few = made.counted is not None and values[made.counted] in {"1", "en", "ett"}
            words = (made.one if few else made.many).format_map(
                {name: one.words for name, one in said.items()}
            )
            yield Said(words, sum(one.left for one in said.values()))

    def value(self, name: str, text: str) -> Said:
        """A value in a text: a name as it is, another text of ours in English."""
        if name.startswith("genitive"):
            return Said(f"{text.removesuffix('s')}’s", 0)
        if named(name):
            return Said(text, len(WORDS.findall(text)))
        said = self.said(text)
        if said.left and " och " in text:
            # A list that the code put together: "Norrby, Åsen och Lövhult".
            parts = text.rsplit(" och ", 1)
            both = [self.said(part) for part in parts]
            if all(map(whole, parts, both)):
                return Said(" and ".join(one.words for one in both), sum(x.left for x in both))
        return said


def named(name: str) -> bool:
    """The value is a name: {place_name}, {name2}."""
    return name.rstrip("0123456789") in NAMES


def whole(text: str, said: Said) -> bool:
    """All of the text is in English, or it looks like a name."""
    return (said.words != text and said.left == 0) or not WORDS.search(text)


@cache
def phrases() -> Phrases:
    from contracts.english import TEXTS

    return Phrases(TEXTS)


def english(text: str) -> str:
    """One of the parts' texts in English."""
    return phrases().english(text)


def translated(
    answer: Any,
    words: Phrases,
    fields: Collection[str] = FIELDS,
    kept: Collection[str] = KEPT,
) -> Any:
    """An answer with the texts in ``fields`` in English, and what a person has written as it is."""
    if isinstance(answer, list):
        return [translated(one, words, fields, kept) for one in answer]
    if not isinstance(answer, dict) or answer.get("format") in DOCUMENTS or answer.keys() >= PART:
        return answer

    ours = answer.get("kind") in OURS

    def value(name: str, found: Any) -> Any:
        if name in kept:
            return found
        if name in fields or (ours and name == "name"):
            if isinstance(found, str):
                return words.english(found)
            if isinstance(found, list):
                return [words.english(x) if isinstance(x, str) else value("", x) for x in found]
        return translated(found, words, {*fields, *ALSO.get(name, ())}, kept)

    said = {name: value(name, found) for name, found in answer.items()}
    # A key on a deck may have one text on two rows: "Ingen" over "kontakt".
    rows = words.exact.get(f"{answer.get('text')} {answer.get('under')}")
    if rows is not None:
        said["text"], _, said["under"] = rows.partition(" ")
    return said


class EnglishAnswers:
    """Answers in English to the pages that ask for it."""

    def __init__(
        self,
        app: ASGIApp,
        phrases: Phrases | None = None,
        fields: Iterable[str] = FIELDS,
        kept: Iterable[str] = (),
    ) -> None:
        """``kept`` are the part's own names for what the person has written, besides KEPT."""
        self.app, self.phrases = app, phrases
        self.fields, self.kept = frozenset(fields), KEPT | frozenset(kept)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or Headers(scope=scope).get(HEADER) != "en":
            await self.app(scope, receive, send)
            return
        start: Message | None = None
        body = bytearray()

        async def answer(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                headers = Headers(raw=message["headers"])
                if (
                    headers.get("content-type", "").startswith("application/json")
                    and "content-encoding" not in headers
                ):
                    start = message
                    return
            elif start is not None and message["type"] == "http.response.body":
                body.extend(message.get("body", b""))
                if message.get("more_body", False):
                    return
                content = self.translate(bytes(body))
                changed = MutableHeaders(raw=start["headers"])
                changed["content-length"] = str(len(content))
                changed.add_vary_header(HEADER)
                await send(start)
                start = None
                await send({"type": "http.response.body", "body": content})
                return
            await send(message)

        await self.app(scope, receive, answer)

    def translate(self, content: bytes) -> bytes:
        try:
            answer = json.loads(content)
        except ValueError:
            return content
        found = translated(answer, self.phrases or phrases(), self.fields, self.kept)
        return json.dumps(found, ensure_ascii=False, separators=(",", ":")).encode()
