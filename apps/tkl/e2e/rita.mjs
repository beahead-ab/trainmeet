// Webbläsarprovet för Rita i Studio (#85 del a), i en riktig Chrome mot en TKL utan hubb. Första
// start som Ritby, sedan ritas en liten station från ingenting: linjen från utfart A till utfart B,
// växel 1 till spår 2 med en stoppbock, växel 2 till ett stickspår med en stoppbock, infarterna
// A1 och B1 och utfarterna 1V och 1Ö på spår 1. Två växlar och två linjeutfarter ger sex spårändar
// mot en stoppbock: varje växel har tre ben, så antalet ändar är jämnt, och provet har därför två
// stoppbockar. Provet ser att de röda punkterna försvinner när ändarna får stoppbock och utfart,
// att motorn räknar fram vägarna, tar ritningen i bruk och lägger tågvägen A1 → 1Ö i Ställverket.
// Stickspåret får spårspärren 3 (TKL129, trainmeet #37): tågvägen B1 → 1V går rakt förbi växel 2,
// och spärren läggs på och blir gul som sidoskydd för den; när vägen är utlöst släpps den.
// Sist delas stationen i Studio › Dela stationen (#87 del b): spår 2 blir delen Lastplatsen med
// växel 1 som gränsväxel och en växelgata till spår 2. Använd väntar med 409 medan tågvägen
// ligger, och går igenom när den är utlöst. På delens skärm /del/lastplatsen läggs gatan, och
// växel 1 ligger i minus.
//
//   PROV_TKL=http://127.0.0.1:8090 CHROME_PATH=/usr/bin/google-chrome node apps/tkl/e2e/rita.mjs
//
// PROV_TKL är en nystartad TKL:s adress; PROV_BILDER en mapp för skärmbilderna.
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wiring } from "./koppla-in.mjs";
import { stationCards, versionChoice } from "./moln.mjs";
import { planWays, versionList, versionOfModel } from "./utsidan.mjs";
import { layoutEditor } from "./jmri.mjs";
import { localRelease } from "./dela-frigivning.mjs";
import { concurrentParts } from "./dela-samtidigt.mjs";
import { changePlan, waitingParts } from "./sparplan-byte.mjs";
import { borderView } from "./dela-vy.mjs";
import { engelska } from "./engelska.mjs";

