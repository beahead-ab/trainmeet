"""The servers' texts in English (ST10): every text a part writes for a person has a phrase.

``contracts/language.py`` translates the answers to a page that is shown in English, with the
phrases in ``contracts/english/``. This test reads the parts' source and finds the Swedish texts,
as templates with {names} for the values, and is red when one has no phrase. A new text gets its
line in ``contracts/english/<part>.py``. A text that never reaches such a page, or a piece of a text
that the code puts together, gets a line in ``tests/engelska_servern.txt`` instead.
"""

import ast
import re
from collections.abc import Iterator
from functools import cache
from pathlib import Path

import pytest

from contracts.english import PARTS, TEXTS
from contracts.language import english
from contracts.reasons import TEXT_EN, Reason
from tkl.loconet.share import LOCAL_LABEL

ROOT = Path(__file__).resolve().parents[1]
KNOWN = Path(__file__).with_name("engelska_servern.txt")

PLACEHOLDER = re.compile(r"\{(\w+)#?\}")
LETTERS = re.compile(r"[A-Za-zÅÄÖåäö]{2,}")

#: Files whose texts never go through contracts/language.py: the TMBox's own languages, programs for
#: the command line, the pretend stations and the example data.
OTHERS = re.compile(
    r"drift/(terminal|terminal_text|lcd)\.py|tkl/(__main__|hemma|referenssidor)\.py"
    r"|tkl/deck/usb\.py|/prov_\w+\.py|syntetisk|/migrate\.py|cad/settings\.py|_example\.py"
    r"|tellurian_sim|loconet/simulator|contracts/(generate|language|english/\w+)\.py"
)
#: Calls whose texts are for the log, the terminal or a pattern.
CALLS = re.compile(r"(LOG|LOGGER)\.|print$|re\.(compile|sub|match|search|fullmatch|split)$")


def template(node: ast.expr) -> str | None:
    """The text with a placeholder for each value, or None when it is not a text."""
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) else None
    if isinstance(node, ast.JoinedStr):
        return "".join(
            str(part.value) if isinstance(part, ast.Constant) else "{v}" for part in node.values
        )
    return None


def texts(source: str) -> Iterator[tuple[int, str]]:
    """The texts in a file, without the docstrings, the log, the patterns and what the contracts
    say about their fields."""

    def walk(node: ast.AST) -> Iterator[tuple[int, str]]:
        if isinstance(node, ast.keyword) and node.arg in {"description", "pattern"}:
            return
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            return
        if isinstance(node, ast.Call) and CALLS.match(ast.unparse(node.func)):
            return
        if isinstance(node, ast.JoinedStr | ast.Constant):
            if text := template(node):
                yield node.lineno, text
            return
        for child in ast.iter_child_nodes(node):
            yield from walk(child)

    yield from walk(ast.parse(source))


#: The fields that a page shows, where one word is a text too: ``under="ledigt"``.
SHOWN = {"detail", "label", "message", "note", "reason", "said", "text", "title", "top", "under"}
SHOWN |= {"value"}  # what a deck's dials stand on


def shown(source: str) -> Iterator[tuple[int, str]]:
    """The texts that stand straight in a field a page shows, single words too."""

    def said(node: ast.expr) -> Iterator[tuple[int, str]]:
        if isinstance(node, ast.IfExp):
            yield from said(node.body)
            yield from said(node.orelse)
        elif isinstance(node, ast.BoolOp | ast.Tuple):
            for one in node.values if isinstance(node, ast.BoolOp) else node.elts:
                yield from said(one)
        elif (text := template(node)) and LETTERS.search(PLACEHOLDER.sub("", text)):
            yield node.lineno, text

    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.keyword) and node.arg in SHOWN:
            yield from said(node.value)
        elif isinstance(node, ast.Dict):
            for key, value in zip(node.keys, node.values, strict=True):
                if isinstance(key, ast.Constant) and key.value in SHOWN:
                    yield from said(value)
        elif isinstance(node, ast.Assign):
            names = {n.id for t in node.targets for n in ast.walk(t) if isinstance(n, ast.Name)}
            if names & SHOWN:
                yield from said(node.value)


def shape(text: str) -> str:
    """The text without the names of its values."""
    return PLACEHOLDER.sub("{}", text)


def words(text: str) -> set[str]:
    return {word.lower() for word in LETTERS.findall(PLACEHOLDER.sub(" ", text))}


@cache
def swedish_words() -> frozenset[str]:
    """The words that only the Swedish side of the phrases has."""
    swedish = set().union(*(words(text) for text in TEXTS))
    english = set().union(*(words(text) for text in TEXTS.values()))
    return frozenset(swedish - english - {"till", "as", "is", "id", "html", "span"})


#: Names in the code, addresses, files, SQL and HTML: nothing a person reads as a text of ours.
CODE = re.compile(
    r"[a-z_]+|[A-Z_]+|/.*|(?=.*[-.:/#_])[a-z0-9{}.:/#_-]+"
    r"|\s*(SELECT|INSERT|UPDATE|DELETE|PRAGMA|CREATE) .*|\s*<.*",
    re.DOTALL,
)


