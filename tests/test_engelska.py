"""Swedish and English in the web apps (ST10): no Swedish text on a page outside t().

In the apps below the Swedish text is the key, t("Spara"), and engelska.ts has the English, so the
type checker finds a text without English. What the type checker cannot find is a text that never
went through t(); this test looks for Swedish letters in the source outside it.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

#: The apps whose texts are all in both languages; the rest are on their way (#1098).
APPS = ("design", "cad", "tkl")

#: Not texts to translate: the driver's app is called Lokföraren in both languages. The rest is what
#: the source compares with or looks up by: the names the station's file and the server use.
NAMES = ('"LOKFÖRAREN"', '"Lokföraren"', "<b>Lokföraren</b>")
DATA: dict[str, tuple[str, ...]] = {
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
    ),
}

TEXT = r'"(?:[^"\\\n]|\\.)*"'


def outside(source: str, data: tuple[str, ...] = ()) -> list[str]:
    """The lines with Swedish letters that are neither comments, keys of t() nor data."""
    source = re.sub(r"/\*.*?\*/", lambda found: "\n" * found[0].count("\n"), source, flags=re.S)
    source = re.sub(r"(?m)(^|\s)//.*$", "", source)
    source = re.sub(rf"\bt\(\s*{TEXT}", "t(", source)
    for name in (*NAMES, *data):
        source = source.replace(name, "")
    return [line.strip() for line in source.splitlines() if re.search("[åäöÅÄÖ]", line)]


@pytest.mark.parametrize("app", APPS)
def test_every_swedish_text_on_a_page_goes_through_t(app: str) -> None:
    found = {}
    for path in sorted((ROOT / "apps" / app / "src").glob("*.ts*")):
        # The tests' own data, the English texts themselves and the sign's letters (glyphs.ts).
        if ".test." in path.name or path.name.startswith("test"):
            continue
        if path.name in {"engelska.ts", "texter.ts", "glyphs.ts", "sprak.tsx"}:
            continue
        if lines := outside(path.read_text(encoding="utf-8"), DATA.get(app, ())):
            found[path.name] = lines
    assert found == {}


def test_the_search_sees_texts_and_not_comments() -> None:
    assert outside('<p>Hämtar …</p> // på väg\n/* två\nrader på */\n<b>{t("Lägg till")}</b>') == [
        "<p>Hämtar …</p>"
    ]
