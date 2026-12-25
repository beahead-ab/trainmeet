// The illustration tklapp/niva0.jpg, not a timetable. These are isolated display
// examples. The hub decides which trains may actually use a section together.
// With PROV_TKL use the container, otherwise the built app in Vite preview.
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

const place = { place: "eby", code: "Eby", name: "Exempelby", phone: "23" };
const west = { place: "vby", code: "Vby", name: "Västby", phone: "21" };
const east = { place: "oby", code: "Öby", name: "Östby", phone: "34" };
const draft = { station_id: place.place, name: place.name, tracks: ["1","2","3","4"].map(id => ({ id })), exits: [] };
const station = { ...draft, level: 0 };
const snapshot = {
  place, context: { meet_id: "grimslov", version: 1, game_day: 2, epoch: 0 }, place_revision: 1,
  clock: { time: "14:25", seconds: 51900, running: false, speed: 4, game_day: 2 },
  sections: [
    { section: "a", other_place: "vby", other_code: "Vby", tracks: "single", exit: "A", occupied: false },
    { section: "b", other_place: "oby", other_code: "Öby", tracks: "double", exit: "BN", occupied: false },
  ],
  neighbours: [west, east], all_places: [west, east, place, { place: "lim", code: "Li", name: "Lillmon", phone: "22" }],
  calls: [], clearances: [], on_the_way: [], have_left: [],
};
const view = { snapshot, stale: false, heard: null, message: null };
const values = {
  state: { mode: "local", software: "TKL", set_up: true, unlocked: true, station },
  studio: { draft, versions: [] },
  connection: { connected: true, status: "approved", place: place.place, hub_name: "Grimslöv 2027" },
  program: { installation: "manual", version: "0.1.0", state: "idle", connected: true },
  "places/eby": view,
};
const request = { clearance_id: "to-eby", call: "9715-oby", train_number: "9715", from_place: "oby", to_place: "eby", section: "b", status: "waiting", requested_at: "14:29", revision: 1, reminders: 0 };
const ask = { ...request, clearance_id: "to-vby", call: "41", train_number: "41", from_place: "eby", to_place: "vby", section: "a", requested_at: "14:31" };

