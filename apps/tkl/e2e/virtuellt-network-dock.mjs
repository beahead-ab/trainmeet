// Webbläsarprovet för ett Stream Deck genom Network Dock (SD57), utan hårdvara: en lokal TKL och
// ett virtuellt Network Dock som talar dockans eget protokoll (tkl/deck/virtuell_dock.py). TKL
// hittar dockan, kopplar in XL:et och binder det i Studio › Deck som ett deck över USB. Bilderna
// jämförs i pytest (tkl/tests/test_deck_network.py), där dockan vänder JPEG:en rätt. Det här
// provet är vägen en person ser.
//
//   PROV_TKL=http://127.0.0.1:8099 PROV_TKL2=http://127.0.0.1:8100 PROV_DOCK=http://127.0.0.1:8791 \
//     CHROME_PATH=/usr/bin/google-chrome \
//     node --import ./apps/design/e2e/wcag.mjs apps/tkl/e2e/virtuellt-network-dock.mjs
//
// PROV_TKL är en lokal TKL med TKL_NETWORK_DOCK pekande på dockan. PROV_DOCK är dockans provsida.
// Provet:
//
// 1. Studio › Deck visar XL:et som inkopplat genom Network Dock, på sitt serienummer, och som
//    Inte provad (SD35, SD57, SD58). Dockan har fått alla 32 knapparna.
// 2. Ett tryck på dockans XL lägger en tågväg i Platser: Öst 2, sedan 2, lägger 52 → 62 (SD66).
// 3. Ljusstyrkan från Studio › Deck når XL:et (SD46).
// 4. Dras decket ur dockan släpper TKL det. Sätts det i igen binds det på nytt, utan att någon
//    trycker Anslut.
// 5. En TKL i taget (#359): en andra TKL (PROV_TKL2) på samma nät ser samma docka men får inte
//    decket. Studio › Deck säger att Åsen använder det. Ta över flyttar det dit: Åsen har släppt
//    det och säger vem som har det, och ett tryck lägger tågvägen bara i den nya stationen.
//
// Det som inte går att prova här är hur texten läses på ett riktigt deck och hur knapparna känns.
// Det står som Inte provad tills ett riktigt deck i en docka är provat (SD58).
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const TKL = (process.env.PROV_TKL ?? "http://127.0.0.1:8099").replace(/\/+$/, "");
const TKL2 = (process.env.PROV_TKL2 ?? "http://127.0.0.1:8100").replace(/\/+$/, "");
const DOCK = (process.env.PROV_DOCK ?? "http://127.0.0.1:8791").replace(/\/+$/, "");
const PIN = process.env.PROV_TKL_PIN ?? "4711";
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";
const SERIAL = "VIRTUELLT-DOCK";
const api = (tkl) => `${tkl}/api/tkl/1`;

class ProvFel extends Error {}

function check(condition, message) {
  if (!condition) throw new ProvFel(message);
}

let shot = 0;
async function screenshot(page, name) {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: join(SHOTS, `${String(shot).padStart(2, "0")}-${name}.png`), fullPage: true });
}

