"""Provar biljetten för inloggning på träffens Pi utan internet, mot riktiga ID (#78).

    python -m id.prov_pi_biljett fore <ID> <mejlfil> <ID:s webbapp> <molnhubb> <Pi> <tillstånd>
    python -m id.prov_pi_biljett bort <tillstånd>
    python -m id.prov_pi_biljett utan <tillstånd>
    python -m id.prov_pi_biljett igen <tillstånd>
    python -m id.prov_pi_biljett kontot <tillstånd>
    python -m id.prov_pi_biljett utestangd <tillstånd>

Kraven: KONTO-11 (logga in på Pi:n utan internet), KONTO-37 och ID8 (biljetten i 30 dagar, och en
roll som tas bort i ID gäller på Pi:n tills biljetten går ut eller Pi:n får internet), KONTO-19 och
H56 (engångskoden, sex siffror, en gång, 15 minuter), KONTO-27 (Hubben loggar in med ID) och
KONTO-31 (ett borttaget konto, också när Pi:n saknade internet när det togs bort, #345). Hubben
är riktig på båda sidor: en molnhubb som är ID:s klient hub och en Pi som följer den. ID är riktiga
Keycloak med tillägget för koden till e-posten och ID:s eget API, som skriver under biljetten.
Mejlen läses ur filen som den låtsade mejlservern (id/postlada.py) skriver; inget skickas på
riktigt, och alla konton är påhittade.

fore, med internet:
  1. Kim gör en klubb och en träff i ID:s webbapp, bjuder in Sara med mejl, och Sara svarar ja och
     blir Trafikledare på träffen.
  2. Kim loggar in i molnhubben med samma inloggning i ID, gör hubbens träff ur träffen i ID,
     lägger in Värnamos planeringsfil, publicerar och ger en kod för Pi:n.
  3. Pi:n startas första gången med PIN, kopplas med koden, hämtar versionen och startar träffen.
  4. Sara loggar in med TrainMeet ID på Pi:n, genom molnhubben och ID, och får en biljett.

bort, när molnhubben är stoppad och Pi:n alltså saknar internet, men ID svarar:
  5. Kim tar bort Saras roll i ID. Pi:n kan inte veta det, och Sara kör träffen med biljetten.

utan, när också ID:s API och Keycloak är stoppade:
  6. Sara loggar in igen på Pi:n med bara biljetten och kör träffen.
  7. Sara släpper in en ny person med en engångskod, som gäller en gång.
  8. En biljett med ändrad underskrift släpper inte in någon.

igen, när allt är startat igen och Pi:n har hört molnhubben:
  9. Pi:n frågar ID genom molnhubben, och Saras roll är borta utan ny inloggning (ID8).
 10. Logga ut glömmer biljetten, och en ny inloggning med internet ger en biljett utan rollen.

kontot, när molnhubben är stoppad igen och Pi:n saknar internet, men ID svarar:
 11. Sara tar bort sitt konto i ID:s webbapp. Pi:n kan inte veta det, och Sara är kvar där.

utestangd, när molnhubben är startad igen och Pi:n har hört den:
 12. Pi:n har frågat ID genom molnhubben innan den säger att den har kontakt: Sara är utloggad utan
     att någon sida har frågat, och biljetten släpper inte in Sara igen.

Tillståndet (adresserna och kakorna) sparas mellan delarna i tillståndsfilen. Körs lokalt och av
kontrollen "ID:s bild".
"""

from __future__ import annotations

import base64
import json
import secrets
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from id.prov_inloggning import (
    Browser,
    Login,
    ProvFel,
    check,
    code_from,
    log_in_to_app,
    mail_count,
)

PIN = "482915"
VARNAMO = (
    Path(__file__).resolve().parents[1] / "integrationer" / "tests" / "fixtures" / "varnamo.json.gz"
)
PLAN = "/api/planering/1"
DRIFT = "/api/drift/1"
TICKET = "trainmeet_ticket"
SESSION = "trainmeet_session"
THIRTY_DAYS = 30 * 86400


def origin(url: str) -> str:
    parts = urlparse(url)
    return f"{parts.scheme}://{parts.netloc}"