const TKL = (process.env.PROV_TKL ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const PIN = process.env.PROV_TKL_PIN ?? "4711";
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";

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

/** TKL's first start as Ritby, or the PIN when it is already set up. */
async function firstStart(page) {
  await page.goto(`${TKL}/`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  if (await page.getByText("Första start · tre rutor").isVisible()) {
    await page.getByLabel("Namn", { exact: true }).fill("Ritby");
    await page.getByLabel("Kort namn").fill("rtb");
    await page.getByLabel("Välj PIN").fill(PIN);
    await page.getByLabel("Skriv den igen").fill(PIN);
    await page.getByRole("button", { name: "Lås med PIN och starta" }).click();
  } else if (await page.getByText("TKL är låst. Skriv PIN-koden.").isVisible()) {
    await page.getByLabel("PIN").fill(PIN);
    await page.getByRole("button", { name: "Lås upp" }).click();
  }
  await page.getByRole("link", { name: "Studio" }).first().waitFor();
}

const grid = (page) => page.locator("svg.rita-rutnat");

/** A grid point's place on the screen, read from the drawing's own scale. */
async function at(page, column, row) {
  return grid(page).evaluate(
    (svg, [c, r]) => {
      const p = new DOMPoint(c * Number(svg.dataset.dx), r * Number(svg.dataset.dy)).matrixTransform(svg.getScreenCTM());
      return { x: p.x, y: p.y };
    },
    [column, row],
  );
}

async function tool(page, name) {
  await page.getByRole("toolbar", { name: "Verktyg" }).getByRole("button", { name, exact: true }).click();
}

async function click(page, column, row) {
  const p = await at(page, column, row);
  await page.mouse.click(p.x, p.y);
}

async function drawTrack(page, from, to) {
  await tool(page, "Spår");
  const a = await at(page, ...from);
  const b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

async function signal(page, column, row, facing, name) {
  await tool(page, "Signal");
  await page.getByRole("button", { name: facing === "east" ? "→ österut" : "← västerut" }).click();
  const signals = grid(page).locator("g[data-signal]");
  const count = await signals.count();
  await click(page, column, row);
  try {
    // The inspector of the preceding signal also has a visible Namn field.
    const placed = signals.nth(count);
    await placed.waitFor();
    const field = page.getByLabel("Namn", { exact: true });
    await page.waitForFunction((initial) => document.querySelector('.rita-inspektor input[aria-label="Namn"]')?.value === initial, await placed.getAttribute("data-signal"));
    await field.fill(name);
    await field.press("Enter");
    await grid(page).locator(`g[data-signal="${name}"]`).waitFor();
  } catch (error) {
    console.error(`Signal ${name} i ruta ${column},${row}. Antal före ${count}, efter ${await signals.count()}.`);
    await screenshot(page, "signal-fel");
    throw error;
  }
}

const loose = (page) => grid(page).locator('circle[data-loose="ja"]').count();

/** Hold the first PUT before the server. An old drawing must never overwrite
 * the two exits, even when the next debounce interval has passed (#543). */
async function delayedSave(page) {
  const url = TKL + "/api/tkl/1/studio/rita";
  const discard = page.getByRole("button", { name: "Släng utkastet" });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let writes = 0;
  await page.route(url, async (route) => {
    if (route.request().method() === "PUT" && ++writes === 1) await gate;
    await route.continue();
  });
  try {
    const sent = page.waitForRequest((req) => req.url() === url && req.method() === "PUT");
    await drawTrack(page, [2, 4], [30, 4]);
    await sent;
    await tool(page, "Linjeutfart");
    await click(page, 2, 4);
    await click(page, 30, 4);
    await page.clock.fastForward(1000);
    check((await loose(page)) === 0, "De nya utfarterna saknas före sparningen.");
    check(writes === 1 && await discard.isDisabled(), "En andra skrivning eller Släng passerade den första sparningen.");
  } finally {
    release();
  }
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  check(writes === 2, "Den senaste ritningen sparades inte efter den första.");
  await page.unroute(url);
  await page.reload();
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  check((await loose(page)) === 0 && (await grid(page).locator("g.utfart").count()) === 2, "Utfarterna tappades vid omladdning.");
  await discard.click();
  await page.getByText("Ny ritning", { exact: true }).waitFor();
}

/** STUDIO-02. Draw a short track with the keyboard, locate a loose end while
 * zoomed in and return to the empty grid before the pointer test. */
async function keyboardTrack(page) {
  const drawing = grid(page);
  const button = name => page.getByRole("button", { name, exact: true });
  await tool(page, "Spår");
  await drawing.focus();
  for (const key of ["ArrowRight", "ArrowDown", "Enter", "ArrowRight", "Escape"]) await drawing.press(key);
  check(await drawing.locator("polyline.forslag").count() === 0, "Escape avbröt inte spåret.");
  await drawing.press("Enter");
  for (let i = 0; i < 24; i++) await drawing.press("ArrowRight");
  await drawing.press("Enter");
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  check(await loose(page) === 2, "Det ritade spåret saknar ändarna.");
  await button("Panelen").press("Enter");
  await page.getByRole("heading", { name: "Panelen kan inte visas än" }).waitFor();
  await button("Ritningen").press("Enter");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByLabel("Förstoring", { exact: true }).selectOption("200");
  const problem = page.getByRole("region", { name: "Kontroller" }).locator('button[data-target^="node:"]').last();
  const target = await problem.getAttribute("data-target");
  await problem.press("Enter");
  const mark = drawing.locator("g.nod.vald");
  check(await mark.getAttribute("data-ref") === target, "Kontrollen visade fel punkt.");
  await page.waitForFunction(() => {
    const r = document.querySelector(".rita-ram").getBoundingClientRect();
    const m = document.querySelector(".rita-rutnat .vald .ring").getBoundingClientRect();
    return m.left >= r.left && m.right <= r.right && m.top >= r.top && m.bottom <= r.bottom;
  });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Rita skjuter ut åt sidan på smal skärm.");
  await screenshot(page, "visa-anden");
  await page.getByLabel("Förstoring", { exact: true }).selectOption("0");
  await drawing.press("Control+z");
  await page.waitForFunction(() => !document.querySelector("svg.rita-rutnat .spar [data-piece]"));
  await page.getByRole("button", { name: "Släng utkastet", exact: true, disabled: false }).click();
  await page.getByText("Ny ritning", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.evaluate(() => scrollTo(0, 0));
}

/** STUDIO-16, STUDIO-30. Two switches share a lever until the owner undoes
 * the change. A preview must not switch the interlocking to the draft. */
async function sharedLever(page) {
  const drawing = grid(page);
  const button = name => page.getByRole("button", { name, exact: true });
  const count = page.locator(".rita-antal dl div").filter({ hasText: "Spakar" }).locator("dd");
  check(await count.textContent() === "3", "Växlarna och spårspärren ska ha varsin spak.");
  await tool(page, "Markera");
  for (const key of ["PageDown", "Enter", "PageDown", "Shift+Enter"]) await drawing.press(key);
  check(await drawing.locator(".nod.vald .ring").count() === 2, "Båda växlarna ska vara valda.");
  await page.getByRole("button", { name: /^Lägg tillsammans/ }).press("Enter");
  await count.filter({ hasText: /^2$/ }).waitFor();
  await button("Ångra").press("Enter");
  await count.filter({ hasText: /^3$/ }).waitFor();
  check(await drawing.locator(".nod.vald .ring").count() === 0, "Ångra lämnade en gammal markering.");
  await button("Panelen").press("Enter");
  const preview = page.getByRole("region", { name: "Förhandsvisning av panelen" });
  await preview.locator("svg.panel").waitFor();
  await page.getByRole("region", { name: "Vägar" }).getByRole("button", { name: "A1 → 1Ö" }).click();
  check(await preview.locator(".vag-linje polyline").count() >= 3, "Vägen lyser inte i panelens förhandsvisning.");
  check(await page.getByText("Utkast, sparat på datorn", { exact: true }).isVisible(), "Förhandsvisningen tog ritningen i bruk.");
  await button("Ritningen").press("Enter");
  check(await drawing.locator("polyline[data-lit]").count() >= 3, "Vägen tappades vid växling till ritningen.");
  console.log("Tangentbordet ritade och ångrade. Kontrollen visade rätt ände vid 200 %. Spakarna blev tre, två, tre. Samma väg syntes på panelen och ritningen.");
}

/** #779. Each window must see the latest drawing before changing it, even
 * when there are unsent edits or the read after a conflict fails. */
async function twoWindows(page) {
  const url = TKL + "/api/tkl/1/studio/rita";
  const other = await page.context().newPage();
  other.on("pageerror", error => errors.push(String(error)));
  const saved = async () => (await page.request.get(url)).json();
  const neighbour = async (window) => {
    await grid(window).locator("g.utfart text").first().click();
    return window.getByLabel("Grannstation", { exact: true });
  };
  const change = async (window, name) => {
    const field = await neighbour(window);
    await field.fill(name);
    await field.press("Enter");
  };
  const reply = (window, method) => window.waitForResponse(r =>
    r.url() === (method === "POST" ? url + "/use" : url) && r.request().method() === method);
  const write = async (name) => {
    const [answer] = await Promise.all([reply(page, "PUT"), change(page, name)]);
    check(answer.ok(), "Det nya namnet sparades inte.");
    await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
    return (await answer.json()).revision;
  };
  const original = await (await neighbour(page)).inputValue();
  let release;
  try {
    await other.goto(TKL + "/studio/rita");
    await grid(other).waitFor();
    for (const [method, name] of [["PUT", "Västby"], ["POST", "Västby västra"], ["DELETE", "Västby skola"]]) {
      const before = (await saved()).revision;
      const current = await write(name);
      check(!!before && current !== before, "Versionen följde inte namnet.");
      const answer = reply(other, method);
      if (method === "PUT") {
        const gate = new Promise(resolve => { release = resolve; });
        let writes = 0;
        await other.route(url, async route => {
          if (route.request().method() === "PUT") {
            writes++;
            await gate;
            return route.continue();
          }
          return route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott" } });
        });
        const sent = other.waitForRequest(req => req.method() === "PUT" && req.url() === url);
        await change(other, "Sydby");
        await sent;
        await change(other, "Sydby södra");
        release();
        const retry = other.getByRole("button", { name: "Hämta senaste ritningen" });
        await retry.waitFor();
        check(writes === 1 && !await grid(other).count(), "Den köade ändringen följde med efter konflikten.");
        await other.unroute(url);
        await retry.press("Enter");
      } else {
        await other.getByRole("button", { name: method === "POST" ? "Använd ritningen" : "Släng utkastet" }).click();
      }
      const stopped = await answer;
      check(stopped.status() === 412 && stopped.request().headers()["x-trainmeet-drawing"] === before, method + " stoppades inte för den äldre ritningen.");
      await other.getByRole("alert").filter({ hasText: "Här är det nya underlaget" }).waitFor();
      await other.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
      const latest = await saved();
      check(latest.state === "draft" && latest.revision === current, method + " ändrade det nya utkastet.");
      check(await (await neighbour(other)).inputValue() === name, method + " visade ett tidigare namn.");
      check(await other.getByRole("button", { name: "Ångra", exact: true }).isDisabled(), "En gammal ångring följde med.");
    }
    await screenshot(other, "nyare-utkast");
    await write(original);
  } finally {
    release?.();
    await other.close();
  }
  console.log("Två fönster i Rita. Spara, Använd och Släng stoppades vid ett nytt utkast, även med en köad ändring och avbrott.");
}

/** A valid draft is already on the station. A failed edit must not use that older draft. */
async function failedSave(page) {
  const url = TKL + "/api/tkl/1/studio/rita";
  const use = page.getByRole("button", { name: "Använd ritningen" });
  check(await use.isEnabled(), "Den färdiga ritningen kan inte användas.");
  await page.route(url, (route) => route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott" } }), { times: 1 });
  await page.getByRole("button", { name: "Ångra", exact: true }).click();
  await page.getByText("Ej sparat", { exact: true }).waitFor();
  check(await use.isDisabled(), "Använd tillät en äldre bild efter sparfel.");
  check(await page.getByRole("alert").filter({ hasText: "Ritningen sparades inte" }).isVisible(), "Sparfelet visades inte.");
  await page.getByRole("button", { name: "Spara igen" }).click();
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  const saved = await (await page.request.get(url)).json();
  check(saved.drawing.model.station_tracks.length === 1, "Nytt försök tappade ångringen på stationen.");
  await page.getByRole("button", { name: "Gör om", exact: true }).click();
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  check(await use.isEnabled(), "Använd är fortfarande låst efter nytt försök.");
  console.log("Båda utfarterna finns kvar efter långsam sparning och omladdning. Använd väntade vid 503 och Spara igen sparade den senaste ritningen.");
}

/** Dela stationen (#683). Force two edits past the auto-save interval, then
 * fail a third. Read the stored draft as well as what is visible on the page. */
async function saveParts(page) {
  const url = TKL + "/api/tkl/1/studio/dela";
  const name = page.getByLabel("Delens namn");
  const use = page.getByRole("button", { name: "Använd", exact: true });
  const discard = page.getByRole("button", { name: "Släng utkastet", exact: true });
  const saved = page.getByText("Utkast, sparat på datorn", { exact: true });
  const onStation = async () => (await (await page.request.get(url)).json()).parts[0]?.name;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let writes = 0;
  await page.route(url, async (route) => {
    if (route.request().method() === "PUT" && ++writes === 1) await gate;
    await route.continue();
  });
  try {
    const sent = page.waitForRequest((req) => req.url() === url && req.method() === "PUT");
    await name.fill("Första platsen");
    await sent;
    await name.fill("Magasinet");
    await page.clock.fastForward(1000);
    check(writes === 1 && await use.isDisabled() && await discard.isDisabled(), "En senare åtgärd passerade den första sparningen i Dela stationen.");
    check(!(await saved.isVisible()), "Delen visas som sparad innan svaret kom.");
  } finally {
    release();
  }
  await saved.waitFor();
  await page.unroute(url);
  check(writes === 2 && await onStation() === "Magasinet", "Stationen fick det äldre namnet.");
  await page.reload();
  await saved.waitFor();
  check(await name.inputValue() === "Magasinet", "Delen tappade senaste namnet vid omladdning.");

  await page.route(url, (route) => route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott" } }), { times: 1 });
  await name.fill("Lastplatsen");
  await page.getByText("Ej sparat", { exact: true }).waitFor();
  check(await use.isDisabled() && await name.inputValue() === "Lastplatsen" && await onStation() === "Magasinet", "Använd erbjöds trots avbrott, eller namnet tappades.");
  await screenshot(page, "dela-avbrott");
  await page.getByRole("button", { name: "Spara igen" }).click();
  await saved.waitFor();
  check(await onStation() === "Lastplatsen" && await use.isEnabled(), "Nytt försök i Dela stationen sparade fel del.");
  console.log("Dela stationen behöll senaste namnet efter långsam sparning, omladdning och avbrott.");
}

/** Studio › Dela stationen: a part on track 2, its border switch, a street, the checks and
 * Använd, which waits while the train route is set; then the part's own screen lays the street. */
async function dela(page) {
  const plan = await (await page.request.get(`${TKL}/api/tkl/1/studio/model`)).json();
  const below = plan.panel.lines.filter((l) => l.cells.some(([, y]) => y > 4.5)).map((l) => l.piece);
  check(below.length >= 1, "Spår 2 saknas på panelen.");
  await page.goto(`${TKL}/studio/dela`);
  await page.getByRole("heading", { name: "Dela stationen", exact: true }).waitFor();
  await page.getByRole("button", { name: "+ Ny del" }).click();
  await page.getByLabel("Delens namn").fill("Lastplatsen");
  check((await page.getByLabel("Delens id").inputValue()) === "lastplatsen", "Id:t följer inte namnet.");
  const svg = page.locator("svg.dela-svg");
  // The area is clicked section by section: a click takes the whole section in.
  for (const piece of below) {
    const line = svg.locator(`polyline[data-piece="${piece}"]`);
    if ((await line.getAttribute("data-area")) !== "ja") await line.click({ force: true });
    await svg.locator(`polyline[data-piece="${piece}"][data-area="ja"]`).waitFor({ state: "attached" });
  }
  const checks = page.getByRole("region", { name: "Kontroller" });
  await checks.getByText("växel 1 står vid gränsen", { exact: false }).waitFor();
  await page.getByRole("navigation", { name: "Verktyg" }).getByRole("button", { name: "Gränsväxlar", exact: true }).click();
  await svg.getByRole("button", { name: "Växel 1", exact: true }).click();
  await page.locator('tr[data-border-row="1"]').waitFor();
  check((await page.getByLabel("Läge mot delen för 1").inputValue()) === "-", "Gränsväxeln 1 ligger inte mot delen i minus.");
  await page.getByRole("group", { name: "Ände" }).getByRole("button", { name: "Vänster" }).click();
  await page.locator('[data-offer-street="2"]').click();
  await page.locator('li[data-street="V2"]').waitFor();
  await checks.getByText("Inga problem", { exact: false }).waitFor();
  await page.getByText("Inga problem: delarna kan användas.").waitFor();
  await screenshot(page, "dela-stationen");
  await saveParts(page);
  await concurrentParts(page, TKL, screenshot);
  await waitingParts(page, TKL, screenshot);
  // Använd medan tågvägen B1 → 1V ligger: 409, och utkastet står kvar.
  await page.getByRole("button", { name: "Använd", exact: true }).click();
  await page.locator(".fel, .notis", { hasText: "Ställverket har lagda vägar" }).waitFor();
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  const state = await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json();
  for (const route of state.routes) {
    const done = await page.request.post(`${TKL}/api/tkl/1/stallverk/release`, { data: { route: route.id } });
    check(done.ok() && (await done.json()).accepted, `Tågvägen ${route.id} löstes inte ut.`);
  }
  // Utlöst släpper vägen sidoskyddet: spårspärren 3 ligger kvar på men är inte längre låst.
  const released = (await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json()).switches["3"];
  check(released?.position === "-" && !released.protection && !released.routes?.length, `Spårspärren 3 är låst fast vägen är utlöst: ${JSON.stringify(released)}`);
  await page.getByRole("button", { name: "Använd", exact: true }).click();
  await page.getByText("Används i Ställverket", { exact: true }).waitFor();
  await screenshot(page, "dela-anvand");
  // Delens skärm: gatan till 2 lägger växel 1 i minus.
  await page.goto(`${TKL}/del/lastplatsen`);
  await page.getByRole("heading", { name: "Lastplatsen", exact: true }).waitFor();
  await page.locator('[data-street="V2"]').click();
  await page.locator(".stv-svar", { hasText: "V 2" }).waitFor();
  const after = await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json();
  check(after.switches["1"]?.position === "-", `Gatan lade inte växel 1 i minus: ${JSON.stringify(after.switches["1"])}`);
  await page.locator('[data-street="V2"].ligger').waitFor();
  await screenshot(page, "del-gatan");
}

/** #946, #969. On the local test station, try the common points first. Only
 * the numbered buttons can throw the levers. Restore them by keyboard. */
async function vaxelpar(page, panel, soft) {
  const skin = (name) => page.getByRole("group", { name: "Skal" }).getByRole("button", { name, exact: true });
  const orders = [];
  const listen = (request) => {
    if (request.method() === "POST" && request.url().endsWith("/stallverk/lever")) orders.push(request.postDataJSON().switch);
  };
  page.on("request", listen);
  if (soft) await page.getByRole("button", { name: "Mjuk", exact: true }).press("Enter");
  else await skin("Foto").click();
  const parts = ["172", "174", "113", "112", "153", "152"];
  const read = async () => (await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json()).switches;
  const positions = await read();
  let count = 0;
  for (const zoom of ["Närbild", "Hela stationen"]) {
    await page.getByRole("button", { name: zoom, exact: true }).click();
    const joints = panel.locator("[data-switch-joint]");
    check(await joints.count() === 3, "Alla tre växelparen ska synas.");
    for (const joint of await joints.all()) await joint.click();
    for (const number of parts) {
      const key = panel.getByRole("button", { name: `Växel ${number}`, exact: true });
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/stallverk/lever")),
        zoom === "Närbild" ? key.click() : key.press("Enter"),
      ]);
      const answer = await response.json();
      check(answer.accepted && orders.length === ++count && orders.at(-1) === number, `Växel ${number} i ${zoom}, fick ${orders}`);
      const other = { 172: "170", 112: "102" }[number];
      for (const part of [number, other].filter(Boolean)) {
        const expected = positions[part].position;
        const shown = answer.state.switches[part].position;
        check(zoom === "Närbild" ? shown !== expected : shown === expected, `Fel läge för ${part} efter val av ${number}.`);
        await panel.locator(`[aria-label="Växel ${part}"][data-position="${shown}"]`).waitFor();
      }
    }
  }
  page.off("request", listen);
  if (soft) {
    const before = page.viewportSize();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForFunction(() => {
        const line = document.querySelector("svg.stv-panel .spar [data-state=free]");
        return line && parseFloat(getComputedStyle(line).strokeWidth) * line.getScreenCTM().a >= 1;
      }, null, { timeout: 2500 });
    }
    await page.setViewportSize(before);
    await page.getByRole("button", { name: "Schematisk", exact: true }).click();
  }
  await skin("95").click();
}

/** STD-03, #979. Let the engine divide Charlottendal on its own grid.
 * signaler below will load the owner's panel again. */
async function falt(page) {
  const api = TKL + "/api/tkl/1";
  const model = JSON.parse(readFileSync(new URL("../../../tkl/referens/charlottendal.tkl.json", import.meta.url), "utf8"));
  const read = async () => (await page.request.get(api + "/studio/sparplan")).json();
  const revision = (await read()).revision;
  const added = await page.request.put(api + "/studio/model", {
    data: { ...model, panel: null }, headers: { "X-TrainMeet-Station": revision },
  });
  check(added.ok(), "Kunde inte öppna provet med flera fält.");
  const before = await read();
  check(before.plan.panel.fields.length >= 3, "Fält saknas i Charlottendal.");
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 815 });
  await page.goto(TKL + "/");
  const panel = page.locator("svg.stv-panel");
  const field = i => page.getByRole("button", { name: "Fält " + i, exact: true });
  const frame = page.locator(".stv-ram:has(svg.stv-panel)");
  await field(1).waitFor();
  check(await frame.evaluate(e => e.scrollWidth === e.clientWidth), "Hela stationen är beskuren i telefonbredd.");
  await panel.getByRole("button", { name: "Signal 1/1", exact: true }).press("Enter");
  await panel.locator('[data-goal="1/11"]').waitFor();
  const current = async i => {
    await field(i).and(page.locator('[aria-current="location"]')).waitFor();
    return frame.evaluate(e => e.scrollLeft);
  };
  await field(1).click();
  const first = await current(1);
  await field(1).press("ArrowRight");
  const next = await current(2);
  await field(3).press("Enter");
  check(first < next && next < await current(3), "Fälten tog oss inte vidare.");
  await field(3).press("ArrowLeft");
  check(next === await current(2), "Vi kom inte tillbaka till det andra fältet.");
  await panel.locator('[data-start="1/1"]').waitFor();
  await panel.locator('[data-goal="1/11"]').waitFor();
  // The engine's plan is taller than the screen grid. Moving along a
  // field must reveal both ends of the drawing without losing the route.
  const overview = page.getByRole("button", { name: "Översikt av hela stationen" });
  check(before.plan.panel.height > 45, "Provet behöver en högre spårplan än skärmen.");
  for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await field(2).click();
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Sidan blev bredare än skärmen.");
    const steps = await frame.evaluate(div => Math.ceil(div.scrollHeight / (0.8 * div.clientHeight)));
    for (const key of ["ArrowDown", "ArrowUp"]) {
      for (let i = 0; i < steps; i++) await overview.press(key);
      await page.waitForFunction(bottom => {
        const div = document.querySelector(".stv-ram:has(svg.stv-panel)");
        const box = document.querySelector(".stv-oversikt svg").viewBox.baseVal;
        const seen = document.querySelector(".stv-oversikt rect").getBBox();
        return seen.height > 0 && seen.height < box.height && (bottom
          ? Math.abs(div.scrollTop + div.clientHeight - div.scrollHeight) <= 1 && Math.abs(seen.y + seen.height - box.y - box.height) <= 1
          : div.scrollTop <= 1 && Math.abs(seen.y - box.y) <= 1);
      }, key === "ArrowDown");
      if (key === "ArrowDown") await screenshot(page, `falt-nederkant-${width}`);
    }
    await panel.locator('[data-start="1/1"]').waitFor();
    await panel.locator('[data-goal="1/11"]').waitFor();
  }
  check((await read()).revision === before.revision, "Ett fältval ändrade stationen.");
  await page.setViewportSize(size);
}

