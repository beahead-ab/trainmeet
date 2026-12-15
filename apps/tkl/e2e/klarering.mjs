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

try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, locale: "sv-SE", colorScheme: "dark" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  // Drive the normal reread from a hub hint, without relying on the ten-second timer.
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.hints = this; }
      close() {}
    };
  });
  await page.route("**/api/**", route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
    if (req.method() !== "GET" || !Object.hasOwn(values, key)) errors.push(req.method() + " " + key);
    return route.fulfill({ json: values[key] ?? {} });
  });
  const button = name => page.getByRole("button", { name, exact: true });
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
  snapshot.clearances.push(ask);
  snapshot.calls[1].departure_state = "requested";
  await show("14:31", "Du begärde klart för 41");
  request.reminders = 1;
  await show("14:32", "Påminnelse");
  await measure(1920, 1200);
  await page.locator(".niva").getByText(/Skärm 2/).waitFor();
  await page.locator(".kort.begaran").getByText("14:29", { exact: true }).waitFor();
  const track = button("Byt spår för 8042");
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
  const jump = page.locator('.niva-genvagar a[href="#kol-klarering"]');
  assert.equal(await jump.locator("span").textContent(), "1");
  await jump.press("Enter");
  const heading = page.locator("#kol-klarering");
  assert.ok(await heading.evaluate(el => el === document.activeElement));
  assert.ok((await heading.boundingBox()).y >= (await page.locator("header.tm-sidhuvud").boundingBox()).height);
  assert.deepEqual(errors, []);
  console.log("Nivå 0: tåg, klarering, påminnelse, spårval, telefon och meddelande från föraren.");
} finally {
  await browser.close();
  await server?.httpServer.close();
}