class Webbläsare:
    """One browser across ID, the cloud hub and the Pi: each site has its own cookie jar, and
    ID's cookies are kept as Login.keep keeps them (Secure, over http in the test)."""

    def __init__(self, base: str, sites: list[str]) -> None:
        self.id = Login(base, sites[0])
        self.sites = {
            origin(site): httpx.Client(base_url=origin(site), follow_redirects=False, timeout=20)
            for site in sites
        }

    def site(self, url: str) -> httpx.Client:
        return self.sites[origin(url)]

    def open(self, url: str, at: str) -> httpx.Response:
        """Opens a path at a site, or a full address, and follows every redirect between the
        sites and ID. Returns the last answer and leaves the last site in self.last."""
        address = url if "://" in url else origin(at) + url
        for _ in range(15):
            here = origin(address)
            if here in self.sites:
                parts = urlparse(address)
                path = parts.path + ("?" + parts.query if parts.query else "")
                answer = self.sites[here].get(path)
            else:
                answer = self.id.keep(self.id.client.get(address))
            self.last = here
            if answer.status_code not in (301, 302, 303, 307):
                return answer
            target = answer.headers["location"]
            address = target if "://" in target else here + target
        raise ProvFel("För många omdirigeringar.")


def jar(client: httpx.Client) -> list[dict[str, str]]:
    return [
        {"name": c.name, "value": c.value or "", "domain": c.domain, "path": c.path}
        for c in client.cookies.jar
    ]


def unjar(client: httpx.Client, cookies: list[dict[str, str]]) -> None:
    for c in cookies:
        client.cookies.set(c["name"], c["value"], domain=c["domain"], path=c["path"])


def claims_of(ticket: str) -> dict[str, Any]:
    payload = ticket.split(".")[1]
    found: dict[str, Any] = json.loads(
        base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
    )
    return found


def cookie(client: httpx.Client, name: str) -> str | None:
    for c in client.cookies.jar:
        if c.name == name:
            return c.value
    return None


def info(client: httpx.Client) -> dict[str, Any]:
    answer: dict[str, Any] = client.get("/api/hub").json()
    return answer


def wait_for_version(pi: httpx.Client, meet: str) -> None:
    for _ in range(60):
        versions = pi.get(f"{PLAN}/meets/{meet}/versions")
        if versions.status_code == 200 and versions.json():
            return
        time.sleep(0.5)
    raise ProvFel("Pi:n hämtade aldrig versionen från molnhubben.")


