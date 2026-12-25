"""A deck's texts in English (ST10), for a page that is shown in English.

A deck in the browser over WebHID shows pictures that the server draws, so their texts are
translated before they are drawn (contracts/language.py). A deck over USB belongs to no page and
stays in Swedish.
"""

from __future__ import annotations

from contracts.language import english, phrases, translated
from contracts.tkl import TklDeckFace, TklDeckView

NO = "  Nej: "
"""Between the clock and the latest no on Neo's info line (SD82)."""
HOLDS = 60
"""The letters an info line and a strip hold (contracts.tkl.FaceText)."""


def face(shown: TklDeckFace) -> TklDeckFace:
    texts = {"text", "top", "under", "small", "label"}
    return shown.model_copy(update=translated(shown.model_dump(include=texts), phrases()))


def view(shown: TklDeckView) -> TklDeckView:
    """The whole deck. The latest no is cut in the view, so it is made from the whole message."""
    no = english(shown.message) if shown.message else ""
    clock, refused, _ = shown.info.partition(NO)
    strip = translated({"strip": [part.model_dump() for part in shown.strip]}, phrases())["strip"]
    return shown.model_copy(
        update={
            "keys": [face(key) for key in shown.keys],
            "strip": [
                part.model_copy(update=said) for part, said in zip(shown.strip, strip, strict=True)
            ],
            "info": f"{clock}  No: {no}"[:HOLDS] if refused else english(shown.info),
            "said": no[:HOLDS] if shown.said else "",
        }
    )


__all__ = ["face", "view"]
