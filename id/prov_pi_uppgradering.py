"""Provar uppgraderingen av träffens Pi med en trafikledare som redan är inloggad, mot riktiga ID.

    python -m id.prov_pi_uppgradering fore <ID> <mejlfil> <ID:s webbapp> <molnhubb> <Pi> <tillstånd>
    python -m id.prov_pi_uppgradering efter <tillstånd>
    python -m id.prov_pi_uppgradering igen <tillstånd>

Kraven: KONTO-37 och ID8 (en roll som tas bort i ID gäller på Pi:n tills biljetten går ut eller
Pi:n får internet) över en uppgradering. Den föregående revisionen sparade biljetten bara i
webbläsaren, så en session därifrån har ingen biljett på Pi:n att fråga ID med. Provet körs med
riktiga Keycloak och ID:s API, och samma låtsade mejlserver och påhittade konton som
id/prov_pi_biljett.py, vars första del det använder.

fore, med molnhubben och Pi:n på den föregående revisionen:
  1–4. Som i id/prov_pi_biljett.py: Sara blir Trafikledare i ID och loggar in på Pi:n genom
       molnhubben och ID, och får biljetten.

efter, när Pi:n är uppgraderad till den nya revisionen och molnhubben är stoppad, men ID svarar:
  5. Saras öppna sida kör träffen på den uppgraderade Pi:n, utan ny inloggning.
  6. Kim tar bort Saras roll i ID. Pi:n saknar internet, och Sara kör vidare med biljetten.

igen, när molnhubben är startad på den nya revisionen och Pi:n har hört den:
  7. Saras roll är borta på den öppna sidan, utan ny inloggning och utan att sidan laddas om.
  8. Nästa sidladdning visar biljetten: Pi:n frågar ID, som säger nej, och ja när Kim ger
     tillbaka rollen.

Saras öppna sida är kakan för sessionen: Drifts anrop bär inte biljetten, som bara går till
/api/hub. Körs lokalt och av kontrollen "ID:s bild".
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx

from id.prov_inloggning import ProvFel, check
from id.prov_pi_biljett import DRIFT, SESSION, client, fore, info, link_is, unreachable


def open_page(kept: dict[str, Any]) -> httpx.Client:
    """Sara's page, still open from before the upgrade: only the session goes with Drift's calls."""
    return client(kept["pi"], [c for c in kept["sara_pi"] if c["name"] == SESSION])


def runs(page: httpx.Client) -> int:
    return page.get(f"{DRIFT}/clients").status_code


def grant_of(kim: httpx.Client, kept: dict[str, Any]) -> str | None:
    grants = kim.get(f"/api/id/1/meets/{kept['id_meet']}").json()["grants"]
    found = [
        g["id"] for g in grants if g["person"]["id"] == kept["sara"] and g["role"] == "dispatcher"
    ]
    return found[0] if found else None


def efter(state: Path) -> None:
    kept = json.loads(state.read_text(encoding="utf-8"))
    check(unreachable(kept["cloud"] + "/api/hub"), "Molnhubben svarar fortfarande.")
    owner = client(kept["pi"], kept["owner"])
    link_is(owner, up=False)
    # 5. The upgraded Pi keeps Sara's session from the revision before.
    page = open_page(kept)
    check(runs(page) == 200, "Saras öppna sida kör inte träffen efter uppgraderingen.")
    print("5. Pi:n uppgraderad och frånkopplad: Saras öppna sida kör utan ny inloggning: ok")

    # 6. ID takes the role back while the Pi has no internet: the ticket's role holds (KONTO-37).
    kim = client(kept["id_app"], kept["kim_app"])
    grant = grant_of(kim, kept)
    check(grant is not None, "Saras roll finns inte i ID.")
    check(kim.delete(f"/api/id/1/grants/{grant}").status_code == 200, "Rollen togs inte bort.")
    check(runs(page) == 200, "Pi:n utan internet släppte rollen före biljetten (KONTO-37).")
    print("6. Utan internet: rollen borttagen i ID, Sara kör vidare med biljetten (KONTO-37): ok")


def igen(state: Path) -> None:
    kept = json.loads(state.read_text(encoding="utf-8"))
    owner = client(kept["pi"], kept["owner"])
    link_is(owner, up=True)
    # 7. With internet the role is gone on the open page: no new login, no new page (ID8).
    page = open_page(kept)
    check(runs(page) in (401, 403), "Med internet kör Sara fast rollen är borta i ID (ID8).")
    still = info(page)
    check(still["logged_in"] is True, f"Saras inloggning från förut är borta: {still}")
    check(still["may_run"] is False, "Hubbens sidhuvud säger att Sara kör träffen.")
    print("7. Återansluten: Saras roll är borta på den öppna sidan, utan ny inloggning (ID8): ok")

    # 8. The next page load shows the ticket: the Pi asks ID, which says no, then yes again.
    loaded = client(kept["pi"], kept["sara_pi"])
    check(info(loaded)["may_run"] is False, "Sidladdningen gav tillbaka rollen som ID tagit bort.")
    kim = client(kept["id_app"], kept["kim_app"])
    given = kim.post(
        f"/api/id/1/meets/{kept['id_meet']}/grants",
        json={"person": kept["sara"], "role": "dispatcher"},
    )
    check(given.status_code == 200, f"Rollen svarade {given.status_code}: {given.text[:200]}")
    for _ in range(90):
        if info(loaded)["may_run"] is True and runs(loaded) == 200:
            break
        time.sleep(1)
    else:
        raise ProvFel("Rollen som ID gav tillbaka kom aldrig till Pi:n.")
    check(info(loaded)["person"] == "Provare Sara", "Någon annan är inloggad.")
    print("8. Nästa sidladdning: Pi:n frågar ID med biljetten, nej och sedan ja igen: ok")


def main(argv: list[str]) -> int:
    try:
        if argv[1:2] == ["fore"]:
            fore(argv[2], Path(argv[3]), argv[4], argv[5], argv[6], Path(argv[7]), previous=True)
        elif argv[1:2] == ["efter"]:
            efter(Path(argv[2]))
        elif argv[1:2] == ["igen"]:
            igen(Path(argv[2]))
        else:
            print(__doc__)
            return 2
    except ProvFel as error:
        print(f"PROVET STANNADE: {error}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