def fore(
    base: str, mails: Path, id_app: str, cloud: str, pi: str, state: Path, *, previous: bool = False
) -> None:
    # 1. Kim gör klubben och träffen i ID; Sara blir medlem och Trafikledare.
    kim = Browser(base, id_app, "/api/id/1/session")
    kim_address = f"prov-{secrets.token_hex(4)}@example.com"
    log_in_to_app(kim, mails, kim_address, "Provare Kim", "/api/id/1/login?next=%2Fklubbar")
    club = kim.app.post("/api/id/1/clubs", json={"name": "Piklubben"}).json()["id"]
    autumn = {"name": "Piträffen", "starts_on": "2026-12-05", "ends_on": "2026-12-06"}
    made = kim.app.post(f"/api/id/1/clubs/{club}/meets", json=autumn)
    check(made.status_code == 201, f"Träffen i ID svarade {made.status_code}.")
    id_meet = str(made.json()["id"])
    sara_address = f"prov-{secrets.token_hex(4)}@example.com"
    invited = kim.app.post(f"/api/id/1/clubs/{club}/invitations", json={"email": sara_address})
    check(invited.status_code == 201, f"Inbjudan svarade {invited.status_code}.")
    sara_id_app = Browser(base, id_app, "/api/id/1/session")
    log_in_to_app(sara_id_app, mails, sara_address, "Provare Sara", "/api/id/1/login")
    waiting = sara_id_app.app.get("/api/id/1/invitations").json()
    check([w["title"] for w in waiting] == ["Piklubben"], f"Inbjudan syns inte: {waiting}")
    sara_id_app.app.post(f"/api/id/1/invitations/{waiting[0]['id']}/answer", json={"accept": True})
    sara = str(sara_id_app.session()["account"]["id"])  # type: ignore[index]
    given = kim.app.post(
        f"/api/id/1/meets/{id_meet}/grants", json={"person": sara, "role": "dispatcher"}
    )
    check(given.status_code == 200, f"Rollen svarade {given.status_code}: {given.text[:200]}")
    print("1. Klubben och träffen i ID, Sara medlem och Trafikledare: ok")

    # 2. Kim i molnhubben: hubbens träff ur ID, Värnamo, en version och en kod för Pi:n.
    in_cloud = Browser(base, cloud, "/api/hub")
    in_cloud.id = kim.id
    in_cloud.open("/api/hub/id/login?next=%2Fplanering")
    check(in_cloud.session()["person"] == "Provare Kim", "Kim kom inte in i molnhubben.")
    created = in_cloud.app.post(
        f"{PLAN}/meets", json={"name": "Piträffen", "first_date": "2026-12-05", "id_meet": id_meet}
    )
    check(created.status_code == 201, f"Träffen i molnhubben svarade {created.status_code}.")
    meet = str(created.json()["meet"]["id"])
    source = in_cloud.app.post(
        f"{PLAN}/meets/{meet}/sources",
        params={"name": "Värnamo.json.gz"},
        content=VARNAMO.read_bytes(),
        headers={"Content-Type": "application/octet-stream"},
    )
    check(source.status_code == 201, f"Planeringsfilen svarade {source.status_code}.")
    # Only the upgrade rehearsal starts both hubs on the base commit.
    # An older preview can lack the review. Do not retry a refused apply.
    preview = source.json()
    check(previous or "review" in preview, "Hubben saknar granskningen av underlaget.")
    applied = in_cloud.app.post(
        f"{PLAN}/meets/{meet}/sources/{preview['source']['id']}/apply",
        json=preview.get("review"),
    )
    check(applied.status_code == 200, f"Att ta in filen svarade {applied.status_code}.")
    published = in_cloud.app.post(
        f"{PLAN}/meets/{meet}/versions", json={"revision": applied.json()["revision"]}
    )
    check(published.status_code == 201, f"Publicera svarade {published.status_code}.")
    link_code = in_cloud.app.post(f"/api/sync/1/meets/{meet}/code")
    check(link_code.status_code == 201, f"Koden för Pi:n svarade {link_code.status_code}.")
    print("2. Molnhubben: träffen ur ID, Värnamo publicerad, kod för Pi:n: ok")

    # 3. Pi:n: första start med PIN, kopplad med koden, versionen hämtad och träffen startad.
    owner = httpx.Client(base_url=origin(pi), follow_redirects=False, timeout=20)
    check(
        owner.post("/api/hub/setup", json={"name": "Pi:n hemma", "pin": PIN}).status_code == 201,
        "Pi:ns första start gick inte.",
    )
    check(info(owner)["id_login"] is False, "Pi:n har inloggning med ID utan molnhubb.")
    linked = owner.post(
        "/api/hub/cloud", json={"address": origin(cloud), "code": link_code.json()["code"]}
    )
    check(linked.status_code == 200, f"Kopplingen svarade {linked.status_code}: {linked.text}")
    wait_for_version(owner, meet)
    started = owner.post(f"{DRIFT}/start", json={"meet": meet, "version": 1})
    check(started.status_code == 201, f"Träffen startade inte på Pi:n: {started.text[:200]}")
    check(info(owner)["id_login"] is True, "Pi:n erbjuder inte inloggning med ID.")
    print("3. Pi:n kopplad till molnhubben, versionen hämtad och träffen startad: ok")

    # 4. Sara loggar in med ID på Pi:n, genom molnhubben, och får biljetten (KONTO-11).
    browser = Webbläsare(base, [pi, cloud])
    browser.id = sara_id_app.id
    seen = mail_count(mails)
    landed = browser.open("/api/hub/id/login", pi)
    check(browser.last == origin(pi), f"Inloggningen slutade inte på Pi:n utan {browser.last}.")
    check(landed.status_code == 200, f"Pi:n svarade {landed.status_code} efter inloggningen.")
    check(mail_count(mails) == seen, "En ny kod skickades fast Sara redan var inloggad i ID.")
    on_pi = browser.site(pi)
    now = info(on_pi)
    check(now["logged_in"] is True and now["person"] == "Provare Sara", f"Inte inloggad: {now}")
    check(now["admin"] is False, "Inloggad med biljett blev Pi:ns administratör.")
    check(now["may_run"] is True, "Trafikledaren ur biljetten kör inte träffen på Pi:n.")
    ticket = cookie(on_pi, TICKET)
    check(ticket is not None, "Webbläsaren fick ingen biljett.")
    assert ticket is not None
    claims = claims_of(ticket)
    hub_id = str(claims["aud"]).removeprefix("trainmeet-hub:")
    check(claims["exp"] - claims["iat"] == THIRTY_DAYS, "Biljetten gäller inte i 30 dagar.")
    check(claims["typ"] == "trainmeet-pi-ticket", "Det är ingen biljett för Pi:n.")
    check(claims["roles"] == {id_meet: ["dispatcher"]}, f"Rollerna i biljetten: {claims['roles']}")
    check("@" not in json.dumps(claims), "Biljetten bär en e-postadress.")
    check(owner.get(f"{DRIFT}/let-in").status_code == 200, "Pi:ns administratör ser inte listan.")
    print(f"4. Sara inloggad på Pi:n med biljett i 30 dagar för Pi:n {hub_id[:8]}…: ok")

    state.write_text(
        json.dumps(
            {
                "base": base,
                "mails": str(mails),
                "id_app": id_app,
                "cloud": cloud,
                "pi": pi,
                "meet": meet,
                "id_meet": id_meet,
                "sara": sara,
                "sara_address": sara_address,
                "sara_pi": jar(on_pi),
                "sara_id": jar(sara_id_app.id.client),
                "sara_app": jar(sara_id_app.app),
                "kim_app": jar(kim.app),
                "owner": jar(owner),
            }
        ),
        encoding="utf-8",
    )


