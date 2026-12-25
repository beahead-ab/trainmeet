"""The parts' texts in English (ST10, contracts/language.py): Swedish text to English text.

One file per part, in the order the code has them. ``{name}`` is a value, named as in the code.
``{n#} train|{n#} trains`` is one or many by the value n. Words are translated the same way
everywhere, as in the apps' engelska.ts.
"""

from contracts.english import cad, contracts, core, drift, hub, integrationer, planering, synk, tkl
from contracts.reasons import TEXT_EN, TEXT_SV

PARTS: dict[str, dict[str, str]] = {
    "contracts": contracts.TEXTS,
    "core": core.TEXTS,
    "drift": drift.TEXTS,
    "hub": hub.TEXTS,
    "planering": planering.TEXTS,
    "synk": synk.TEXTS,
    "integrationer": integrationer.TEXTS,
    "tkl": tkl.TEXTS,
    "cad": cad.TEXTS,
}

_DAYS = ("Mån", "Tis", "Ons", "Tor", "Fre", "Lör", "Sön")

TEXTS: dict[str, str] = {
    **{swedish: english for texts in PARTS.values() for swedish, english in texts.items()},
    **{TEXT_SV[reason]: english for reason, english in TEXT_EN.items()},
    # Mån–Ons: only between days, since two places have the same dash between them.
    **{
        f"{first}–{last}": f"{planering.TEXTS[first]}–{planering.TEXTS[last]}"
        for i, first in enumerate(_DAYS)
        for last in _DAYS[i + 1 :]
    },
}