// KLAR-04/05, FR17. Delay a real fetch in the browser and release it after
// another event. Each scenario starts with a single request to clear 9715.
async function latePicture(remote, scenario) {
  const page = await browser.newPage({ locale: "sv-SE" });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const problems = [], sent = [];
  page.on("pageerror", e => problems.push(e.message));
  const prefix = remote ? "fjarr/" : "";
  const resource = prefix + "places/eby";
  const sample = { ...snapshot, clearances: [{ ...request }], on_the_way: [], have_left: [], calls: [], driver_messages: [] };
  const here = {
    ...values, state: remote ? { ...values.state, remote: { name: "Väster" } } : values.state,
    fjarr: { controls: ["eby", "vby"], offers: [], overview: null },
    [resource]: { ...view, snapshot: sample },
    "fjarr/places/vby": { ...view, snapshot: { ...sample, place: west, sections: [], clearances: [], neighbours: [place] } },
  };
  let delay, release, reads = 0;
  let fault = scenario === "first" ? "network" : null;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/api/**", async route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (key.endsWith("/events")) return route.fulfill({ status: 204 });
    if (key === prefix + "commands" && req.method() === "POST") {
      const command = req.postDataJSON();
      sent.push([command.place, command.action, command.payload.approved]);
      sample.clearances[0].status = "approved";
      sample.place_revision++;
      if (scenario === "uncertain") {
        fault = "network";
        return route.abort("connectionreset");
      }
      if (scenario === "lost") return route.fulfill({ status: 503, json: { detail: "Svaret försvann." } });
      const json = { status: "accepted", snapshot: structuredClone(sample) };
      if (delay === key) await held;
      return route.fulfill({ json });
    }
    if (!Object.hasOwn(here, key) || req.method() !== "GET") problems.push(req.method() + " " + key);
    if (key === resource) {
      reads++;
      if (fault === "network") return route.abort("internetdisconnected");
      if (fault === "error") return route.fulfill({ status: 503, json: { detail: "Stationsbilden saknas." } });
      if (fault === "hub") return route.fulfill({ json: { ...here[resource], stale: true, message: "Ingen kontakt med Hubben." } });
      if (fault === "timeout") await held;
    }
    const json = structuredClone(here[key] ?? {});
    if (delay === key) {
      delay = null;
      await held;
      if (scenario === "oldError") return route.fulfill({ status: 409, json: { detail: "Föråldrat fel." } });
    }
    return route.fulfill({ json });
  });
  const approve = page.getByRole("button", { name: "Ge klart", exact: true });
  const step = () => page.clock.fastForward(remote ? 5000 : 10000);
  const tab = name => page.getByRole("navigation", { name: "Stationerna" }).getByRole("button", { name, exact: true });
  const depart = () => {
    sample.clearances[0].departed = true;
    sample.on_the_way.push({ call: "9715", train_number: "9715", section: "b", other_place: "oby", planned_track: "4", departed_at: "14:34" });
    sample.place_revision++;
  };
  await page.goto(new URL(remote ? "/klarering" : "/", url).href);
  const warning = page.locator(".gammal").first();
  if (scenario === "first") {
    await warning.waitFor();
    assert.equal(await approve.count(), 0);
    fault = null;
    await step();
  }
  await approve.waitFor();
  if (["first", "network", "hub", "error", "timeout", "uncertain"].includes(scenario)) {
    const recovering = scenario === "uncertain";
    if (recovering) {
      await approve.press("Enter");
      await page.waitForFunction(() => document.querySelector(".gammal")?.textContent.includes("Ingen kontakt"));
    } else {
      fault = scenario === "first" ? "network" : scenario;
      const read = page.waitForRequest(r => r.url().endsWith("/" + resource));
      await step();
      await read;
      if (fault === "timeout") await page.clock.fastForward(16000);
      await warning.waitFor();
    }
    assert.ok(await approve.isDisabled(), "Ge klart på en gammal bild");
    assert.match(await page.locator("#kol-klarering").innerText(), /Gammal bild/i);
    assert.doesNotMatch(await page.locator(".kolumner").innerText(), /Linjen fri/i);
    assert.ok(await page.getByRole("button", { name: "Neka", exact: true }).isDisabled());
    if (!remote) assert.equal(await page.locator("header .klocka").count(), 0);
    assert.match(await warning.innerText(), /Ingen kontakt|Stationsbilden saknas/);
    assert.deepEqual(sent, recovering ? [["eby", "clearance.response", true]] : []);
    fault = null;
    release();
    await step();
    await warning.waitFor({ state: "detached" });
    assert.doesNotMatch(await page.locator("body").innerText(), /Gammal bild|Stationsbilden saknas|Ingen kontakt/i);
    if (!recovering) {
      assert.equal(await approve.isEnabled(), true);
      assert.deepEqual(sent, [], "En omläsning ska inte skicka något");
      await approve.press("Enter");
    }
    await page.locator(".handelser").getByText("Du gav klart för 9715").waitFor();
    await approve.waitFor({ state: "detached" });
    assert.deepEqual(sent, [["eby", "clearance.response", true]]);
    assert.deepEqual(problems, []);
    await page.close();
    return;
  }
  const newerRead = scenario === "newer" || scenario === "oldError";
  const slowRead = newerRead || scenario === "poll" || scenario === "lost";
  const delayed = slowRead ? resource : prefix + "commands";
  const started = page.waitForRequest(r => r.url().endsWith("/" + delayed));
  delay = delayed;
  if (slowRead) await step();
  else await approve.press("Enter");
  const pending = await started;
  if (slowRead) {
    if (newerRead) {
      sample.clearances[0].status = "approved";
      sample.place_revision++;
      await step();
    } else await approve.press("Enter");
    await page.locator(".handelser").getByText("Du gav klart för 9715").waitFor();
    await approve.waitFor({ state: "detached" });
    if (scenario === "lost") await page.getByText("Svaret försvann.").waitFor();
  } else if (scenario === "switch") {
    await tab("vby").press("Enter");
    await page.locator(".telefon").getByText(/Västbys grannar/).waitFor();
  } else {
    assert.equal(await approve.isDisabled(), true);
    const before = reads;
    depart();
    await step();
    await step();
    assert.equal(reads, before, "Vänta med omläsningen tills kommandot fått svar");
  }
  release();
  await (await pending.response()).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await approve.count(), 0, "Sent svar visade Ge klart igen");
  assert.doesNotMatch(await page.locator("body").innerText(), /Föråldrat fel/);
  if (scenario === "switch") {
    assert.match(await page.locator(".telefon").innerText(), /Västbys grannar/);
    assert.doesNotMatch(await page.locator(".kolumner").innerText(), /9715/);
    await tab("eby").press("Enter");
    await page.getByText(/har klart för 9715/).waitFor();
  }
  if (scenario !== "during") {
    depart();
    await step();
  }
  await page.locator(".kort.kommer").getByText("9715", { exact: true }).waitFor();
  assert.equal(await page.locator(".handelser li").filter({ hasText: "Du gav klart" }).count(), 1);
  assert.deepEqual(sent, newerRead ? [] : [["eby", "clearance.response", true]]);
  assert.deepEqual(problems, []);
  await page.close();
}

// A slow status poll must not reconnect an operator who just disconnected.
async function disconnect(remote) {
  const page = await browser.newPage({ locale: "sv-SE" });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const problems = [];
  page.on("pageerror", e => problems.push(e.message));
  let release, hold = false, disconnects = 0;
  const held = new Promise(resolve => { release = resolve; });
  const here = {
    ...values, state: remote ? { ...values.state, remote: { name: "Väster" } } : values.state,
    hubs: [],
  };
  await page.route("**/api/**", async route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (key.endsWith("/events")) return route.fulfill({ status: 204 });
    if (key === "connection" && req.method() === "DELETE") {
      disconnects++;
      here.connection = { connected: false };
      return route.fulfill({ json: here.connection });
    }
    if (!Object.hasOwn(here, key) || req.method() !== "GET") problems.push(req.method() + " " + key);
    const json = structuredClone(here[key] ?? {});
    if (hold && key === "connection") await held;
    return route.fulfill({ json });
  });
  const leave = page.getByRole("button", { name: "Koppla från", exact: true });
  await page.goto(new URL("/installningar", url).href);
  await leave.waitFor();
  const started = page.waitForRequest(r => r.url().endsWith("/connection") && r.method() === "GET");
  hold = true;
  await page.clock.fastForward(15000);
  const pending = await started;
  await leave.press("Enter");
  await leave.waitFor({ state: "detached" });
  release();
  await (await pending.response()).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await leave.count(), 0, "Sent svar kopplade tillbaka " + (remote ? "Fjärr" : "stationen"));
  assert.doesNotMatch(await page.locator("main").innerText(), /Grimslöv 2027/);
  assert.equal(disconnects, 1);
  assert.deepEqual(problems, []);
  await page.close();
}

// SKARM-13. A clock instead of the local panel, with the same approval
// and loss of contact as the station. A clock must never keep running on
// last known time. Display preferences do not send station commands.
async function screenClock() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "sv-SE", colorScheme: "dark" });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const here = structuredClone(values);
  const old = here["places/eby"];
  const dial = old.snapshot.clock;
  const problems = [];
  let fail = false;
  page.on("pageerror", e => problems.push(e.message));
  await page.route("**/api/**", route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (key === "places/eby/events") return route.fulfill({ status: 204 });
    if (key === "places/eby" && fail) return route.abort("failed");
    if (req.method() !== "GET" || !Object.hasOwn(here, key)) problems.push(req.method() + " " + key);
    return route.fulfill({ json: here[key] ?? {} });
  });
  const settings = new URL("/installningar/ljud?skarm=3", url).href;
  await page.goto(settings);
  const card = page.getByRole("region", { name: /^Skärm 3/ });
  const choose = card.getByRole("combobox", { name: "Visar" });
  assert.equal(await choose.inputValue(), "row");
  assert.ok(await choose.locator('option[value="panel"]').isDisabled());
  await choose.selectOption("clock");
  await card.locator(".skarm-tid", { hasText: dial.time }).waitFor();
  await page.getByRole("link", { name: "Ställverket", exact: true }).first().press("Enter");
  const clock = page.getByRole("region", { name: "Klocka" });
  const time = clock.locator("time");
  await clock.getByText("Klockan står still").waitFor();
  await page.clock.fastForward(61000);
  assert.equal(await time.innerText(), dial.time);
  dial.running = true;
  dial.seconds = 52320;
  dial.time = "14:32";
  await page.clock.fastForward(10000);
  await clock.getByText("Klockan går").waitFor();
  await clock.getByText("14:32").waitFor();
  await page.reload();
  await clock.getByText("14:32").waitFor();
  if (dir) await page.screenshot({path:join(dir,"skarmklocka-390.png"),fullPage:true});
  fail = true;
  await page.clock.fastForward(10000);
  await time.waitFor({ state: "detached" });
  assert.doesNotMatch(await clock.innerText(), /Klockan går|14:32/);
  fail = false;
  old.stale = true;
  old.message = "Hubben svarar inte.";
  await page.clock.fastForward(10000);
  await clock.getByText(old.message).waitFor();
  assert.equal(await time.count(), 0);
  old.stale = false;
  old.message = null;
  dial.seconds += 600;
  dial.time = "14:42";
  await page.clock.fastForward(10000);
  await clock.getByText("14:42").waitFor();
  here.connection.status = "waiting";
  await page.clock.fastForward(15000);
  await clock.getByText(/Väntar på att trafikledningen/).waitFor();
  assert.equal(await time.count(), 0);
  here.connection.status = "rejected";
  here.connection.message = "Anslutningen nekades.";
  await page.clock.fastForward(3000);
  await clock.getByText(here.connection.message).waitFor();
  assert.equal(await time.count(), 0);
  await clock.getByRole("button", { name: "Skärm 3 · Skärmar och ljud" }).press("Enter");
  await page.waitForURL(settings);
  await choose.selectOption("row");
  await page.reload();
  assert.equal(await choose.inputValue(), "row");
  // Do not replace the panel on a second screen with an unavailable Foto.
  here.state.station.level = 1;
  const line = { piece: "1", cells: [[0, 1], [12, 1]] };
  const panel = { width: 12, height: 2, cell: [12, 12], lines: [line] };
  here["studio/model"] = { panel };
  await page.reload();
  await card.locator('option[value="all"]:enabled').waitFor({ state: "attached" });
  await choose.selectOption("all");
  const skin = card.getByRole("combobox", { name: "Skal" });
  const photo = skin.locator('option[value="foto"]');
  assert.ok(await photo.isDisabled(), "Foto utan CAD-geometri");
  assert.match(await photo.innerText(), /geometri/);
  panel.real_box = [0, 0, 1200, 100];
  line.real = [[0, 50], [1200, 50]];
  await page.reload();
  await card.locator('option[value="all"]:enabled').waitFor({ state: "attached" });
  await skin.selectOption("foto");
  await card.locator("svg polyline").waitFor({ state: "attached" });
  assert.equal(await skin.inputValue(), "foto");
  assert.deepEqual(problems, []);
  await page.close();
  console.log("Skärm 3 på nivå 0, stopp, start, avbrott, återkomst, väntan och nekat godkännande.");
}

try {
  await screenClock();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, locale: "sv-SE", colorScheme: "dark" });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  // Drive the normal reread from a hub hint, without relying on the ten-second timer.
  await page.addInitScript(() => {
    // Measure which signals the page asks Web Audio to play, even in a
    // headless browser without an audio device.
    window.tones = [];
    window.AudioContext = class {
      currentTime = 0;
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      createOscillator() {
        return {
          frequency: { value: 0 },
          connect(node) { return node; },
          start() { window.tones.push(this.frequency.value); },
          stop() {},
        };
      }
    };
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.hints = this; }
      close() {}
    };
  });
  const sent = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (key === "commands" && req.method() === "POST") {
      const command = req.postDataJSON();
      sent.push(command);
      if (command.action === "train.arrived") {
        snapshot.on_the_way = snapshot.on_the_way.filter(t => t.call !== command.payload.call);
        const arrived = snapshot.calls.find(c => c.call === command.payload.call);
        if (arrived) arrived.arrival_state = "arrived";
        snapshot.place_revision++;
      }
      return route.fulfill({ json: { status: "accepted", snapshot: structuredClone(snapshot) } });
    }
    if (req.method() !== "GET" || !Object.hasOwn(values, key)) errors.push(req.method() + " " + key);
    return route.fulfill({ json: values[key] ?? {} });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const tones = () => page.evaluate(() => window.tones.splice(0));
  const show = async (time, text) => {
    snapshot.place_revision++;
    snapshot.clock.time = time;
    snapshot.clock.seconds = 14 * 3600 + Number(time.slice(-2)) * 60;
    await page.evaluate(() => window.hints.dispatchEvent(new Event("changed")));
    await page.locator(".handelser").getByText(text).first().waitFor();
  };
  const measure = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    const sizes = await page.locator(".kolumner > .kolumn").evaluateAll(cols => cols.map(col => {
      const { x, y, width, bottom } = col.getBoundingClientRect();
      return { x, y, width, bottom, overflow: col.scrollWidth - col.clientWidth };
    }));
    console.log(width, JSON.stringify(sizes));
    if (dir) {
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, "klarering-" + width + ".png"), fullPage: true, animations: "disabled" });
    }
    assert.equal(sizes.length, 3);
    assert.ok(sizes.every(s => s.overflow <= 1));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (width >= 1100) {
      assert.ok(sizes[0].x <= 36 && sizes[2].x + sizes[2].width >= width - 36);
      assert.ok(sizes.every(s => s.y === sizes[0].y && s.bottom === sizes[0].bottom));
      assert.ok(sizes[1].width > sizes[0].width);
    } else if (width <= 820) {
      assert.ok(sizes[0].bottom <= sizes[1].y && sizes[1].bottom <= sizes[2].y);
    }
  };

  await page.goto(new URL("/?skarm=2", url).href);
  await page.locator("#kol-tag").waitFor();
  snapshot.sections[0].occupied = true;
  snapshot.have_left = [{ call: "6123", train_number: "6123", section: "a", other_place: "vby", departed_at: "14:25" }];
  await show("14:25", "6123 avgick mot Västby");
  snapshot.sections[1].occupied = true;
  snapshot.on_the_way = [{ call: "8042", train_number: "8042", section: "b", other_place: "oby", planned_track: "2", departed_at: "14:29" }];
  snapshot.calls = [
    { call: "8042", train_number: "8042", from_place: "oby", to_place: "vby", arrival: "14:34", departure: "14:44", planned_track: "2", arrival_state: "on_the_way", allowed_actions: ["train.track.change", "train.arrived"] },
    { call: "41", train_number: "41", to_place: "vby", departure: "14:33", arrival_state: "arrived", track: "3" },
    { call: "43", train_number: "43", from_place: "vby", arrival: "14:47", arrival_state: "none", planned_track: "1" },
    { call: "9715", train_number: "9715", from_place: "oby", arrival: "14:58", arrival_state: "none", planned_track: "4" },
  ];
  snapshot.clearances = [request];
  await show("14:29", "8042 avgick från Östby");
  assert.deepEqual((await tones()).sort(), [523, 660, 880], "Begäran och tåg på väg hit");
  snapshot.clearances.push(ask);
  snapshot.calls[1].departure_state = "requested";
  await show("14:31", "Du begärde klart för 41");
  // Wake a suspended tab. No reminder has come from Drift (H39).
  await page.clock.fastForward(31000);
  assert.deepEqual(await tones(), [], "TKL ska inte själv påminna efter en halv minut");
  request.reminders = 1;
  await show("14:32", "Påminnelse");
  assert.deepEqual(await tones(), [540, 540, 540], "Larm när Hubben påminner");
  await page.clock.fastForward(31000);
  assert.deepEqual(await tones(), [], "En påminnelse får bara ljuda en gång");
  await measure(1920, 1200);
  await page.locator(".niva").getByText(/Skärm 2/).waitFor();
  await page.locator(".kort.begaran").getByText("14:29", { exact: true }).waitFor();
  const track = button("Spår 2, byt spår för 8042");
  await track.press("Enter");
  assert.equal(await track.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".spar-val button").first().evaluate(el => el === document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(await track.evaluate(el => el === document.activeElement));
  assert.equal(await track.getAttribute("aria-expanded"), "false");
  await track.press("Enter");
  await page.locator('.spar-val button[aria-pressed="true"]').press("Enter");
  assert.ok(await track.evaluate(el => el === document.activeElement));
  await button("Alla stationer ›").press("Enter");
  await page.locator(".telefon").getByText("Lillmon", { exact: false }).waitFor();
  await button("Bara grannarna").press("Enter");
  for (const [w,h] of [[1440,900], [1280,820], [1100,800], [820,1180], [390,844]]) await measure(w,h);
  await page.emulateMedia({ colorScheme: "light" });
  snapshot.neighbours[1].name = "Östbygodsbangårdensödradel";
  snapshot.driver_messages = [{ seq: 1, train_number: "8042", model_time: "14:33", kind: "needs_help" }];
  await show("14:33", "Behöver hjälp");
  await measure(320,844);
  const message = page.getByText("Föraren 14:33: Behöver hjälp", { exact: true });
  assert.equal(await message.getAttribute("title"), "Från Lokföraren via Hubben");
  const jump = page.locator('.niva-genvagar a[href="#kol-klarering"]');
  assert.equal(await jump.locator("span").textContent(), "1");
  await jump.press("Enter");
  const heading = page.locator("#kol-klarering");
  assert.ok(await heading.evaluate(el => el === document.activeElement));
  assert.ok((await heading.boundingBox()).y >= (await page.locator("header.tm-sidhuvud").boundingBox()).height);
  // KLAR-16: arrival is one button on level 0.
  snapshot.on_the_way = [{ call: "8042", train_number: "8042", section: "b", other_place: "oby", planned_track: "2", departed_at: "14:29" }];
  snapshot.calls = [
    { call: "8042", train_number: "8042", from_place: "oby", to_place: "eby", arrival: "14:34", departure: "14:44", planned_track: "2", arrival_state: "on_the_way", allowed_actions: ["train.track.change", "train.arrived"] },
    ...snapshot.calls.filter(c => c.call !== "8042"),
  ];
  await show("14:37", "8042 avgick från Östby");
  await tones();
  await button("Ankommit").click();
  await page.locator(".kort.kommer").waitFor({ state: "detached" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "train.arrived");
  assert.equal(sent[0].payload.call, "8042");
  // KLAR-07: turning a sound off on this screen silences that sound only.
  await page.evaluate(() => {
    localStorage.setItem("tkl.ljud.2.eby", JSON.stringify({ request: true, coming: false, alarm: true }));
  });
  await page.reload();
  await page.locator("#kol-tag").waitFor();
  await tones();
  snapshot.on_the_way = [{ call: "8043", train_number: "8043", section: "b", other_place: "oby", planned_track: "2", departed_at: "14:38" }];
  snapshot.calls = [
    { call: "8043", train_number: "8043", from_place: "oby", to_place: "eby", arrival: "14:43", departure: "14:53", planned_track: "2", arrival_state: "on_the_way", allowed_actions: ["train.track.change", "train.arrived"] },
    ...snapshot.calls.filter(c => c.call !== "8042"),
  ];
  await show("14:38", "8043 avgick från Östby");
  assert.deepEqual(await tones(), [], "Avstängt tåg på väg hit ljuder inte på skärm 2");
  snapshot.clearances = [{ ...request, clearance_id: "to-eby-2", reminders: 0, requested_at: "14:39" }];
  await show("14:39", "begär klart för 9715 hit");
  assert.deepEqual((await tones()).sort(), [660, 880], "Begäran ljuder fortfarande när bara tåg på väg hit är av");
  assert.deepEqual(errors, []);
  await page.close();
  for (const remote of [false, true]) {
    await disconnect(remote);
    for (const test of ["network", "hub", "error", "first", "timeout", "uncertain"]) await latePicture(remote, test);
    for (const test of ["poll", "lost", "during", "newer", "oldError"]) await latePicture(remote, test);
  }
  await latePicture(true, "switch");
  console.log("Sen läsning, tappat svar, avgång under klarering, frånkoppling och stationsbyte i Fjärr.");
  console.log("Kontaktavbrott före och efter en order, hängande läsning och återkomst i TKL och Fjärr.");
  console.log("Nivå 0: tåg, klarering, påminnelse, spårval, telefon och meddelande från föraren.");
} finally {
  await browser.close();
  await server?.httpServer.close();
}
