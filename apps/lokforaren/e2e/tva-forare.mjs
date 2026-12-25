// Webbläsarprovet för Lokföraren (#81 del b, LOK-15): två telefoner och trafikledningen mot en
// hubb med Provbanan som hubbens träff, i en riktig Chrome.
//
//   PROV_ADRESS=http://127.0.0.1:8080 CHROME_PATH=/opt/pw-browsers/chromium node apps/lokforaren/e2e/tva-forare.mjs
//
// PROV_ADRESS är hubbens adress och PROV_PIN hubbens PIN (482915 som i CI:s övriga prov);
// PROV_BILDER en mapp för skärmbilderna. Kör bara på en egen Provbana med testdata.
// Provet flyttar träffklockan och ändrar förarnas inställningar.
//
// Trafikledningen läser QR-kodens adress under Förare. Två telefoner öppnar den, skriver namn och
// nivå (LOK-01, LOK-16). Båda vill ha tjänst 1: den första får den, och den andra får beskedet
// att den är tagen (LOK-40) och tar tjänst 4. Den första säger Försenad (LOK-23),
// checkar in och anmäler Framme (LOK-39). Trafikledningen ser det i Förare, Nu och Logg.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = (process.env.PROV_ADRESS ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
const PIN = process.env.PROV_PIN ?? "482915";
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "sv-SE" };

class ProvFel extends Error {}

function check(condition, message) {
  if (!condition) throw new ProvFel(message);
}

let shot = 0;
async function screenshot(page, name) {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: join(SHOTS, `${String(shot).padStart(2, "0")}-${name}.png`) });
}

/** The dispatcher: the hub set up, logged in with its PIN, Provbanan running with the clock. */
async function dispatcher(browser) {
  const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1280, height: 900 } });
  const api = context.request;
  await api.post(`${BASE}/api/hub/setup`, { data: { name: "Hubben", pin: PIN } }); // already set up: refused, and that is fine
  const login = await api.post(`${BASE}/api/hub/login`, { data: { pin: PIN } });
  check(login.ok(), `Trafikledningen kom inte in med PIN-koden (${login.status()}).`);
  if (!(await api.get(`${BASE}/api/drift/1/now`)).ok()) {
    const started = await api.post(`${BASE}/api/drift/1/start`, { data: { version: 1 } });
    check(started.ok(), `Träffen startade inte (${started.status()}).`);
  }
  const now = await (await api.get(`${BASE}/api/drift/1/now`)).json();
  check(now.meet_id === "provbanan", "Förarprovet kräver en egen Provbana.");
  if (!now.clock.running) await api.post(`${BASE}/api/drift/1/clock`, { data: { action: "start" } });
  // A run before this one may have left drivers on the services: the dispatcher takes them back.
  const before = await (await api.get(`${BASE}/api/drift/1/drivers/overview`)).json();
  for (const row of before.drivers ?? []) {
    if (row.service) await api.post(`${BASE}/api/drift/1/drivers/take-back`, { data: { driver: row.driver.id } });
  }
  const joining = await api.get(`${BASE}/api/drift/1/drivers/connect`);
  check(joining.ok(), `Förare i Drift gav ingen QR-kod (${joining.status()}).`);
  const { url, code } = await joining.json();
  check(url.endsWith(`/lokforaren/#kod=${code}`), `QR-kodens adress är fel: ${url}`);
  return { context, api, address: `${BASE}/lokforaren/#kod=${code}` };
}