async function until(test, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await test();
    if (got) return got;
    if (Date.now() > end) throw new ProvFel(what);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function dock(path, body) {
  const answer = await fetch(`${DOCK}${path}`, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  check(answer.ok, `Dockan svarade ${answer.status} på ${path}.`);
  return answer.json();
}

async function firstStart(page, tkl, name) {
  await page.goto(`${tkl}/`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  if (await page.getByText("Första start · tre rutor").isVisible()) {
    await page.getByLabel("Namn", { exact: true }).fill(name);
    await page.getByLabel("Kort namn").fill(name.toLowerCase().replace("å", "a"));
    await page.getByLabel("Välj PIN").fill(PIN);
    await page.getByLabel("Skriv den igen").fill(PIN);
    await page.getByRole("button", { name: "Lås med PIN och starta" }).click();
  } else if (await page.getByText("TKL är låst. Skriv PIN-koden.").isVisible()) {
    await page.getByLabel("PIN").fill(PIN);
    await page.getByRole("button", { name: "Lås upp" }).click();
  }
  await page.getByRole("link", { name: "Studio" }).first().waitFor();
}

async function useGardsjo(page, tkl) {
  await page.goto(`${tkl}/studio/sparplan`);
  await page.getByRole("button", { name: "Gårdsjö" }).click();
  await page.getByRole("heading", { name: /Gårdsjö/ }).waitFor();
  await page.getByRole("button", { name: "Använd som min station" }).click();
  await page.locator(".ruta .overrad", { hasText: "Min station" }).waitFor();
}

async function openDecks(page) {
  await page.getByRole("link", { name: "Studio" }).first().click();
  await page.getByRole("navigation", { name: "Studio" }).getByRole("button", { name: "Inställningar" }).click();
  await page.getByRole("tab", { name: "Deck", exact: true }).click();
}

const view = async (page, tkl = TKL) => {
  const got = await page.request.get(`${api(tkl)}/deck/${SERIAL}`);
  check(got.ok(), `TKL gav inte deckets knappar (${got.status()}).`);
  return got.json();
};
const decks = async (page, tkl = TKL) => (await (await page.request.get(`${api(tkl)}/decks`)).json());
const routesOf = async (page, tkl = TKL) => (await (await page.request.get(`${api(tkl)}/stallverk`)).json()).routes ?? [];
const has = async (page, tkl = TKL) => (await decks(page, tkl)).decks?.some((deck) => deck.serial === SERIAL && deck.connection === "network-dock");

async function keyOf(page, label, tkl = TKL) {
  return until(async () => {
    const keys = (await view(page, tkl)).keys ?? [];
    const index = keys.findIndex((key) => key.label === label);
    return index >= 0 ? index : null;
  }, `Decket har ingen knapp ${label}.`);
}

async function press(page, label, tkl = TKL) {
  const index = await keyOf(page, label, tkl);
  await dock("/knapp", { i: index, ned: true });
  await new Promise((done) => setTimeout(done, 80));
  await dock("/knapp", { i: index, ned: false });
}

async function takenOver(browser, page, out) {
  const other = await browser.newPage({ locale: "sv-SE", viewport: { width: 1400, height: 1000 } });
  await firstStart(other, TKL2, "Berga");
  await useGardsjo(other, TKL2);
  await openDecks(other);
  const seen = other.locator(`li[data-docked="${SERIAL}"]`);
  await seen.getByText("Används nu av TKL på Åsen").waitFor();
  check(!(await has(other, TKL2)) && (await has(page)), "Den andra TKL tog decket utan att någon bad om det.");
  await screenshot(other, "dock-anvands-av-asen");
  out.push("Den andra TKL säger att Åsen använder decket, och tar det inte.");

  const before = (await dock("/status")).ritade;
  await seen.getByRole("button", { name: "Ta över" }).click();
  await until(() => has(other, TKL2), "Decket kom inte till den som tog över.");
  check(!(await has(page)), "Åsen har kvar decket fast Berga tog över det.");
  await until(async () => (await dock("/status")).ritade >= before + 32, "XL:et ritades inte om av den som tog över.");
  await other.locator(`tr[data-serial="${SERIAL}"]`).getByText("Inkopplat genom Network Dock").waitFor();
  await openDecks(page);
  await page.locator(`li[data-docked="${SERIAL}"]`).getByText("Används nu av TKL på Berga").waitFor();
  await screenshot(other, "dock-overtaget");
  await screenshot(page, "dock-hos-berga");

  const kept = JSON.stringify(await routesOf(page));
  await press(other, "Plats Öst 2", TKL2);
  await keyOf(other, "Start Öst 2", TKL2);
  await press(other, "Mål 2", TKL2);
  await until(async () => (await routesOf(other, TKL2)).length === 1, "Trycket kom inte till den som tog över.");
  check(JSON.stringify(await routesOf(page)) === kept, "Ett tryck nådde två stationer.");
  out.push("Ta över: Åsen släppte decket, och trycken når bara Berga.");
}

async function main() {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const out = [];
  try {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1400, height: 1000 } });
    await firstStart(page, TKL, "Åsen");
    await useGardsjo(page, TKL);

    const listed = await until(async () => {
      const got = await decks(page);
      return (got.decks ?? []).find((deck) => deck.serial === SERIAL && deck.connection === "network-dock") ?? null;
    }, "TKL band inte Network Dock-decket.");
    check(listed.tried === false, "Decket står inte som Inte provad (SD58).");
    check(listed.name === "XL" || listed.model === "xl", `TKL känner inte igen XL:et: ${listed.name}`);
    const drawn = await until(async () => {
      const status = await dock("/status");
      return status.ritade >= 32 && status.fel.length === 0 ? status : null;
    }, "Dockan fick inte alla 32 knapparna.");
    out.push(`Studio har XL ${SERIAL} genom Network Dock, Inte provad, ${drawn.ritade} bilder.`);

    await openDecks(page);
    const row = page.locator(`tr[data-serial="${SERIAL}"]`);
    await row.waitFor();
    const text = (await row.textContent()) ?? "";
    check(/Network Dock/.test(text), `Studio › Deck visar inte dockan: ${text}`);
    check(/Inte provad/.test(text), "Studio › Deck säger inte Inte provad (SD58).");
    check(/Decket sköts av TKL genom Network Dock/.test(text), `Raden säger inte att TKL sköter decket: ${text}`);
    await screenshot(page, "dock-bundet");
    out.push("Studio › Deck: inkopplat genom Network Dock, Inte provad.");

    await row.getByRole("button").first().click();
    await page.getByLabel("Ljusstyrka").fill("40");
    await until(async () => (await dock("/status")).brightness === 40, "Ljusstyrkan från Studio kom inte till XL:et.");
    out.push("Ljusstyrkan 40 kom fram till XL:et.");
    await screenshot(page, "dock-ljus");

    await page.getByRole("link", { name: "Ställverket" }).first().click();
    await page.locator("svg.stv-panel").waitFor();
    await press(page, "Plats Öst 2");
    await keyOf(page, "Start Öst 2");
    await press(page, "Mål 2");
    await until(async () => {
      const routes = await routesOf(page);
      return routes.length === 1 && routes[0].start === "52" && routes[0].end === "62";
    }, "Trycket på dockans XL lade inte 52 → 62.");
    out.push("Tryck på XL:et i dockan lade 52 → 62.");
    await screenshot(page, "dock-tagvag");

    const before = (await dock("/status")).ritade;
    await dock("/ur", {});
    await until(async () => {
      const got = (await decks(page)).decks?.find((deck) => deck.serial === SERIAL);
      return got && !got.connection ? true : null;
    }, "TKL släppte inte decket när det drogs ur dockan.", 20_000);
    await dock("/i", {});
    await until(async () => {
      const got = (await decks(page)).decks?.find((deck) => deck.serial === SERIAL);
      return got?.connection === "network-dock" ? got : null;
    }, "TKL band inte decket igen när det sattes i dockan.", 20_000);
    await until(async () => (await dock("/status")).ritade >= before + 32, "XL:et ritades inte om när det sattes i igen.", 20_000);
    out.push("Urtaget och isatt: TKL släppte decket och band det igen.");
    await screenshot(page, "dock-isatt");

    await takenOver(browser, page, out);
  } finally {
    await browser.close();
  }
  for (const line of out) console.log(line);
  console.log("Ett virtuellt Network Dock: allt gick igenom.");
}

main().catch((error) => {
  console.error(error instanceof ProvFel ? `Provet stoppade: ${error.message}` : error);
  process.exit(1);
});
