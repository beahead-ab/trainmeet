// Inställningar › Träffen, H26, H27 and TKL101. Only the local application is
// used here. All replies from TKL including the list of meets are fixtures.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = process.env.PROV_TKL ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL(process.env.PROV_TKL ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const dir = process.env.PROV_BILDER;
if (dir) mkdirSync(dir, { recursive: true });

const address = "http://trainmeet.local";
const meet = "Grimslöv 2027";
const station = { name: "Exempelby", station_id: "exempelby", level: 0 };
const home = { place: "eby", code: "Eby", name: station.name };
const hub = { address, name: "Hubben", meet, nearby: true };
const remote = { address: "https://hubben.invalid", name: "Höstträffen", nearby: false, meet: "Höstträffen" };
const relay = { name: meet, way: "relay", address: "https://hubben.invalid/relay/ett", hub_name: "Träffens Pi" };
const approved = { connected: true, address, hub_name: meet, status: "approved", place: home.place, places: ["eby", "lil"],
  parts: [{ part: "Lillmon", place: "lil", status: "approved" }], outside_version: 3 };
const waiting = { ...approved, status: "waiting", place: null, places: [],
  parts: [{ ...approved.parts[0], status: "waiting" }] };

async function run(kind) {
  const page = await browser.newPage({ locale: "sv-SE", colorScheme: "dark", viewport: { width: 1920, height: 1200 } });
  page.setDefaultTimeout(7500);
  await page.clock.install();
  const errors = [], sent = [], answers = [];
  page.on("pageerror", error => errors.push(error.message));
  const login = kind === "cloud";
  const partial = { ...approved, place: null, places: ["lil"] };
  const initial = {
    manual: { connected: false }, cloud: { connected: false }, local: { connected: false },
    revoked: { ...waiting, status: "revoked" }, refused: { ...waiting, status: "refused" },
    part: partial, offline: approved, long: approved,
  };
  const start = kind === "long" ? { ...station, name: "M".repeat(40), station_id: "a".repeat(80) } : station;
  const snapshot = {
    place: { ...home, name: start.name }, context: { meet_id: "grimslov", version: 1, game_day: 1, epoch: 0 },
    place_revision: 1, clock: { time: "14:02", seconds: 50520, running: false, speed: 4, game_day: 1 },
    questions: [{ station_id: station.station_id, place: home.place, section: "bn", other_place: "oby",
      other_name: "Östby", alternatives: [{ exit: "BU", side: "right" }, { exit: "BN", side: "right" }], side: "right" }],
    track_questions: [{ place: home.place, station_id: station.station_id, track: "3a", reference: "val-3a",
      alternatives: [{ id: "3", label: "Spår 3" }, { id: "4", label: "Spår 4" }], suggested: "3" }],
  };
  const data = {
    state: { set_up: true, unlocked: true, software: "TKL", mode: login ? "cloud" : "local", login, station: start,
      account: login ? { person: "Provkonto", base: 3, changed: false, revision: "start", instance: "prov" } : null },
    studio: { draft: { ...start, exits: [], tracks: [] }, versions: [{ number: 3 }] },
    program: { installation: "manual", version: "0.1.0", state: "idle", connected: initial[kind].connected },
    connection: initial[kind],
    "konto/traffar": { meets: [relay] },
    hubs: [hub, remote],
    "places/eby": { snapshot, stale: kind === "offline", message: kind === "offline" ? "Kontakten bröts." : null },
  };
  let searches = 0, leaves = 0;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route("**/api/**", async route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (key.endsWith("/events")) return route.fulfill({ status: 204 });
    if (key === "hubs") {
      searches++;
      if (kind === "local" && searches === 1) return route.fulfill({ status: 503, json: { detail: "Det gick inte att söka." } });
    }
    if (key === "connection" && req.method() === "POST") {
      const body = req.postDataJSON();
      sent.push([body.address, !!body.code]);
      if (kind === "manual") await wait;
      data.connection = { ...waiting, address: body.address, relayed: login };
      return route.fulfill({ json: data.connection });
    }
    if (key === "connection" && req.method() === "DELETE") {
      leaves++;
      if (leaves === 1) return route.fulfill({ status: 503, json: { detail: "TKL kan inte svara just nu." } });
      data.connection = { connected: false };
      return route.fulfill({ json: data.connection });
    }
    if (req.method() === "POST" && (key === "places/eby/exits" || key === "places/eby/tracks")) {
      answers.push(req.postDataJSON());
      if (key.endsWith("/tracks")) snapshot.track_questions = [];
      else snapshot.questions = [];
      return route.fulfill({ json: data["places/eby"] });
    }
    if (req.method() !== "GET" || !Object.hasOwn(data, key)) errors.push(req.method() + " " + key);
    return route.fulfill({ json: data[key] ?? {} });
  });

  const button = name => page.getByRole("button", { name, exact: true });
  const image = async name => {
    if (dir) await page.screenshot({ path: join(dir, "anslut-" + name + ".png"), fullPage: true, animations: "disabled" });
  };
  const checkSize = async (width, height) => {
    await page.setViewportSize({ width, height });
    const dimensions = await page.locator(".anslut-kort").evaluateAll(items => items.map(el => {
      const { x, y, width, bottom } = el.getBoundingClientRect();
      return { x, y, width, bottom };
    }));
    assert.equal(dimensions.length, 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), kind + " " + width);
    const [hub, station, client, questions] = dimensions;
    if (width > 1120) {
      assert.equal(hub.y, station.y);
      assert.equal(client.y, questions.y);
      assert.equal(client.bottom, questions.bottom);
      if (width === 1920 && kind === "local") {
        assert.ok(Math.abs(hub.x - 294) < 3 && Math.abs(hub.width - 788) < 3);
        assert.ok(Math.abs(client.y - 570) < 22 && Math.abs(client.bottom - 1174) < 4);
      }
    } else {
      assert.ok(hub.bottom < station.y && station.bottom < client.y && client.bottom < questions.y);
    }
  };
  await page.goto(new URL("/installningar", url).href);
  await page.evaluate(() => document.fonts.ready);
  const leaving = button("Koppla från");
  if (kind === "cloud") {
    await button("Välj").press("Enter");
    await page.getByLabel("Kod", { exact: true }).fill("123456");
    await button("Anslut").press("Enter");
    await page.getByText("Genom molnhubbens relä till Pi:n som leder träffen.").waitFor();
    assert.deepEqual(sent, [[relay.address, true]]);
    assert.equal(searches, 0);
    await checkSize(390, 844);
  } else if (kind === "manual") {
    await button("Välj Höstträffen").press("Enter");
    const code = page.getByLabel("Kod", { exact: true });
    assert.ok(await code.evaluate(el => el === document.activeElement));
    await code.fill("123456");
    const form = page.locator(".anslutning form");
    const pending = page.waitForRequest(req => req.method() === "POST");
    await code.press("Enter");
    await pending;
    await form.evaluate(el => el.requestSubmit());
    assert.ok(await button("Anslut").isDisabled());
    release();
    await leaving.waitFor();
    assert.deepEqual(sent, [[remote.address, true]]);
    assert.equal(await code.count(), 0);
  } else if (kind === "local") {
    await page.getByText("Det gick inte att söka.").waitFor();
    await button("Leta igen").press("Enter");
    await button("Anslut till " + meet).press("Enter");
    await page.getByRole("heading", { name: "Väntar på godkännande" }).waitFor();
    assert.deepEqual(sent, [[address, false]]);
    assert.equal(searches, 2, "En sökning per tryck på Leta igen");
    assert.equal(await page.locator(".anslut-fragor button").count(), 0);
    await checkSize(1920, 1200);
    await image("vantar");
    data.connection = approved;
    await page.clock.fastForward(3100);
    await button("BU").waitFor();
    await checkSize(1920, 1200);
    await image("godkand");
    const choice = page.getByRole("combobox", { name: /planens spår 3a/ });
    assert.equal(await choice.inputValue(), "", "Det tidigare svaret är inget nytt val");
    await choice.press("ArrowDown");
    await button("Koppla Exempelby · planens spår 3a").press("Enter");
    await choice.waitFor({ state: "detached" });
    await button("BU").press("Enter");
    await page.getByText("Inga frågor just nu.").waitFor();
    assert.deepEqual(answers, [
      { station_id: "exempelby", track: "3a", reference: "val-3a", track_id: "3" },
      { section: "bn", exit: "BU" },
    ]);
    await leaving.press("Enter");
    await page.getByRole("alert").filter({ hasText: "TKL kan inte svara" }).waitFor();
    assert.equal(leaves, 1);
    await leaving.press("Enter");
    await button("Leta igen").waitFor();
    assert.equal(leaves, 2);
    assert.equal(await leaving.count(), 0);
  } else if (kind === "offline" || kind === "long") {
    await button("BU").waitFor();
    if (kind === "offline") {
      assert.ok(await button("BU").isDisabled());
      assert.ok(await page.getByRole("combobox").isDisabled());
      await page.getByText(/Vänta på kontakt/).waitFor();
    }
    for (const width of [1920, 1280, 1121, 960, 820, 390, 320]) {
      await checkSize(width, width > 1440 ? 1200 : 844);
      if (kind === "offline" && width === 390) await image("avbrott");
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await checkSize(320, 844);
    if (kind === "offline") {
      data["places/eby"].stale = false;
      await page.clock.fastForward(10500);
      await page.getByText(/Vänta på kontakt/).waitFor({ state: "detached" });
      assert.ok(await button("BU").isEnabled());
      assert.ok(await page.getByRole("combobox").isEnabled());
      assert.deepEqual(answers, []);
    }
  } else {
    await leaving.waitFor();
    if (kind === "part") {
      await page.getByText("Ingen godkänd plats för stationen").waitFor();
      await page.getByRole("link", { name: "Ställverket", exact: true }).first().press("Enter");
      await page.getByText(/saknar godkännande för stationens egen/).waitFor();
    } else {
      await page.getByRole("heading", { name: kind === "revoked" ? "Återkallad" : "Nekad" }).waitFor();
    }
    assert.equal(searches, 0);
  }
  assert.deepEqual(errors, [], kind);
  await page.close();
}

try {
  for (const kind of ["local", "manual", "cloud", "revoked", "refused", "part", "offline", "long"]) await run(kind);
  console.log("Träffnätet, kod, moln, nekad, återkallad, del, frågor före och efter avbrott, 320–1 920 pixlar.");
} finally {
  await browser.close();
  await server?.httpServer.close();
}
