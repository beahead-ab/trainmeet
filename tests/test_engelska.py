"""Swedish and English in the web apps (ST10): no Swedish text on a page outside t().

In the apps below the Swedish text is the key, t("Spara"), and engelska.ts has the English, so the
type checker finds a text without English. What the type checker cannot find is a text that never
went through t(); this test looks for Swedish letters in the source outside it, and for words that
only the Swedish texts use.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

#: The apps whose texts are in both languages. Lokföraren and TMBox have texts of their own.
APPS = ("design", "cad", "tkl", "hubben", "planering", "skarmar", "trafikledning")

#: Not texts to translate: the driver's app is called Lokföraren in both languages. The rest is what
#: the source compares with or looks up by: the names the station's file and the server use.
NAMES = ('"LOKFÖRAREN"', '"Lokföraren"', "<b>Lokföraren</b>")
DATA: dict[str, tuple[str, ...]] = {
    "cad": ('part.label === "Rakt"',),
    "tkl": (
        "`Fält ${i + 1}`",
        "`Spår ${track.id}`",
        "`Spår ${track}`",
        "`Spår ${name}`",
        '"är tillbaka"',
        'å: "a", ä: "a", ö: "o", Å: "A", Ä: "A", Ö: "O"',
        'station_tracks: ["Spår 1", "Spår 2"]',
        'facing === "east" ? "ö" : "v"',
        '"1Ö"',
        '"Lokal provbuss"',
        'face.text === "Tuta"',
        'kind === "Ank"',
        'kind: "Ank" | "Avg"',
        'arriving ? "Ank" : "Avg"',
    ),
    "hubben": (
        # The tabs and the places' kinds are named in Swedish; tabLabel and KIND_ENGLISH follow.
        *(f'["{tab}", ' for tab in ("Klienter", "Logg", "Förare", "Träffar", "Bana", "Graf")),
        *(f'["{tab}", ' for tab in ("Versioner", "Förarna", "Klockan")),
        'remote: "fjärrstyrd"',
        'shadow_yard: "skuggbangård"',
        'halt: "hållplats"',
        '"direkt" : "begärd"',
        'wed: "ons", thu: "tor", fri: "fre", sat: "lör", sun: "sön"',
        'mon: "mån"',
        'Träffar: "Meets", Data: "Data", Bana: "Layout", Graf: "Graph", Versioner: "Versions"',
        'Förarna: "For drivers", Klockan: "Clock", Nu: "Now", Klienter: "Clients", Logg: "Log", '
        'Förare: "Drivers"',
        "`${stations} driftplatser och ${sections} sträckor`",
    ),
    # Two of the planner's messages that the page says in its own words.
    "planering": (
        '"1 fråga från importen är obesvarade."',
        '"1 uppgift är osäkra, inte bekräftade."',
    ),
    # The window's title, which the Pi's window manager looks for.
    "skarmar": ("`Pi:ns skärm ${output}`",),
    "trafikledning": (
        "Spärrad",
        "Följer",
        'new Set(["Väntar på föregående ankomst", "På väg"])',
    ),
}
#: Pages with both languages side by side in the file, chosen by the meet's or the page's language.
BOTH = {
    "hubben": {"bantext.ts", "happenings.ts"},
    "planering": {"Forarna.tsx", "Klockan.tsx", "Originals.tsx"},
    "trafikledning": {"Deltagare.tsx", "Forare.tsx", "Tidtabell.tsx"},
}

#: The made-up stations that TKL's tests start from.
STATIONS = {"provby.ts", "ritaprov.ts"}

TEXT = r'"(?:[^"\\\n]|\\.)*"'
#: A text in both languages where it stands: en ? "Track layout" : "Banöversikt".
ONE = rf"(?:{TEXT}|`[^`\n]*`|\{{[^{{}}\n]*\}})"
PAIR = re.compile(
    rf'(?:\ben|(?:\blanguage|\bLANGUAGE|LANGUAGE\)) === "en") \? \(?{ONE}\)? : \(?{ONE}\)?'
)
#: A text on a page: a string or what stands between two tags, with a capital first.
WRITTEN = re.compile(r'"([A-ZÅÄÖ][^"\n]*)"|`([A-ZÅÄÖ][^`\n]*)`|>\s*([A-ZÅÄÖ][^<>{}\n]*)[<{]')


def _words(text: str) -> set[str]:
    return set(re.findall(r"[a-zåäö]{3,}", re.sub(r"\$?\{[^}]*\}", " ", text).lower()))


def swedish_words() -> set[str]:
    """The words in the Swedish texts of all the apps that no English text has: inte, svarar."""
    swedish: set[str] = set()
    english: set[str] = set()
    for path in ROOT.glob("apps/*/src/engelska.ts"):
        source = path.read_text(encoding="utf-8")
        for key, value in re.findall(rf"(?m)^\s*({TEXT}|\w+):\s*({TEXT})", source):
            swedish |= _words(key)
            english |= _words(value)
    return swedish - english


def outside(
    source: str, data: tuple[str, ...] = (), swedish: frozenset[str] = frozenset()
) -> list[str]:
    """The lines with Swedish letters or words that are neither comments, keys of t() nor data."""
    source = re.sub(r"/\*.*?\*/", lambda found: "\n" * found[0].count("\n"), source, flags=re.S)
    source = re.sub(r"(?m)(^|\s)//.*$", "", source)
    source = re.sub(rf"\bt\(\s*{TEXT}", "t(", source)
    source = PAIR.sub("", source)
    for name in (*NAMES, *data):
        source = source.replace(name, "")
    return [
        line.strip()
        for line in source.splitlines()
        if re.search("[åäöÅÄÖ]", line)
        or any(_words("".join(found)) & swedish for found in WRITTEN.findall(line))
    ]


@pytest.mark.parametrize("app", APPS)
def test_every_swedish_text_on_a_page_goes_through_t(app: str) -> None:
    found = {}
    swedish = frozenset(swedish_words())
    for path in sorted((ROOT / "apps" / app / "src").glob("*.ts*")):
        # The tests' own data, the English texts themselves and the sign's letters (glyphs.ts).
        if ".test." in path.name or path.name.startswith("test"):
            continue
        if path.name in {"engelska.ts", "texter.ts", "glyphs.ts", "sprak.tsx", *STATIONS}:
            continue
        if path.name in BOTH.get(app, set()):
            continue
        if lines := outside(path.read_text(encoding="utf-8"), DATA.get(app, ()), swedish):
            found[path.name] = lines
    assert found == {}


def test_the_search_sees_texts_and_not_comments() -> None:
    assert outside('<p>Hämtar …</p> // på väg\n/* två\nrader på */\n<b>{t("Lägg till")}</b>') == [
        "<p>Hämtar …</p>"
    ]


def test_the_search_sees_swedish_words_without_the_letters() -> None:
    swedish = frozenset({"svarar", "inte", "knapp"})
    assert outside('error ?? "TKL svarar inte."\nclassName="tm-knapp primar"', (), swedish) == [
        'error ?? "TKL svarar inte."'
    ]
    assert {"inte", "och"} <= swedish_words()