def unreachable(url: str) -> bool:
    try:
        httpx.get(url, timeout=3)
    except httpx.HTTPError:
        return True
    return False


def client(url: str, cookies: list[dict[str, str]] | None = None) -> httpx.Client:
    made = httpx.Client(base_url=origin(url), follow_redirects=False, timeout=20)
    unjar(made, cookies or [])
    return made


def link_is(owner: httpx.Client, up: bool) -> None:
    """Waits until the Pi has heard from its cloud hub (up), or noticed that it does not answer."""
    for _ in range(120):
        [seen] = owner.get("/api/hub/cloud").json()
        if (seen["problem"] is None) == up:
            return
        time.sleep(1)
    raise ProvFel("Pi:n märkte aldrig att molnhubben " + ("svarar." if up else "är borta."))


def bort(state: Path) -> None:
    """5. The Pi without internet, ID still up: the role taken back in ID holds on the Pi."""
    kept = json.loads(state.read_text(encoding="utf-8"))
    check(unreachable(kept["cloud"] + "/api/hub"), "Molnhubben svarar fortfarande.")
    owner = client(kept["pi"], kept["owner"])
    link_is(owner, up=False)
    kim = client(kept["id_app"], kept["kim_app"])
    grants = kim.get(f"/api/id/1/meets/{kept['id_meet']}").json()["grants"]
    [grant] = [
        g["id"] for g in grants if g["person"]["id"] == kept["sara"] and g["role"] == "dispatcher"
    ]
    check(kim.delete(f"/api/id/1/grants/{grant}").status_code == 200, "Rollen togs inte bort.")
    on_pi = client(kept["pi"], kept["sara_pi"])
    check(info(on_pi)["may_run"] is True, "Pi:n utan internet släppte rollen före biljetten.")
    print("5. Utan internet på Pi:n: rollen borttagen i ID, Sara kör med biljetten (KONTO-37): ok")


