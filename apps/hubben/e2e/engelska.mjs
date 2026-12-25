// Hubbens sidor på engelska (ST10). Körs sist, mot hubben som de andra proven har använt: en egen
// träff läses in, publiceras och körs, och varje sida i Planering och Trafikledningen går igenom i
// datorns och mobilens bredd med engelska valt. Sist träffens skärmar med var och en av sina vyer.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { engelskSida } from "../../design/e2e/engelska.mjs";
import { en as planering } from "../../planering/src/engelska.ts";
import { en as skarmar } from "../../skarmar/src/engelska.ts";
import { en as trafikledning } from "../../trafikledning/src/engelska.ts";
import { en as ramen } from "../src/engelska.ts";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const SHOTS = process.env.PROV_BILDER;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const only = (process.env.PROV_SIDOR ?? "").split(",").filter(Boolean);

/** Namn: hubbens eget, signaturen Ons och planens spår. */
const NAMN = /^Hubben$|^Ons$|^\d+ · Industrispår$/;

const DRIFT = "/api/drift/1";
const ENGLISH = () => window.localStorage.setItem("trainmeet.language", "en");

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
try {
  // Webbläsaren är på svenska: valet av språk gäller före webbläsarens.
  const context = await browser.newContext({ baseURL, locale: "sv-SE", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(ENGLISH);
  const post = async (path, options) => {
    const answer = await context.request.post(path, options);
    assert.ok(answer.ok(), `${path} ${answer.status()}`);
    return answer.json();
  };
  await post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
  const get = async (path) => {
    const answer = await context.request.get(path);
    assert.ok(answer.ok(), `${path} ${answer.status()}`);
    return answer.json();
  };
  const created = await post("/api/planering/1/meets", { data: { name: `English ${Date.now()}`, first_date: "2026-10-30", last_date: "2026-11-01" } });
  const meet = created.meet.id;
  const { source, review } = await post(`/api/planering/1/meets/${meet}/sources`, {
    data: await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    params: { name: "varnamo.json.gz" },
    headers: { "Content-Type": "application/octet-stream" },
  });
  await post(`/api/planering/1/meets/${meet}/sources/${source.id}/apply`, { data: review });
  // Träffen körs: några tåg är ute, två ändringar gäller och två klienter väntar.
  await post(`/api/planering/1/meets/${meet}/versions`, { data: { revision: (await get(`/api/planering/1/meets/${meet}`)).revision } });
  const before = await context.request.get(`${DRIFT}/now`);
  const expected_run = before.ok() ? (await before.json()).run_key : null;
  await post(`${DRIFT}/start`, { data: { meet, version: 1, traffic_day: "fri", expected_run } });
  await post(`${DRIFT}/clock`, { data: { action: "jump", time: "17:50" } });
  const plan = await get(`${DRIFT}/package`);
  const train = plan.trains.find((one) => one.number === "4103").id;
  await post(`${DRIFT}/changes`, { data: { change: { kind: "times", train, minutes: 7 } } });
  await post(`${DRIFT}/changes`, { data: { change: { kind: "cancel", train: plan.trains.find((one) => one.number === "102").id } } });
  const { code } = await get(`${DRIFT}/connect`);
  for (const [kind, name] of [["tmbox_app", "Box A"], ["tkl", "Tower"]]) {
    await post("/api/station/1/connect", { data: { kind, name, software: "TrainMeet", code } });
  }
  // Träffarna från de andra proven heter vad proven har döpt dem till, som Standardspår i Lekby.
  const meets = new Set((await get("/api/planering/1/meets")).map((one) => one.meet.name));
  const theirs = { test: (text) => NAMN.test(text) || meets.has(text) };
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));

  const look = async (page, en, name, width) => {
    await engelskSida(page, en, `${name} vid ${width} px`, theirs).catch((error) => errors.push(error.message));
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `engelska-${width}-${name.replaceAll("/", "-").replace(/^-/, "") || "start"}.png`), fullPage: true });
  };
  const PLANERING = ["/planering", ...["data", "bana", "graf", "versioner", "forarna", "klockan"].map((tab) => `/planering/${meet}/${tab}`)];
  const TRAFIKLEDNING = ["/", "/deltagare", "/drift", "/drift/klienter", "/drift/logg", "/drift/forare", "/provbanan", "/installningar"];
  const walk = async (page, en, paths, state = "") => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const path of paths) {
        const name = path.replace(meet, "träffen") + state;
        if (only.length && !only.includes(name)) continue;
        await page.goto(path);
        await page.locator("main").first().waitFor();
        // Sidorna frågar Hubben om och om igen, så nätet blir aldrig tyst.
        await page.waitForTimeout(1200);
        await look(page, en, name, width);
      }
    }
  };
  await walk(page, { ...ramen, ...planering }, PLANERING);
  await walk(page, { ...ramen, ...trafikledning }, TRAFIKLEDNING);
  // Byt medan ett nytt hubbnamn skrivs. Inget ska skickas eller laddas om.
  await page.goto("/installningar");
  const hubName = page.locator("#hub-name");
  await hubName.fill("Nytt namn 42");
  const navigations = [];
  const writes = [];
  page.on("framenavigated", frame => navigations.push(frame.url()));
  page.on("request", r => { if (r.method() !== "GET") writes.push(r.url()); });
  for (const [button, lang, heading] of [["Svenska", "sv", "Namn och version"], ["English", "en", "Name and version"]]) {
    await page.locator("#hubben").getByRole("button", { name: button }).click();
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), lang);
    assert.equal(await hubName.inputValue(), "Nytt namn 42");
    assert.ok(await page.locator("#hub-rename").isEnabled());
  }
  assert.deepEqual(navigations, []);
  assert.deepEqual(writes, []);
  // Den som inte är inloggad ser träffens sidor och vägen in.
  const guest = await browser.newContext({ baseURL, locale: "sv-SE" });
  await guest.addInitScript(ENGLISH);
  const visitor = await guest.newPage();
  visitor.on("pageerror", (error) => errors.push(error.message));
  await walk(visitor, { ...ramen, ...trafikledning }, ["/", "/deltagare", "/drift", "/installningar"], " (utloggad)");

  // Skärmarna: Anslut skärmen, väntan och vyerna, på en TV.
  const tv = await browser.newContext({ baseURL, locale: "sv-SE", viewport: { width: 1920, height: 1080 } });
  await tv.addInitScript(ENGLISH);
  const screen = await tv.newPage();
  screen.setDefaultTimeout(20000);
  screen.on("pageerror", (error) => errors.push(error.message));
  await screen.goto("/skarm");
  await screen.locator("#login").waitFor();
  await look(screen, skarmar, "/skarm", 1920);
  await screen.locator("#name").fill("TV");
  await screen.locator("#code").fill(code);
  for (const [button, text] of [["Svenska", "Anslut skärmen"], ["English", "Connect the screen"]]) {
    await screen.locator("#login").getByRole("button", { name: button }).click();
    await screen.getByRole("heading", { name: text }).waitFor();
    assert.equal(await screen.locator("#name").inputValue(), "TV");
    assert.equal(await screen.locator("#code").inputValue(), code);
  }
  await screen.locator("#login-form button").click();
  await screen.locator("#waiting").waitFor();
  await look(screen, skarmar, "/skarm väntar", 1920);
  const tvRow = (await get(`${DRIFT}/clients`)).find((client) => client.kind === "screen" && client.name === "TV");
  for (const view of ["clock", "clock_digital", "tracks", "graph", "overview"]) {
    await post(`${DRIFT}/clients/view`, { data: { client_id: tvRow.client_id, view } });
    await screen.locator("#waiting").waitFor({ state: "detached" });
    await screen.waitForTimeout(3000);
    await look(screen, skarmar, `/skarm ${view}`, 1920);
  }
  if (errors.length) throw new Error(`Fel på de engelska sidorna:\n${errors.join("\n")}`);
  console.log("Hubbens sidor är på engelska i datorns och mobilens bredd.");
} finally {
  await browser.close();
}
