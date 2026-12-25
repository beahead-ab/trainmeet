// Webbläsarprovet för ett riktigt Stream Deck XL med WebHID (#86 del b, SD50), utan hårdvara: TKL i
// molnet i en riktig Chrome, med ett virtuellt XL i stället för USB (apps/tkl/e2e/virtuellt-xl.js).
// XL:et talar XL:s eget protokoll, så TKL:s brygga (apps/tkl/src/deckhid.ts) och Elgatos bibliotek
// körs som de är mot ett riktigt XL, ända ner till paketen på 1 024 byte och JPEG:arna vända i båda
// leden. TKL är Åsen med referensstationen Gårdsjö som stationsmodell, utan hubb.
//
//   PROV_TKL=http://127.0.0.1:8090 CHROME_PATH=/usr/bin/google-chrome node apps/tkl/e2e/virtuellt-xl.mjs
//
// PROV_TKL är en nystartad TKL:s adress, i molnläget som tkl.trainmeet.se; PROV_BILDER en mapp
// för skärmbilderna och XL:ets framsida i varje steg. Provet:
//
// 1. Utan lov att använda XL:et öppnas inget: Anslut Stream Deck står i Ställverkets Stream Deck.
// 2. Anslut Stream Deck kopplar in XL:et. TKL känner igen det som Stream Deck XL på sitt
//    serienummer (SD35), rensar skärmen, sätter ljusstyrkan och ritar alla 32 knapparna, och varje
//    knapp på XL:et är samma bild som TKL:s server ritar för den, rättvänd (SD3).
// 3. Tryck på XL:et lägger och löser ut en tågväg i Platser: Öst 2, sedan 2, lägger 52 → 62, och
//    knapparna följer med (SD66, SD67). Håll in Läge, så länge som en person håller, visar alla
//    sidor (SD26, SD29).
// 4. Studio › Inställningar › Stream Deck › Deck: ljusstyrkan går till XL:et (SD46).
// 5. När TKL inte svarar visar alla 32 knappar Ingen kontakt, aldrig ett gammalt läge, och när TKL
//    svarar igen ritas decket om (SD21).
// 6. Dras XL:et ur släpper TKL det; sätts det i igen kopplas det in av sig självt, som över USB.
//    Efter en omladdning kopplas ett XL som sidan har fått använda in utan att någon trycker.
// 7. Håller ett annat program XL:et, som Elgatos egen app kan göra, säger TKL det, utan dubbla
//    punkter, och tipsar om att stänga programmet.
//
// Det som inte går att prova här är hur texten läses på XL:ets skärm och hur knapparna känns. Det
// provas på ett riktigt XL (SD58).
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TKL = (process.env.PROV_TKL ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const PIN = process.env.PROV_TKL_PIN ?? "4711";
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";
const XL = join(dirname(fileURLToPath(import.meta.url)), "virtuellt-xl.js");
const SERIAL = "VIRTUELLT-XL";
const API = `${TKL}/api/tkl/1`;
/** Hur lika två bilder ska vara: medelskillnaden i rutor om 8 × 8, efter JPEG:en. */
const LIKA = 1.5;
/** Den sämsta rutan får skilja mer, där en bokstavs kant hamnar i JPEG:ens ruta. */
const SAMST = 8;
/** Så mycket ska en bild som står på huvudet skilja. */
const VANT = 5;

class ProvFel extends Error {}

function check(condition, message) {
  if (!condition) throw new ProvFel(message);
}

let shot = 0;
async function screenshot(page, name) {
  if (!SHOTS) return;
  shot += 1;
  const at = join(SHOTS, `${String(shot).padStart(2, "0")}-${name}`);
  await page.screenshot({ path: `${at}.png`, fullPage: true });
  const face = await page.evaluate(() => window.TMVirtuelltXL.ansikte(1));
  writeFileSync(`${at}-xl.png`, Buffer.from(face.split(",")[1], "base64"));
}

async function until(test, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await test();
    if (got) return got;
    if (Date.now() > end) throw new ProvFel(what);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** A context whose navigator.hid is the virtual XL. */
async function withXl(browser, options) {
  const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1400, height: 1000 } });
  await context.addInitScript({ content: `window.TM_VIRTUELLT_XL = ${JSON.stringify(options)};` });
  await context.addInitScript({ path: XL });
  return context;
}

