"""A deck's texts in English (ST10), for a page that is shown in English.

A deck in the browser over WebHID shows pictures that the server draws, so their texts are
translated before they are drawn (contracts/language.py). A deck over USB belongs to no page and
stays in Swedish.
"""

from __future__ import annotations

from contracts.language import english, phrases, translated
from contracts.tkl import TklDeckFace, TklDeckStrip, TklDeckView

NO = "  Nej: "
"""Between the clock and the latest no on Neo's info line (SD82)."""
HOLDS = 60
"""The letters an info line and a strip hold (contracts.tkl.FaceText)."""


def face(shown: TklDeckFace) -> TklDeckFace:
    texts = {"text", "top", "under", "small", "label"}
    return shown.model_copy(update=translated(shown.model_dump(include=texts), phrases()))


def _refusal(shown: TklDeckView) -> str:
    """Translate the whole message before cutting it to the width of the display."""
    return english(shown.message) if shown.message else ""


def info(shown: TklDeckView) -> str:
    clock, refused, _ = shown.info.partition(NO)
    return f"{clock}  No: {_refusal(shown)}"[:HOLDS] if refused else english(shown.info)


def strip(shown: TklDeckView) -> tuple[list[TklDeckStrip], str]:
    words = translated({"strip": [part.model_dump() for part in shown.strip]}, phrases())["strip"]
    parts = [part.model_copy(update=w) for part, w in zip(shown.strip, words, strict=True)]
    return parts, _refusal(shown)[:HOLDS] if shown.said else ""


def view(shown: TklDeckView) -> TklDeckView:
    """The whole deck uses the same texts as its individual pictures."""
    parts, said = strip(shown)
    return shown.model_copy(
        update={
            "keys": [face(key) for key in shown.keys],
            "strip": parts,
            "info": info(shown),
            "said": said,
        }
    )


__all__ = ["face", "info", "strip", "view"]