/** STD-15, STV-03. Check what actually receives the pointer, even for
 * opposing signals at the same spot and for an end lamp beside the line. */
async function signaler(page) {
  const panel = page.locator("svg.stv-panel");
  const signal = (name) => panel.getByRole("button", { name: `Signal ${name}`, exact: true });
  for (const station of ["Träkvista", "Charlottendal"]) {
    const reset = await page.request.post(`${TKL}/api/tkl/1/stallverk/reset`, { data: { confirm: true, trains: true } });
    check(reset.ok(), "Kunde inte nollställa provstationen.");
    await page.goto(`${TKL}/studio/sparplan`);
    await page.getByRole("button", { name: station, exact: true }).click();
    await page.getByRole("heading", { name: new RegExp(station) }).first().waitFor();
    await page.getByRole("button", { name: "Använd som min station" }).click();
    await page.locator(".ruta .overrad", { hasText: "Min station" }).first().waitFor();
    await page.goto(`${TKL}/`);
    await signal(station === "Charlottendal" ? "1/1" : "4/7").waitFor();
    for (const skin of ["59", "85", "95"]) {
      await page.getByRole("group", { name: "Skal" }).getByRole("button", { name: skin, exact: true }).click();
      await page.locator(`svg.stv-panel.skal-${skin}`).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const misses = await panel.evaluate((svg) => {
        const buttons = [...svg.querySelectorAll('g[aria-label^="Signal "][role="button"]')];
        return buttons.filter((button) => {
          const b = button.getBoundingClientRect();
          return !button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        }).map((button) => button.getAttribute("aria-label"));
      });
      check(!misses.length, `${station} i ${skin}, annan knapp i mitten av ${misses.join(", ")}`);
      const covered = await panel.evaluate((svg) => {
        const labels = [...svg.querySelectorAll("text[data-signal-id]")];
        const objects = [...labels, ...svg.querySelectorAll("g[data-signal]")].map((e) => [e, e.getBoundingClientRect()]);
        return labels.filter((label) => {
          const a = label.getBoundingClientRect();
          return objects.some(([node, b]) => label !== node && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
        }).map((label) => label.textContent);
      });
      check(!covered.length, `${station} i ${skin}, signaler som går in i varandra: ${covered.join(", ")}`);
    }
  }
  await vaxelpar(page, panel, false);
  await vaxelpar(page, panel, true);
  await signal("1/1").click();
  await panel.locator('[data-start="1/1"]').waitFor();
  await panel.locator('[data-goal="1/11"]').waitFor();
  // A dense plan also offers a readable scale without changing the route.
  const before = page.viewportSize();
  const zoom = page.getByRole("group", { name: "Förstoring", exact: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await zoom.getByRole("button", { name: "Närbild", exact: true }).click();
  await panel.locator('[data-start="1/1"]').waitFor();
  await page.waitForFunction(() => {
    const ring = document.querySelector('[data-start="1/1"]')?.getBoundingClientRect();
    return ring && Math.abs(ring.left + ring.width / 2 - innerWidth / 2) < 3;
  });
  const size = await signal("1/1").boundingBox();
  check(size && size.width >= 24, "Närbilden gav inte signal 1/1 en tydlig träffyta.");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Närbilden gjorde sidan för bred.");
  await screenshot(page, "charlottendal-narbild");
  const writes = [];
  const listen = (request) => {
    if (request.method() === "POST") writes.push(request.method());
  };
  page.on("request", listen);
  await page.getByRole("button", { name: "Mjuk", exact: true }).press("Enter");
  await panel.locator('[data-goal="1/11"]').waitFor();
  const frame = page.locator(".stv-ram:has(svg.stv-panel)");
  const ring = await panel.locator('[data-start="1/1"]').boundingBox();
  const box = await frame.boundingBox();
  check(ring && box && ring.x >= box.x && ring.y >= box.y && ring.x + ring.width <= box.x + box.width && ring.y + ring.height <= box.y + box.height, "Vald start syns inte i Mjuk.");
  check(await panel.getAttribute("data-form") === "soft", "Mjuk form saknas.");
  const overview = page.getByRole("button", { name: "Översikt av hela stationen" });
  const outline = overview.locator("svg rect");
  for (const key of ["End", "Home"]) {
    await overview.press(key);
    await page.waitForFunction(end => {
      const frame = document.querySelector(".stv-ram:has(svg.stv-panel)");
      const box = document.querySelector(".stv-oversikt svg").viewBox.baseVal;
      const seen = document.querySelector(".stv-oversikt rect").getBBox();
      return seen.width > 0 && seen.width < box.width && (end
        ? Math.abs(seen.x + seen.width - box.x - box.width) < 1 && Math.abs(frame.scrollWidth - frame.scrollLeft - frame.clientWidth) <= 1
        : Math.abs(seen.x - box.x) < 1 && frame.scrollLeft <= 1);
    }, key === "End");
  }
  await overview.click();
  check(await frame.evaluate(e => e.scrollLeft > 0 && e.scrollLeft + e.clientWidth < e.scrollWidth), "Klick i översikten gick inte till mitten.");
  check(await outline.count() === 1, "Översikten ska ha en enda ram.");
  await panel.locator('[data-start="1/1"]').waitFor();
  await page.getByRole("button", { name: "Schematisk", exact: true }).click();
  await panel.locator('[data-goal="1/11"]').waitFor();
  page.off("request", listen);
  check(!writes.length, "Ett byte av form skickade en order.");
  await zoom.getByRole("button", { name: "Hela stationen", exact: true }).click();
  check(await overview.count() === 0, "Hela stationen ska vara fri från översikten.");
  await page.setViewportSize(before);
  await panel.locator('[data-start="1/1"]').waitFor();
  await signal("1/11").press("Enter");
  await page.locator(".stv-svar", { hasText: "Tågväg 1/1 → 1/11 lagd" }).waitFor();
  const state = await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json();
  const segments = state.routes.map((r) => [r.start, r.end].join("–")).sort();
  check(segments.join(", ") === "1/1–1/5, 1/5–1/7, 1/7–1/9, 1/9–1/11", `Fel väg genom Charlottendal. Fick ${segments.join(", ")}`);
  await screenshot(page, "charlottendal-genom-stationen");
  console.log("Alla signalknappar i Charlottendal och Träkvista nåddes i 59, 85 och 95. Fyra delar lades från 1/1 till 1/11.");
}

const errors = [];
const started = Date.now();
const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
try {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1600, height: 1100 } });
  const page = await context.newPage();
  await page.clock.install();
  page.on("pageerror", (error) => errors.push(String(error)));

  // 1. Första start, och Studio › Rita med vägarna in (STUDIO-01). Utan TrainMeet CAD är
  //    Ladda upp ritning grå med skälet, och Rita fungerar ändå (CAD6).
  await firstStart(page);
  await versionList(page, TKL, screenshot);
  await planWays(page, TKL, screenshot);
  await page.getByRole("heading", { name: "Rita", exact: true }).waitFor();
  check(await page.getByRole("button", { name: "Ladda upp ritning", exact: true }).isDisabled(), "Ladda upp ritning går att välja utan CAD.");
  await page.locator("p.ladda-gra").waitFor();
  await page.getByText("Ny ritning", { exact: true }).waitFor();

  await layoutEditor(page, TKL);
  await delayedSave(page);
  await keyboardTrack(page);

  // 2. Linjen från A till B: två röda punkter, en i var ände, tills utfarterna sätts (RS7).
  await drawTrack(page, [2, 4], [30, 4]);
  await page.waitForFunction(() => document.querySelectorAll('svg.rita-rutnat circle[data-loose="ja"]').length === 2);
  await screenshot(page, "linjen-roda-punkter");
  await tool(page, "Linjeutfart");
  await click(page, 2, 4);
  await click(page, 30, 4);
  check((await loose(page)) === 0, "Utfarterna tog inte bort de röda punkterna.");

  // Växel 1 med avvikande ben ↘ till spår 2, växel 2 med ↗ till ett stickspår.
  await tool(page, "Växel");
  await page.getByRole("button", { name: "Avvikande ↘" }).click();
  await click(page, 8, 4);
  await page.getByRole("button", { name: "Avvikande ↗" }).click();
  await click(page, 24, 4);
  await drawTrack(page, [11, 7], [20, 7]);
  check((await loose(page)) === 2, `Två ändar ska vara röda, är ${await loose(page)}.`);
  await screenshot(page, "vaxlarna");
  await tool(page, "Stoppbock");
  await click(page, 20, 7);
  await click(page, 27, 1);
  check((await loose(page)) === 0, "Stoppbockarna tog inte bort de röda punkterna.");
  // Spårspärren 3 på stickspåret från växel 2, mellan växeln och stoppbocken (TKL129).
  await tool(page, "Spårspärr");
  await click(page, 26, 2);
  await grid(page).locator('g[data-derailer="3"]').waitFor();
  check((await loose(page)) === 0, "Spårspärren gav röda punkter.");

  // Fyra signaler: infarterna A1 och B1, utfarterna 1V och 1Ö på spår 1.
  await signal(page, 5, 4, "east", "A1");
  await signal(page, 27, 4, "west", "B1");
  await signal(page, 10, 4, "west", "1V");
  await signal(page, 22, 4, "east", "1Ö");

  // Stationsspår 1 och 2.
  await tool(page, "Markera");
  for (const row of [4, 7]) {
    await click(page, 16, row);
    await page.getByRole("button", { name: "Gör till stationsspår" }).click();
  }
  await grid(page).locator("g.sparbeteckning", { hasText: "2" }).waitFor();

  // 3. Vägarna räknas fram ur ritningen (STUDIO-16) och lyser på ritningen vid ett klick.
  const routes = page.getByRole("region", { name: "Vägar" });
  await routes.getByRole("button", { name: "A1 → 1Ö" }).waitFor({ timeout: 15_000 });
  for (const name of ["A1 → Stoppbock 1", "B1 → 1V", "1Ö → Stoppbock 2"]) {
    check(await routes.getByRole("button", { name }).count(), `Vägen ${name} saknas.`);
  }
  await routes.getByRole("button", { name: "A1 → 1Ö" }).click();
  check((await grid(page).locator("polyline[data-lit]").count()) >= 3, "Tågvägen A1 → 1Ö lyser inte på ritningen.");
  await page.getByText("Inga problem: ritningen kan användas.").waitFor();
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  await screenshot(page, "ritad-station");
  await failedSave(page);
  await sharedLever(page);
  await twoWindows(page);

  // 4. Använd ritningen: den blir stationens modell, och Ställverket kör den.
  await page.getByRole("button", { name: "Använd ritningen" }).click();
  await page.getByText("Används i Ställverket", { exact: true }).waitFor();
  await screenshot(page, "anvand");
  await wiring(page, TKL, screenshot);

  // 5. Tågvägen A1 → 1Ö i Ställverket.
  await page.goto(`${TKL}/`);
  const panel = page.locator("svg.stv-panel");
  await panel.waitFor();
  await page.getByText("Nivå 2", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Signal A1", exact: true }).click();
  await panel.locator('circle[data-start="A1"]').waitFor();
  await panel.getByRole("button", { name: "Signal 1Ö", exact: true }).click();
  await page.getByRole("button", { name: /^Tågväg A1 → 1Ö/ }).waitFor();
  check((await panel.locator('g[data-signal="A1"]').getAttribute("data-aspect")) === "proceed", "A1 visar inte kör.");
  await screenshot(page, "stallverket-tagvag");

  // Ett rutnät från Rita får egna signaltexter på rätt sida om symbolerna (STD-15).
  const originalSize = page.viewportSize();
  for (const skin of ["95", "85"]) {
    await page.getByRole("group", { name: "Skal" }).getByRole("button", { name: skin, exact: true }).click();
    await page.locator(`svg.stv-panel.skal-${skin}`).waitFor();
    for (const size of [{ width: 390, height: 844 }, originalSize]) {
      await page.setViewportSize(size);
      await page.evaluate(() => document.fonts.ready);
      const gaps = await panel.evaluate((svg) => {
        return ["A1", "1Ö", "1V", "B1"].map((name) => {
          const text = svg.querySelector(`text[data-signal-id="${name}"]`).getBoundingClientRect();
          const signal = svg.querySelector(`g[data-signal="${name}"]`).getBoundingClientRect();
          const gap = name === "1V" || name === "B1" ? text.top - signal.bottom : signal.top - text.bottom;
          return { name, gap };
        });
      });
      for (const { name, gap } of gaps) {
        check(gap > 0, `Texten ${name} går in i symbolen i ${skin} vid ${size.width} px (${gap} px).`);
      }
      check((await panel.locator('g[data-signal="A1"]').getAttribute("data-aspect")) === "proceed", "Skalbytet ändrade A1.");
    }
    await screenshot(page, `signaltext-${skin}`);
  }

  // 5b. Sidoskyddet (TKL129, STV-20): tågvägen B1 → 1V går rakt förbi växel 2, så spårspärren 3 på
  //     stickspåret läggs på och låses som skydd, gul på panelen. Först löses A1 → 1Ö ut, som korsar.
  const derailer = panel.locator('g[data-derailer="3"]');
  await derailer.waitFor();
  check((await derailer.getAttribute("data-protection")) === null, "Spårspärren 3 är gul fast ingen väg behöver den.");
  const laid = await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json();
  for (const route of laid.routes) {
    const done = await page.request.post(`${TKL}/api/tkl/1/stallverk/release`, { data: { route: route.id } });
    check(done.ok() && (await done.json()).accepted, `Tågvägen ${route.id} löstes inte ut.`);
  }
  await page.getByRole("button", { name: /^Tågväg A1 → 1Ö/ }).waitFor({ state: "detached" });
  await panel.getByRole("button", { name: "Signal B1", exact: true }).click();
  await panel.locator('circle[data-start="B1"]').waitFor();
  await panel.getByRole("button", { name: "Signal 1V", exact: true }).click();
  await page.getByRole("button", { name: /^Tågväg B1 → 1V/ }).waitFor();
  await panel.locator('g[data-derailer="3"][data-protection="3"][data-position="-"]').waitFor();
  const guarded = await (await page.request.get(`${TKL}/api/tkl/1/stallverk`)).json();
  check(guarded.switches["3"]?.position === "-" && guarded.switches["3"]?.protection === true, `Spårspärren 3 ligger inte på som skydd: ${JSON.stringify(guarded.switches["3"])}`);
  await page.locator(".stv-svar", { hasText: /Tågväg B1 → 1V lagd: 2 \+, 3 [−-]/ }).waitFor();
  const title = await panel.getByRole("button", { name: "Spårspärr 3", exact: true }).locator("title").textContent();
  check(/på/.test(title ?? "") && /skydd/i.test(title ?? ""), `Spårspärren 3 säger inte att den ligger på som skydd: ${title}`);
  check((await panel.locator('g[data-signal="B1"]').getAttribute("data-aspect")) === "proceed", "B1 visar inte kör.");
  await screenshot(page, "stallverket-sparsparr");

  // 6. Dela stationen (#87 del b): spår 2 och benet dit från växel 1 blir delen Lastplatsen.
  await dela(page);
  await localRelease(page, TKL, screenshot);
  await changePlan(page, TKL, screenshot);
  await versionOfModel(page, TKL);
  await falt(page);
  await signaler(page);
  await borderView(page, TKL, screenshot);
  await versionChoice(context, TKL, screenshot);
  await stationCards(context, TKL, screenshot);
  await engelska(context, {
    base: TKL, screenshot, name: "rita",
    paths: [
      "/", "/studio", "/studio/sparplan", "/studio/rita", "/studio/rita/cad", "/studio/rita/ritning", "/studio/dela", "/studio/koppla-in",
      "/studio/prova", "/studio/installningar/stream-deck", "/studio/installningar/fjarrstyrning", "/installningar", "/installningar/molnet",
      "/installningar/ljud", "/installningar/utseende", "/installningar/pin", "/installningar/uppdatering", "/del/lastplatsen", "/fjarr",
    ],
  });
  check(!errors.length, `Fel i sidan: ${errors.join("; ")}`);
  console.log(`Rita i TKL: stationen ritades, togs i bruk och tågvägen A1 → 1Ö lades i Ställverket på ${Math.round((Date.now() - started) / 1000)} s.`);
  console.log("Sidoskyddet: tågvägen B1 → 1V lade spårspärren 3 på stickspåret på och låste den gul som skydd, och släppte den när vägen löstes ut.");
  console.log("Dela stationen: Lastplatsen fick spår 2, gränsväxeln 1 och gatan till 2; Använd väntade med 409 medan tågvägen låg, och gatan lades på /del/lastplatsen.");
} catch (error) {
  if (error instanceof ProvFel) {
    console.error(`Provet misslyckades: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
