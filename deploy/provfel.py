"""Name failing Python tests in the Actions summary without copying their data."""

from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def failed(path: Path) -> list[str]:
    try:
        data = ET.parse(path)
    except (OSError, ET.ParseError):
        return []
    names: dict[str, None] = {}
    for case in data.iter("testcase"):
        if case.find("failure") is None and case.find("error") is None:
            continue
        # Parameters, failure text, file paths and workflow commands must stay out.
        # Collection errors can have an empty classname and only a module name.
        name = case.get("name", "").partition("[")[0]
        module = case.get("classname", "")
        if not name.startswith("test_") or not name.isidentifier():
            continue
        if module and not all(word.isidentifier() for word in module.split(".")):
            continue
        names[f"{module}.{name}" if module else name] = None
    return list(names)


def report(path: Path) -> None:
    names = failed(path)
    # At most ten errors per Actions step.
    for name in names[:9]:
        print(f"::error title=Pythonprov::{name}")
    if len(names) > 9:
        print(f"::error title=Pythonprov::Ytterligare {len(names) - 9} prov i loggen.")
    if not names:
        print("::error title=Pythonprov::Se steget Testerna i loggen.")


if __name__ == "__main__":
    report(Path(sys.argv[1]))