def is_swedish(text: str) -> bool:
    if CODE.fullmatch(text) or "%s" in text:
        return False
    return bool(re.search("[åäöÅÄÖ]", text) or words(text) & swedish_words())


LONG = 70


def short(text: str) -> str:
    """The text as engelska_servern.txt has it: a long one, as an AI question, by its start."""
    return repr(text if len(text) <= LONG else f"{text[:LONG]}…")


def known() -> dict[str, set[str]]:
    """The texts that need no phrase, by file: ``path: text`` per line, # for a comment."""
    found: dict[str, set[str]] = {}
    for line in KNOWN.read_text().splitlines():
        if line and not line.startswith("#"):
            path, _, text = line.partition(": ")
            found.setdefault(path, set()).add(text)
    return found


def sources(part: str) -> Iterator[tuple[str, str]]:
    for path in sorted((ROOT / part).rglob("*.py")):
        name = path.relative_to(ROOT).as_posix()
        if "tests" not in path.parts and not OTHERS.search(name):
            yield name, path.read_text()


@pytest.mark.parametrize("part", PARTS)
def test_every_text_has_a_phrase(part: str) -> None:
    phrases = {shape(text) for text in TEXTS}
    others = known()
    missing = [
        f"{name}: {short(text)}  (rad {line})"
        for name, source in sources(part)
        for line, text in [*((n, t) for n, t in texts(source) if is_swedish(t)), *shown(source)]
        if shape(text) not in phrases and short(text) not in others.get(name, ())
    ]
    assert not missing, (
        f"Texter utan engelska: lägg dem i contracts/english/{part}.py, eller i "
        "tests/engelska_servern.txt när de aldrig når en sida.\n" + "\n".join(missing)
    )


def test_the_known_texts_are_still_in_the_source() -> None:
    gone = []
    for name, kept in known().items():
        path = ROOT / name
        there = {short(text) for _, text in texts(path.read_text())} if path.exists() else set()
        gone += [f"{name}: {text}" for text in sorted(kept - there)]
    assert not gone, "Ta bort raderna ur tests/engelska_servern.txt:\n" + "\n".join(gone)


def test_a_text_is_translated_in_one_place_and_one_way() -> None:
    seen: dict[str, str] = {}
    twice = []
    for part, phrases in PARTS.items():
        for text in phrases:
            if shape(text) in seen:
                twice.append(f"{part} och {seen[shape(text)]}: {text!r}")
            seen[shape(text)] = part
    assert not twice, "\n".join(twice)


#: Texts from the server that a page looks for with t(): the whole text, or a part of it.
LOOKED_FOR = {
    "cad": {"Rakt": "Rakt"},
    "tkl": {
        "Tuta": "Tuta",
        "Ring": "Ring",
        "Lokal provbuss": LOCAL_LABEL,
        "är tillbaka": "LocoBuffern är tillbaka. Anslut igen i Koppla in. Inget gammalt kommando "
        "skickas, och ställverket väntar på ny återkoppling.",
        "Ladda upp ritning": "Ladda upp ritning kräver inloggning med TrainMeet ID. Logga in igen.",
    },
    "trafikledning": {
        "Väntar på föregående ankomst": "Väntar på föregående ankomst",
        "På väg": "På väg",
    },
}


@pytest.mark.parametrize("app", LOOKED_FOR)
def test_a_page_finds_the_servers_text_in_both_languages(app: str) -> None:
    lines = (ROOT / "apps" / app / "src" / "engelska.ts").read_text()
    for looked, said in LOOKED_FOR[app].items():
        found = re.search(rf'^  "?{re.escape(looked)}"?: "(.+)",$', lines, re.MULTILINE)
        assert found and looked in said and found[1] in english(said), looked


def test_the_phrases_have_the_same_values_in_both_languages() -> None:
    wrong = [
        text
        for text, english in TEXTS.items()
        if set(PLACEHOLDER.findall(text)) != set(PLACEHOLDER.findall(english))
    ]
    assert not wrong, "\n".join(wrong)


def test_every_reason_has_its_text_in_english() -> None:
    assert set(TEXT_EN) == set(Reason)


def test_the_test_finds_a_text_without_a_phrase() -> None:
    source = (
        'def f(n):\n    """Ett tåg."""\n    LOG.info("Tåget gick")\n    return f"Tåget {n} gick"\n'
    )
    assert list(texts(source)) == [(4, "Tåget {v} gick")]
    assert is_swedish("Tåget {v} gick") and is_swedish("Fel PIN-kod.")
    face = 'face(under="belagt" if occupied else "ledigt", colour="red")'
    assert list(shown(face)) == [(1, "belagt"), (1, "ledigt")]
    assert not is_swedish("/api/tkl/1/panel") and not is_swedish("train_route")