def utan(state: Path) -> None:
    kept = json.loads(state.read_text(encoding="utf-8"))
    check(unreachable(kept["cloud"] + "/api/hub"), "Molnhubben svarar fortfarande.")
    check(unreachable(kept["base"] + "/realms/trainmeet"), "ID svarar fortfarande.")
    # 6. Logga in igen, from a browser with only the ticket (KONTO-11, KONTO-37).
    on_pi = client(kept["pi"], [c for c in kept["sara_pi"] if c["name"] == TICKET])
    before = info(on_pi)
    check(before["logged_in"] is False, "Inloggad före Logga in igen.")
    check(before["ticket_name"] == "Provare Sara", f"Pi:n erbjuder inte Logga in igen: {before}")
    again = on_pi.post("/api/hub/id/again")
    check(again.status_code == 200, f"Logga in igen svarade {again.status_code}: {again.text}")
    now = info(on_pi)
    check(now["logged_in"] is True and now["person"] == "Provare Sara", f"Inte inloggad: {now}")
    check(now["may_run"] is True, "Utan internet kör Sara inte träffen.")
    check(now["admin"] is False, "Biljetten gav Pi:ns inställningar.")
    check(on_pi.get("/api/hub/cloud").status_code in (401, 403), "Biljetten nådde molnet.")
    print("6. Utan internet: Logga in igen med biljetten, och Sara kör träffen: ok")

    # 7. Engångskoden (H56, KONTO-19): sex siffror, en gång, i 15 minuter.
    given = on_pi.post(f"{DRIFT}/codes", json={"name": "Station Sjövik"})
    check(given.status_code == 201, f"Ge en kod svarade {given.status_code}: {given.text}")
    code = given.json()["code"]
    check(len(code) == 6 and code.isdigit(), "Koden är inte sex siffror.")
    left = datetime.fromisoformat(given.json()["expires"]) - datetime.now(UTC)
    check(14 * 60 < left.total_seconds() <= 15 * 60, f"Koden gäller inte i 15 minuter: {left}.")
    guest = client(kept["pi"])
    check(guest.post("/api/hub/login/code", json={"code": code}).status_code == 200, "Nekad.")
    seen = info(guest)
    check(seen["meet_role"] == "dispatcher" and seen["may_run"] is True, f"Insläppt: {seen}")
    other = client(kept["pi"])
    check(
        other.post("/api/hub/login/code", json={"code": code}).status_code == 401,
        "Samma kod gällde två gånger.",
    )
    print("7. Utan internet: engångskoden släpper in en gång: ok")

    # 8. En ändrad biljett släpper inte in.
    ticket = cookie(on_pi, TICKET)
    assert ticket is not None
    head, body, signature = ticket.split(".")
    forged = client(kept["pi"])
    forged.cookies.set(TICKET, f"{head}.{body}.{signature[::-1]}", path="/api/hub")
    check(forged.post("/api/hub/id/again").status_code == 401, "En ändrad biljett släppte in.")
    print("8. Utan internet: en ändrad biljett nekas: ok")
    kept["sara_pi"] = jar(on_pi)
    state.write_text(json.dumps(kept), encoding="utf-8")