/** A phone opens the QR address and comes in with a name and a level. */
async function phone(browser, address, name, level, errors) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${name}: ${error}`));
  await page.goto(address);
  await page.getByRole("heading", { name: "Vad heter du?" }).waitFor();
  await page.getByLabel("Namn").fill(name);
  await page.getByRole("button", { name: level, exact: true }).click();
  await screenshot(page, `kom-in-${name}`);
  await page.getByRole("button", { name: "Börja köra" }).click();
  await page.getByRole("heading", { name: "Välj tjänst" }).waitFor();
  check(!page.url().includes("kod="), "Koden ligger kvar i adressen.");
  return page;
}

async function search(page, number) {
  await page.getByRole("searchbox").fill(number);
  await page.getByText(`Träff på numret ${number}`).waitFor();
}

// Båda trycker medan tjänsten är ledig. Håll kvar Bos anrop i nätet så att Annas
// kommer fram först, oavsett när listan med lediga tjänster uppdateras (LOK-40).
async function sameService(anna, bo) {
  const claim = "**/api/drift/1/drivers/claim";
  const release = Promise.withResolvers();
  await bo.route(claim, async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const choose = page => page.getByRole("button", { name: "Det är min tjänst" }).click();
  async function bothChoose() {
    try {
      await Promise.all([bo.waitForRequest(claim), choose(bo)]);
      await choose(anna);
      await anna.getByRole("heading", { name: "Tjänst 1" }).waitFor();
    } finally {
      release.resolve();
    }
  }
  const [response] = await Promise.all([bo.waitForResponse(claim), bothChoose()]);
  check(response.status() === 409 && await response.headerValue("x-reason") === "service_taken",
    "Den andra telefonen fick inte svaret att tjänsten var tagen.");
  await bo.getByText("Tjänsten är tagen. Någon annan hann före.").waitFor();
  await screenshot(bo, "tagen");
}

// På linjen mellan Norrby och Åsen. Incheckningen visar föraren men ger ingen
// ankomst. Det gör först Framme när trafikledningen valt det (LOK-15, LOK-39).
async function arrival(anna, dispatcher, api) {
  const drift = BASE + "/api/drift/1";
  const clock = async data => {
    const r = await api.post(drift + "/clock", { data });
    check(r.ok(), "Kunde inte ställa träffklockan för tåg 101.");
  };
  const arrivals = async driver => {
    const log = await (await api.get(drift + "/log")).json();
    return log.filter(e => e.kind === "driver.arrived" && e.data.driver === driver && e.data.counted);
  };
  const label = /Förarens Framme som ankomst/;
  const setting = dispatcher.getByRole("checkbox", { name: label });
  const original = await setting.isChecked();
  async function setArrival(enabled) {
    if (await setting.isChecked() === enabled) return;
    const [saved] = await Promise.all([
      dispatcher.waitForResponse(drift + "/drivers/settings"),
      setting.click(),
    ]);
    check(saved.ok() && (await saved.json()).settings.arrival === enabled, "Valet för Framme sparades inte.");
    await dispatcher.getByRole("checkbox", { name: label, checked: enabled }).waitFor();
  }
  await clock({ action: "stop" });
  try {
    await clock({ action: "jump", time: "06:06" });
    await setArrival(false);
    await anna.reload();
    const checkIn = anna.getByRole("button", { name: "Checka in · Åsen" });
    const arrived = anna.getByRole("button", { name: "Framme i Åsen" });
    const [checked] = await Promise.all([anna.waitForResponse(drift + "/drivers/checkin"), checkIn.click()]);
    check(checked.ok(), "Incheckningen nekades.");
    const driver = (await checked.json()).driver.id;
    await anna.getByText("Incheckad i Åsen 06:06").first().waitFor();
    await dispatcher.getByText(/Incheckad Åsen kl. 06:06/).first().waitFor();
    check(!(await arrivals(driver)).length, "Incheckningen räknades som ankomst.");
    check(!await arrived.isVisible(), "Telefonen erbjuder Framme fast det är avstängt.");
    await screenshot(anna, "incheckad-asen");
    await setArrival(true);
    await anna.reload();
    await arrived.waitFor();
    await screenshot(anna, "framme-i-asen");
    const [report] = await Promise.all([anna.waitForResponse(drift + "/drivers/framme"), arrived.click()]);
    check(report.ok() && report.request().postDataJSON().call === "t101-asn", "Ankomsten gällde fel besök.");
    check((await report.json()).driver.id === driver, "Ankomsten gällde en annan förare.");
    await checkIn.waitFor();
    await anna.reload();
    await checkIn.waitFor();
    check(!await arrived.isVisible(), "Ankomsten kan rapporteras igen efter omladdning.");
    const counted = await arrivals(driver);
    check(counted.length === 1 && counted[0].data.train_number === "101", "Förväntade en ankomst för tåg 101.");
    const logPage = await dispatcher.context().newPage();
    await logPage.goto(BASE + "/drift/logg");
    await logPage.getByText("Föraren: Framme, räknas som ankomst").first().waitFor();
    await screenshot(logPage, "framme-i-loggen");
    await logPage.close();
  } finally {
    try {
      await setArrival(original);
    } finally {
      await clock({ action: "start" });
    }
  }
}

// Kom in, som i lok/main.jpg. En egen gäst utan kaka. Simulera klockan och
// anslutningen här så att vi inte behöver stoppa den gemensamma Provbanan.
async function guest(browser) {
  const context = await browser.newContext({ ...PHONE, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(String(error)));
  const clock = { seconds: 4 * 3600 + 48 * 60, speed: 4, game_day: 1, running: true };
  let offline = false;
  await page.clock.install();
  await page.route("**/api/hub", route => route.fulfill({ json: { id_login: true, person: null } }));
  await page.route("**/api/drift/1/now", route => route.fulfill({ json: { name: "Höstträffen", clock, places: [] } }));
  await page.route("**/api/drift/1/drivers/me", route => route.fulfill({ status: 401, json: {} }));
  await page.route("**/api/drift/1/drivers/clock", route => offline ? route.abort() : route.fulfill({ json: { clock } }));
  await page.goto(`${BASE}/lokforaren/`);
  const name = page.getByLabel("Namn", { exact: true });
  const medium = page.getByRole("button", { name: "Medel" });
  const connected = page.getByText("Du är ansluten till träffen");
  await name.fill("Kim");
  await medium.click();
  await name.focus();
  await page.evaluate(() => document.fonts.ready);
  await screenshot(page, "kom-in-kim");
  const card = page.locator(".lok-traffkort");
  const colours = await card.evaluate(el => [el, el.querySelector(".tm-mono"), el.querySelector(".running"), el.querySelector(".running span")].map(node => getComputedStyle(node).color));
  check(colours[0] === colours[1] && colours[2] === "rgb(74, 212, 118)" && colours[2] === colours[3], "Klockan eller GÅR har tappat sin färg.");

  const rechecked = page.waitForResponse("**/api/drift/1/now");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await (await rechecked).finished();
  offline = true;
  await page.clock.fastForward(32000);
  await card.locator(".lost").waitFor();
  check(!(await connected.isVisible()), "Kortet visar både ansluten och ingen kontakt.");
  await page.setViewportSize({ width: 320, height: 640 });
  // The native input's preferred width depends on the platform and font.
  await name.evaluate(field => { field.size = 40; });
  await checkWidth(page, "sv");
  check(await card.evaluate(el => el.scrollWidth <= el.clientWidth), "Texten sticker ut på en smal skärm.");
  await screenshot(page, "kom-in-utan-kontakt");
  offline = false;
  clock.running = false;
  await page.clock.fastForward(10000);
  await card.locator(".stopped").waitFor();
  check(await connected.isVisible(), "Anslutningen visades inte när klockan svarade igen.");
  check((await name.inputValue()) === "Kim" && (await medium.getAttribute("aria-pressed")) === "true", "Namn eller nivå försvann vid återkomst.");
  for (const [language, heading] of [["da", "Hvad hedder du?"], ["nb", "Hva heter du?"], ["en", "What is your name?"], ["de", "Wie heißt du?"]]) {
    await page.locator(`button[lang="${language}"]`).click();
    await page.getByRole("heading", { name: heading }).waitFor();
    await checkWidth(page, language);
  }
  await page.reload();
  await page.getByRole("heading", { name: "Wie heißt du?" }).waitFor();
  await screenshot(page, "kom-in-de");
  await context.close();
}

async function checkWidth(page, language) {
  await page.locator(`html[lang="${language}"]`).waitFor();
  const outside = await page.evaluate(() => [...document.querySelectorAll("main, main button, main a, main select, main input:not(.lok-dold), .tm-sidhuvud")]
    .filter(el => el.getBoundingClientRect().right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1)
    .map(el => el.className || el.tagName));
  check(!outside.length, `För bred i ${language} vid ${page.viewportSize().width} px · ${outside.join(", ")}`);
}

/** Jag (lok/jag.jpg). Two names on one phone must not leave a stale
 * edit behind. Check the visible photo choice and the driver's state too. */
async function myChoices(page) {
  const rename = page.getByRole("button", { name: "Byt namn" });
  const name = page.getByRole("textbox", { name: "Namn", exact: true });
  const focused = button => button.evaluate(el => el === document.activeElement);
  await rename.press("Enter");
  check(await focused(name), "Byt namn tappade fokus.");
  await name.fill("Ändra inte");
  await name.press("Escape");
  await rename.waitFor();
  check(await focused(rename), "Efter Escape kom vi inte tillbaka till Byt namn.");
  await rename.press("Enter");
  check(await name.inputValue() === "Anna", "Det avbrutna namnet låg kvar.");
  await name.fill("Anna Ek");
  await name.press("Enter");
  await page.locator(".lok-jag b").filter({ hasText: "Anna Ek" }).waitFor();
  await rename.waitFor();
  check(await focused(rename), "Efter Spara kom vi inte tillbaka till Byt namn.");
  const picker = page.locator(".lok-jag input[type=file]");
  await picker.focus();
  check(await picker.evaluate(el => getComputedStyle(el.parentElement).outlineStyle === "solid"), "Fotovalet saknar synligt fokus.");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#175C90";
    ctx.fillRect(0, 0, 48, 48);
    ctx.fillStyle = "white";
    ctx.font = "24px sans-serif";
    ctx.fillText("A", 16, 34);
    return canvas.toDataURL().split(",")[1];
  });
  await picker.setInputFiles({ name: "ikon.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  const avatar = page.locator(".lok-jag img.lok-ikon");
  await avatar.waitFor();
  await avatar.evaluate(el => el.decode());
  await screenshot(page, "anna-ikon");
  await page.getByRole("button", { name: "Ta bort fotot" }).click();
  await avatar.waitFor({ state: "detached" });
  const current = page.locator('[role=radio][aria-checked=true]');
  for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft"]) {
    const before = await current.innerText();
    await current.press(key);
    const selected = page.locator('[role=radio][aria-checked=true][aria-disabled=false]:focus');
    await selected.waitFor();
    check(await selected.innerText() !== before, "Valet i Jag ändrades inte.");
  }
  await page.getByRole("radio", { name: "Inget", checked: true }).waitFor();
  await screenshot(page, "anna-val");
}

async function languages(page) {
  const setting = page.locator("select").filter({ has: page.locator('option[value="nb"]') });
  check(await setting.locator("option").count() === 5, "Jag saknar ett språk.");
  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    for (const code of ["da", "nb", "en", "de", "sv"]) {
      await setting.selectOption(code);
      await checkWidth(page, code);
      if (width === 320 && code === "de") await screenshot(page, "jag-de");
    }
  }
  await page.setViewportSize(PHONE.viewport);
}

const errors = [];
const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
try {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const { context, api, address } = await dispatcher(browser);

  // Två telefoner kommer in med QR-koden och vill båda ha tjänst 1.
  const anna = await phone(browser, address, "Anna", "Medel", errors);
  const bo = await phone(browser, address, "Bo", "Lätt", errors);
  await screenshot(anna, "listan");
  await search(anna, "1");
  await search(bo, "1");
  await screenshot(bo, "traff-pa-numret");
  await sameService(anna, bo);
  await anna.locator(".lok-nu").waitFor();
  await screenshot(anna, "korplanen");
  await anna.getByRole("button", { name: "Tjänstens kort" }).click();
  await anna.locator("#topologi").getByText("Norrby").waitFor();
  await anna.locator("#topologi").getByText("Sjövik").waitFor();
  await anna.locator(".lok-tidtabell").getByText("Norrby").first().waitFor();
  await anna.locator(".lok-tidtabell").getByText("Sjövik").first().waitFor();
  await screenshot(anna, "tjanstens-kort");
  await anna.locator("#topologi").evaluate(el => el.scrollIntoView({ block: "center" }));
  await screenshot(anna, "tjanstens-bana");
  await anna.getByRole("button", { name: "Till körplanen" }).click();
  await anna.locator(".lok-nu").waitFor();

  // Bo väljer i stället tjänst 4.
  await search(bo, "4");
  await bo.getByRole("button", { name: "Det är min tjänst" }).click();
  await bo.getByRole("heading", { name: "Tjänst 4" }).waitFor();
  await screenshot(bo, "tjanst-4");

  // Anna säger Försenad (LOK-23).
  await anna.getByRole("button", { name: "Säg till trafikledningen" }).click();
  await anna.getByRole("radio", { name: /Försenad/ }).click();
  await screenshot(anna, "sag-till");
  await anna.getByRole("button", { name: "Skicka: försenad" }).click();
  await anna.getByText(/Skickat \d\d:\d\d · Försenad/).waitFor();
  await screenshot(anna, "skickat");

  // Trafikledningen ser förarna, tjänsterna och meddelandet under Förare i Drift och i Nu.
  const overview = await (await api.get(`${BASE}/api/drift/1/drivers/overview`)).json();
  const holding = Object.fromEntries(overview.drivers.map((row) => [row.driver.name, row.service?.number ?? null]));
  check(holding.Anna === "1" && holding.Bo === "4", `Förare i Drift ser fel tjänster: ${JSON.stringify(holding)}`);
  check(overview.messages[0]?.kind === "delayed" && overview.messages[0]?.driver_name === "Anna", "Förare i Drift har inte Annas Försenad.");
  const now = await (await api.get(`${BASE}/api/drift/1/now`)).json();
  check(now.driver_messages.some((m) => m.kind === "delayed" && m.service_number === "1"), "Nu har inte meddelandet.");
  check(!JSON.stringify(now).includes("Anna"), "Nu är öppen och ska inte ha förarnas namn (B13).");
  const page = await context.newPage();
  await page.goto(`${BASE}/drift/forare`);
  await page.getByText(/\d\d:\d\d · Försenad/).first().waitFor();
  await page.getByText("Anna").first().waitFor();
  await screenshot(page, "trafikledningen");

  // Förare i appen: båda syns, på träffens nät med sina namn (LOK-27, LOK-37).
  await bo.getByRole("link", { name: "Förare" }).last().click();
  await bo.getByText("Anna").first().waitFor();
  await screenshot(bo, "forare");

  // Sökningen efter en tagen tjänst får inte dölja övriga i Förare (#646, #648).
  const tab = name => bo.getByRole("link", { name, exact: true }).last().click();
  await tab("Tåg");
  await search(bo, "1");
  const setState = async data => {
    const r = await anna.context().request.post(BASE + "/api/drift/1/drivers/me", { data });
    check(r.ok(), "Kunde inte byta Annas läge.");
  };
  await setState({ state: "waiting_start" });
  await tab("Förare");
  const away = bo.locator("section").filter({ has: bo.getByRole("heading", { name: "Inte på banan" }) });
  await away.locator("li").filter({ hasText: "Anna" }).getByText(/Inväntar start/).waitFor();
  const available = bo.locator(".lok-lankar button").filter({ hasText: /Lediga tjänster/ });
  await available.waitFor();
  await tab("Tåg");
  check(await bo.getByRole("searchbox").inputValue() === "1", "Sökningen nollställdes vid flikbyte.");
  await setState({ state: "pause" });
  await tab("Förare");
  await away.locator("li").filter({ hasText: "Anna" }).getByText(/Paus/).waitFor();
  await available.click();
  check(await bo.getByRole("searchbox").inputValue() === "", "Lediga tjänster visade sökningen.");
  await setState({ clear_state: true });

  // Håll kvar en riktig läsning från Bo tills han har lämnat träffen (#486).
  await bo.getByRole("link", { name: "Jag" }).last().click();
  await screenshot(bo, "jag");
  const held = Promise.withResolvers();
  await bo.route("**/api/drift/1/drivers/me", async route => {
    const response = await route.fetch();
    held.resolve({ route, response });
  }, { times: 1 });
  await bo.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const { route, response } = await held.promise;
  check(response.ok(), "Kunde inte läsa föraren innan han lämnade träffen.");
  await bo.getByRole("button", { name: "Lämna träffen", exact: true }).click();
  await bo.getByRole("button", { name: "Ja, lämna träffen" }).click();
  const join = bo.getByRole("heading", { name: "Vad heter du?" });
  await join.waitFor();
  const finished = bo.waitForEvent("requestfinished", request => request === route.request());
  await route.fulfill({ response });
  await finished;
  await bo.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await join.isVisible(), "Det sena svaret släppte in Bo igen.");
  check((await bo.getByLabel("Namn").inputValue()) === "", "Den tidigare förarens namn är kvar.");
  await screenshot(bo, "lamnat");
  await arrival(anna, page, api);
  await anna.getByRole("link", { name: "Jag" }).last().click();
  await anna.locator(".lok-installningar").waitFor();
  await languages(anna);
  await guest(browser);
  await myChoices(anna);

  check(errors.length === 0, `Fel i sidan:\n${errors.join("\n")}`);
  console.log("Lokföraren: två telefoner, en förare per tjänst. Trafikledningen ser Försenad, incheckningen och Framme.");
} catch (error) {
  console.error(error instanceof ProvFel ? `Provet gick inte igenom: ${error.message}` : error);
  for (const [index, context] of browser.contexts().entries()) {
    for (const page of context.pages()) await screenshot(page, `fel-${index}`).catch(() => undefined);
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
