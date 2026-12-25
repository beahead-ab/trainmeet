"""Varje webbläsarprov på en PR går genom tillgängligheten (ST13, CAT-201): WCAG 2.2 nivå AA.

Kontrollen är apps/design/e2e/wcag.mjs. Den går igenom sidan varje gång provet sparar en bild."""

import re
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parent.parent / ".github/workflows/tester.yml"
CHECK = "--import ./apps/design/e2e/wcag.mjs"


def test_every_browser_test_checks_accessibility() -> None:
    runs = [
        line.strip()
        for line in WORKFLOW.read_text(encoding="utf-8").splitlines()
        if re.search(r"\bnode\b.*apps/[^ ]+/e2e/", line) and not line.strip().startswith("#")
    ]
    # Kontrollens eget prov startar den själv.
    runs = [line for line in runs if "design/e2e/wcag-prov.mjs" not in line]
    assert len(runs) > 50
    assert [line for line in runs if CHECK not in line] == []


def test_the_check_itself_is_tried() -> None:
    assert "node apps/design/e2e/wcag-prov.mjs" in WORKFLOW.read_text(encoding="utf-8")