def igen(state: Path) -> None:
    kept = json.loads(state.read_text(encoding="utf-8"))
    owner = client(kept["pi"], kept["owner"])
    link_is(owner, up=True)
    # 9. With internet the Pi asks ID through the cloud: the role is gone, without a new login.
    on_pi = client(kept["pi"], kept["sara_pi"])
    now = info(on_pi)
    check(now["logged_in"] is True, f"Saras inloggning från del 6 är borta: {now}")
    check(now["may_run"] is False, "Med internet kör Sara träffen fast rollen är borta i ID (ID8).")
    check(on_pi.get(f"{DRIFT}/clients").status_code in (401, 403), "Drift släppte in Sara.")
    print("9. Med internet igen: Saras roll är borta på Pi:n utan ny inloggning (ID8): ok")

    # 10. Logga ut glömmer biljetten; en ny inloggning med internet ger en biljett utan rollen.
    check(on_pi.post("/api/hub/logout").status_code == 200, "Logga ut gick inte.")
    unjar(on_pi, [])
    check(on_pi.post("/api/hub/id/again").status_code == 401, "Biljetten fanns kvar.")
    mails = Path(kept["mails"])
    browser = Webbläsare(kept["base"], [kept["pi"], kept["cloud"]])
    unjar(browser.id.client, kept["sara_id"])
    seen = mail_count(mails)
    page = browser.open("/api/hub/id/login", kept["pi"])
    if browser.last != origin(kept["pi"]):
        # Keycloak kept no session over the restart: the code to the e-mail, as anyone.
        check("Skicka en kod" in page.text, "ID:s sida kom inte.")
        sent = browser.id.post(page.text, {"email": kept["sara_address"], "send": "1"})
        code, seen = code_from(mails, kept["sara_address"], seen)
        back = browser.id.post(sent.text, {"code": code})
        check(back.status_code == 302, f"ID skickade inte tillbaka: {back.status_code}.")
        browser.open(back.headers["location"], kept["pi"])
        check(browser.last == origin(kept["pi"]), "Inloggningen slutade inte på Pi:n.")
    fresh = info(browser.site(kept["pi"]))
    check(fresh["logged_in"] is True and fresh["person"] == "Provare Sara", f"{fresh}")
    claims = claims_of(cookie(browser.site(kept["pi"]), TICKET) or "")
    check(claims["roles"] == {kept["id_meet"]: []}, f"Rollerna i nya biljetten: {claims['roles']}")
    check(fresh["may_run"] is False, "Den nya biljetten ger rollen.")
    print("10. Logga ut glömmer biljetten, och nya biljetten har inte rollen: ok")
    kept["sara_pi"] = jar(browser.site(kept["pi"]))
    state.write_text(json.dumps(kept), encoding="utf-8")


def kontot(state: Path) -> None:
    """11. The Pi without internet again, ID still up: the account is removed."""
    kept = json.loads(state.read_text(encoding="utf-8"))
    check(unreachable(kept["cloud"] + "/api/hub"), "Molnhubben svarar fortfarande.")
    link_is(client(kept["pi"], kept["owner"]), up=False)
    in_id = client(kept["id_app"], kept["sara_app"])
    gone = in_id.post("/api/id/1/account/remove", json={"confirm": True})
    check(gone.status_code == 200, f"Borttagningen svarade {gone.status_code}: {gone.text[:200]}")
    check(info(client(kept["pi"], kept["sara_pi"]))["logged_in"] is True, "Pi:n gissade.")
    print("11. Utan internet på Pi:n: Saras konto borttaget i ID, och Pi:n kan inte veta det: ok")


def utestangd(state: Path) -> None:
    """12. Contact again: the Pi has asked before it says so, and no page has asked anything."""
    kept = json.loads(state.read_text(encoding="utf-8"))
    link_is(client(kept["pi"], kept["owner"]), up=True)
    on_pi = client(kept["pi"], kept["sara_pi"])
    now = info(on_pi)
    check(now["logged_in"] is False, f"Sara är kvar på Pi:n fast kontot är borta: {now}")
    check(now["ticket_name"] is None, "Pi:n erbjuder Logga in igen för ett borttaget konto.")
    ticket = cookie(on_pi, TICKET)
    check(ticket is not None, "Webbläsaren har ingen biljett att prova med.")
    again = on_pi.post("/api/hub/id/again")
    check(again.status_code == 401, f"Biljetten släppte in ett borttaget konto: {again.text}")
    print("12. Med internet igen: Sara är utloggad, och biljetten gäller inte (KONTO-31): ok")


def main(argv: list[str]) -> int:
    try:
        if argv[1:2] == ["fore"]:
            fore(argv[2], Path(argv[3]), argv[4], argv[5], argv[6], Path(argv[7]))
        elif argv[1:2] == ["bort"]:
            bort(Path(argv[2]))
        elif argv[1:2] == ["utan"]:
            utan(Path(argv[2]))
        elif argv[1:2] == ["igen"]:
            igen(Path(argv[2]))
        elif argv[1:2] == ["kontot"]:
            kontot(Path(argv[2]))
        elif argv[1:2] == ["utestangd"]:
            utestangd(Path(argv[2]))
        else:
            print(__doc__)
            return 2
    except ProvFel as error:
        print(f"PROVET STANNADE: {error}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