/** TKL's first start as Åsen, or the PIN when it is already set up. */
async function firstStart(page) {
  await page.goto(`${TKL}/`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  if (await page.getByText("Första start · tre rutor").isVisible()) {
    await page.getByLabel("Namn", { exact: true }).fill("Åsen");
    await page.getByLabel("Kort namn").fill("asen");
    await page.getByLabel("Välj PIN").fill(PIN);
    await page.getByLabel("Skriv den igen").fill(PIN);
    await page.getByRole("button", { name: "Lås med PIN och starta" }).click();
  } else if (await page.getByText("TKL är låst. Skriv PIN-koden.").isVisible()) {
    await page.getByLabel("PIN").fill(PIN);
    await page.getByRole("button", { name: "Lås upp" }).click();
  }
  await page.getByRole("link", { name: "Studio" }).first().waitFor();
}

/** Studio › Spårplan: Gårdsjö, a reference station, as the station's own model. */
async function useGardsjo(page) {
  await page.goto(`${TKL}/studio/sparplan`);
  await page.getByRole("button", { name: "Gårdsjö" }).click();
  await page.getByRole("heading", { name: /Gårdsjö/ }).waitFor();
  await page.getByRole("button", { name: "Använd som min station" }).click();
  await page.locator(".ruta .overrad", { hasText: "Min station" }).waitFor();
}

/** Ställverket with its Stream Deck panel open. With `load`, the page is loaded anew; otherwise
 * the app goes there itself, as a click in the header does, and the XL stays with the page. */
async function deckPanel(page, load = false) {
  if (load) await page.goto(`${TKL}/`);
  else await page.getByRole("link", { name: "Ställverket" }).first().click();
  await page.locator("svg.stv-panel").waitFor();
  const panel = page.locator(".sd-panel");
  // Ställverket keeps the panel open as it was left.
  await page.waitForTimeout(300);
  if (!(await panel.count())) await page.getByRole("button", { name: "Stream Deck", exact: true }).click();
  await panel.waitFor();
  return panel;
}

const xl = (page) => page.evaluate(() => {
  const d = window.TMVirtuelltXL.deck;
  return { opened: d.opened, ritade: d.ritade, paket: d.paket, rensningar: d.rensningar, ljus: d.ljus, fel: [...d.fel], lugnt: window.TMVirtuelltXL.lugnt, ritad: d.bild.filter(Boolean).length };
});
const view = async (page) => {
  const got = await page.request.get(`${API}/deck/${SERIAL}`);
  check(got.ok(), `TKL gav inte XL:ets knappar (${got.status()}).`);
  return got.json();
};
const decks = async (page) => (await (await page.request.get(`${API}/decks`)).json()).decks ?? [];
const routes = async (page) => (await (await page.request.get(`${API}/stallverk`)).json()).routes;

/** XL:ets 32 knappar mot TKL:s egna bilder av dem, i rutor om 8 × 8: rättvänt och vänt. */
async function compare(page) {
  return page.evaluate(async ({ serial, api }) => {
    const X = window.TMVirtuelltXL;
    // The mean colour of each block, so that the JPEG's noise evens out but a key the wrong way
    // up, or another key's picture, does not: the mean and the worst block's difference.
    const blocks = (a, b, flip) => {
      let sum = 0;
      let worst = 0;
      for (let by = 0; by < 96; by += 8) {
        for (let bx = 0; bx < 96; bx += 8) {
          const ma = [0, 0, 0];
          const mb = [0, 0, 0];
          for (let y = by; y < by + 8; y++) {
            for (let x = bx; x < bx + 8; x++) {
              const i = (y * 96 + x) * 4;
              const j = flip ? ((95 - y) * 96 + (95 - x)) * 4 : i;
              for (let c = 0; c < 3; c++) {
                ma[c] += a[i + c];
                mb[c] += b[j + c];
              }
            }
          }
          const d = (Math.abs(ma[0] - mb[0]) + Math.abs(ma[1] - mb[1]) + Math.abs(ma[2] - mb[2])) / 192;
          sum += d;
          worst = Math.max(worst, d);
        }
      }
      return { mean: sum / 144, worst };
    };
    const out = [];
    const faces = (await (await fetch(`${api}/deck/${serial}`, { credentials: "same-origin" })).json()).keys ?? [];
    for (let i = 0; i < 32; i++) {
      const mine = X.pixlar(i);
      if (!mine) {
        out.push({ i, saknas: true });
        continue;
      }
      let best = null;
      for (const phase of faces[i]?.blink ? [0, 1] : [0]) {
        const answer = await fetch(`${api}/deck/${serial}/key/${i}.png?size=96${phase ? "&phase=1" : ""}`, { credentials: "same-origin", cache: "no-cache" });
        const bitmap = await createImageBitmap(await answer.blob());
        const canvas = new OffscreenCanvas(96, 96);
        const context = canvas.getContext("2d");
        context.drawImage(bitmap, 0, 0, 96, 96);
        const theirs = context.getImageData(0, 0, 96, 96).data;
        const straight = blocks(mine, theirs, false);
        const flipped = blocks(mine, theirs, true);
        if (!best || straight.mean < best.straight) best = { straight: straight.mean, worst: straight.worst, flipped: flipped.mean };
      }
      out.push({ i, label: faces[i]?.label ?? "", ...best });
    }
    return out;
  }, { serial: SERIAL, api: "/api/tkl/1" });
}

/** Every key on the XL is TKL's own picture of it, the right way up. Retried while a change is
 * still on its way. Returns how many keys a flip would have told apart. */
async function sameAsTkl(page, what) {
  let last = [];
  for (let i = 0; i < 30; i++) {
    const state = await xl(page);
    check(!state.fel.length, `XL:et fick fel paket: ${state.fel.join("; ")}`);
    if (state.lugnt) {
      last = await compare(page);
      const wrong = last.filter((k) => k.saknas || k.straight > LIKA || k.worst > SAMST);
      if (!wrong.length) return last.filter((k) => k.flipped >= VANT).length;
    }
    await page.waitForTimeout(200);
  }
  const wrong = last.filter((k) => k.saknas || k.straight > LIKA || k.worst > SAMST).map((k) => (k.saknas ? `${k.i} saknas` : `${k.i} ${k.label || "tom"} skiljer ${k.straight.toFixed(1)} (sämst ${k.worst.toFixed(1)})`));
  throw new ProvFel(`${what}: XL:et visar inte TKL:s bilder på ${wrong.join(", ")}.`);
}

/** A press on the XL's key, down and up as the XL reports them, held for the given time. */
async function press(page, index, ms = 80) {
  check(await page.evaluate((i) => window.TMVirtuelltXL.deck.knapp(i, true), index), `XL:ets knapp ${index} gick inte att trycka.`);
  await page.waitForTimeout(ms);
  await page.evaluate((i) => window.TMVirtuelltXL.deck.knapp(i, false), index);
}

/** The XL's key with this label, as TKL's server names it. */
async function keyOf(page, label) {
  return until(async () => {
    const i = ((await view(page)).keys ?? []).findIndex((k) => k.label === label);
    return i >= 0 ? { index: i } : null;
  }, `XL:et har ingen knapp ${label}: ${((await view(page)).keys ?? []).map((k) => k.label).filter(Boolean).join(", ")}`).then((k) => k.index);
}

async function pressLabel(page, label, ms) {
  await press(page, await keyOf(page, label), ms);
}

async function main() {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const out = [];
  try {
    const context = await withXl(browser, { godkant: false });
    const page = await context.newPage();
    await firstStart(page);
    await useGardsjo(page);

    // 1. Utan lov öppnas inget.
    let panel = await deckPanel(page, true);
    const anslut = panel.getByRole("button", { name: "Anslut Stream Deck" });
    await anslut.waitFor();
    await page.waitForTimeout(500);
    let state = await xl(page);
    check(!state.opened && !state.paket, "XL:et öppnades innan sidan fick lov.");
    check(!(await decks(page)).some((d) => d.serial === SERIAL), "TKL har XL:et innan det är anslutet.");

    // 2. Anslut Stream Deck.
    await anslut.click();
    await panel.getByText("Stream Deck XL är inkopplat med WebHID.").waitFor();
    await panel.getByText("Stream Deck XL med WebHID").waitFor();
    const listed = (await decks(page)).find((d) => d.serial === SERIAL);
    check(listed && listed.connection === "webhid", `TKL har inte XL:et som anslutet med WebHID: ${JSON.stringify(listed)}`);
    check(listed.model === "xl" || /XL/.test(listed.name ?? ""), `TKL känner inte igen XL:et: ${JSON.stringify(listed)}`);
    const first = await sameAsTkl(page, "Anslutet");
    state = await xl(page);
    check(state.rensningar >= 1, "TKL rensade inte XL:ets skärm.");
    check(state.ljus === 70, `XL:ets ljusstyrka är ${state.ljus}, inte 70.`);
    check(state.ritad === 32, `XL:et har ${state.ritad} knappar ritade, inte 32.`);
    check(first >= 8, `Bara ${first} knappar skiljer sig när de vänds: jämförelsen ser inte om bilden står på huvudet.`);
    out.push(`Anslutet: alla 32 knapparna är TKL:s egna bilder, ${state.paket} paket, ${state.ritade} bilder.`);
    await screenshot(page, "xl-anslutet");

    // 3. Tryck på XL:et: Platser lägger 52 → 62, Lös ut löser ut, håll in Läge visar sidorna.
    const start = (await view(page)).mode;
    out.push(`XL:et öppnade i läget ${start}.`);
    await pressLabel(page, "Plats Öst 2");
    await keyOf(page, "Start Öst 2");
    await sameAsTkl(page, "Starten vald");
    await screenshot(page, "xl-start");
    await pressLabel(page, "Mål 2");
    await until(async () => {
      const r = await routes(page);
      return r.length === 1 && r[0].start === "52" && r[0].end === "62";
    }, "Trycken på XL:et lade inte 52 → 62.");
    await page.getByRole("button", { name: /^Tågväg 52 → 62/ }).waitFor();
    await sameAsTkl(page, "Tågvägen lagd");
    await screenshot(page, "xl-tagvag");
    await pressLabel(page, "Lös ut");
    await until(async () => (await routes(page)).length === 0, "Lös ut på XL:et löste inte ut vägen.");
    await sameAsTkl(page, "Utlöst");
    const hold = (await view(page)).hold_ms ?? 600;
    const mode = (await view(page)).keys.find((k) => k.label?.startsWith("Läge "))?.label;
    check(mode, "XL:et har ingen knapp Läge.");
    await pressLabel(page, mode, hold + 300);
    await keyOf(page, "Tillbaka");
    const tabs = ((await view(page)).keys ?? []).filter((k) => k.type === "page").length;
    check(tabs >= 2, `Håll in Läge på XL:et visade ${tabs} sidor.`);
    out.push(`Håll in ${mode}, ${hold + 300} ms med XL:ets egna rapporter, visade ${tabs} sidor (SD26).`);
    await sameAsTkl(page, "Alla sidor");
    await screenshot(page, "xl-sidor");
    await pressLabel(page, "Tillbaka");
    await keyOf(page, mode);

    // 4. Studio › Deck: ljusstyrkan går till XL:et.
    await page.getByRole("link", { name: "Studio" }).first().click();
    await page.getByRole("navigation", { name: "Studio" }).getByRole("button", { name: "Inställningar" }).click();
    await page.getByRole("tab", { name: "Deck", exact: true }).click();
    const row = page.locator(`tr[data-serial="${SERIAL}"]`);
    await row.waitFor();
    check(/WebHID/.test((await row.textContent()) ?? ""), `Studio › Deck visar inte XL:et som anslutet med WebHID: ${await row.textContent()}`);
    check(/Inte provad/.test((await row.textContent()) ?? ""), "Studio › Deck säger inte att XL:et inte är provat med ett riktigt deck (SD58).");
    await row.getByRole("button").first().click();
    await page.getByLabel("Ljusstyrka").fill("40");
    await until(async () => (await xl(page)).ljus === 40, "Ljusstyrkan från Studio kom inte till XL:et.");
    out.push("Studio › Deck: ljusstyrkan 40 kom fram till XL:et.");

    // 5. Ingen kontakt när TKL inte svarar, och decket ritas om när TKL svarar igen.
    panel = await deckPanel(page);
    await sameAsTkl(page, "Tillbaka i Ställverket");
    await page.route(`**/api/tkl/1/deck/${SERIAL}/**`, (route) => route.abort());
    await pressLabel(page, "Lös ut");
    const nothing = await until(async () => {
      const same = await page.evaluate(async () => {
        const X = window.TMVirtuelltXL;
        const answer = await fetch("/api/tkl/1/deck/ingen-kontakt.png?size=96", { cache: "no-cache" });
        const canvas = new OffscreenCanvas(96, 96);
        canvas.getContext("2d").drawImage(await createImageBitmap(await answer.blob()), 0, 0);
        const theirs = canvas.getContext("2d").getImageData(0, 0, 96, 96).data;
        let ok = 0;
        for (let i = 0; i < 32; i++) {
          const mine = X.pixlar(i);
          if (!mine) continue;
          let sum = 0;
          for (let p = 0; p < mine.length; p += 4) for (let c = 0; c < 3; c++) sum += Math.abs(mine[p + c] - theirs[p + c]);
          if (sum / (96 * 96 * 3) <= 3) ok += 1;
        }
        return ok;
      });
      return same === 32 ? same : null;
    }, "XL:et visar inte Ingen kontakt på alla knappar när TKL inte svarar.");
    await panel.getByText("Stream Deck XL med WebHID: Ingen kontakt").waitFor();
    out.push(`Utan svar från TKL visar alla ${nothing} knappar Ingen kontakt.`);
    await screenshot(page, "xl-ingen-kontakt");
    await page.unroute(`**/api/tkl/1/deck/${SERIAL}/**`);
    await until(async () => !(await panel.getByText("Ingen kontakt").count()), "XL:et fick inte kontakt igen när TKL svarade.", 40_000);
    await sameAsTkl(page, "Kontakt igen");

    // 6. Dra ur och sätt i, och en omladdning.
    await page.evaluate(() => window.TMVirtuelltXL.draUr());
    await until(async () => !(await panel.getByText("Stream Deck XL med WebHID").count()), "TKL släppte inte XL:et när det drogs ur.");
    await until(async () => !(await decks(page)).find((d) => d.serial === SERIAL)?.connection, "TKL:s server har kvar XL:et som anslutet efter att det drogs ur.");
    check(!(await panel.getByText("är inkopplat med WebHID").count()), "Panelen säger fortfarande att XL:et är inkopplat fast det är urdraget.");
    const paketUr = (await xl(page)).paket;
    await page.evaluate(() => window.TMVirtuelltXL.sattI());
    await panel.getByText("Stream Deck XL med WebHID").waitFor({ timeout: 10_000 });
    await sameAsTkl(page, "Isatt igen");
    out.push(`Draget ur och isatt igen: inkopplat av sig självt, ${(await xl(page)).paket - paketUr} nya paket.`);
    await page.reload();
    panel = await deckPanel(page, true);
    await panel.getByText("Stream Deck XL med WebHID").waitFor({ timeout: 10_000 });
    await sameAsTkl(page, "Efter omladdningen");
    out.push("Efter en omladdning: XL:et kopplades in utan att någon tryckte.");
    await screenshot(page, "xl-omladdat");

    // 7. Ett annat program håller XL:et.
    await page.evaluate(() => window.TMVirtuelltXL.draUr());
    await until(async () => !(await panel.getByText("Stream Deck XL med WebHID").count()), "TKL släppte inte XL:et.");
    await page.evaluate(() => {
      window.TMVirtuelltXL.upptaget = true;
      window.TMVirtuelltXL.sattI();
    });
    await page.waitForTimeout(500);
    check(!(await panel.getByText("Stream Deck XL med WebHID").count()), "Ett XL som ett annat program håller blev inkopplat.");
    await panel.getByRole("button", { name: "Anslut Stream Deck" }).click();
    const said = panel.getByText(/gick inte att koppla in/);
    await said.waitFor();
    const text = (await said.textContent()) ?? "";
    check(/Elgatos/.test(text), `TKL tipsar inte om Elgatos program: ${text}`);
    check(!/\.\./.test(text), `Meddelandet har dubbla punkter: ${text}`);
    out.push(`Upptaget: ${text}`);
    await screenshot(page, "xl-upptaget");
    await context.close();
  } finally {
    await browser.close();
  }
  for (const line of out) console.log(line);
  console.log("Ett virtuellt Stream Deck XL med WebHID: allt gick igenom.");
}

main().catch((error) => {
  console.error(error instanceof ProvFel ? `Provet stoppade: ${error.message}` : error);
  process.exit(1);
});
