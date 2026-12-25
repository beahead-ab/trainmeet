// TRAFIK-26 and SKARM-20. Start an actual meet, never the shared Hub or a /provbanan demo.
// From the repo after building the web apps: CHROME_PATH=... uv run node apps/trafikledning/e2e/steg3.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

const root = await mkdtemp(join(tmpdir(), "trainmeet-steg3-"));
const pin = String(randomInt(100000, 1000000));
let server;
let browser;
async function start(port = "0") {
  // Let the OS choose a free port. After a restart the five open clients need that same address.
  const env = { PATH: process.env.PATH, TRAINMEET_PREVIEW_DB: join(root, "provbanan.sqlite3") };
  if (process.env.HUB_WEB_DIR) env.HUB_WEB_DIR = process.env.HUB_WEB_DIR;
  server = spawn("python", [
    "-I", "-m", "uvicorn", "hub.app:app", "--host", "127.0.0.1", "--port", port,
    "--no-access-log", "--no-proxy-headers", "--timeout-graceful-shutdown", "1",
  ], {
    cwd: root, // Never import from the checkout when checking the installed Pi wheel.
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const child = server;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Hubben blev inte redo")), 30000);
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Hubben avslutades före start"));
    });
    createInterface({ input: child.stderr }).on("line", line => {
      const match = line.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode || !server.pid) return;
  const done = once(server, "exit");
  server.kill();
  const force = setTimeout(() => server.kill("SIGKILL"), 10000);
  const [, signal] = await done;
  clearTimeout(force);
  assert.notEqual(signal, "SIGKILL", "Hubben ska kunna stängas normalt");
}

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const stations = ["Norrby", "Åsen", "Mellanå", "Sjövik"];
const places = ["nby", "asn", "mla", "sjv"];
const trips = [
  { number: "101", from: 0, to: 1, track: "1" },
  { number: "102", from: 3, to: 2, track: "2" },
];

let step = "Starta Hubben";
try {
  const baseURL = await start();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const errors = [];
  async function session(width, height, colorScheme = "dark") {
    const context = await browser.newContext({ locale: "sv-SE", 
      locale: "sv-SE", baseURL, viewport: { width, height }, colorScheme, serviceWorkers: "block",
    });
    context.setDefaultTimeout(15000);
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === baseURL) return route.continue();
      errors.push("Anrop utanför den lokala Hubben");
      return route.abort();
    });
    return context;
  }

  const office = await session(1760, 1050);
  const desk = await office.newPage();
  async function get(path) {
    const response = await office.request.get("/api" + path, { maxRedirects: 0 });
    assert.equal(response.status(), 200, path);
    return response.json();
  }

  step = "Välj PIN och namn på en ny Hubb";
  const second = await session(390, 844, "light");
  const phone = await second.newPage();
  const otherPin = String((Number(pin) % 900000) + 100000);
  await phone.goto("/");
  await phone.getByRole("heading", { name: "Hubbens namn", exact: true }).waitFor();
  await phone.locator("#pin").fill(otherPin);
  await phone.locator("#pin-again").fill(otherPin);
  await phone.locator("#hub-name").fill("Ett annat namn");
  await desk.goto("/");
  await desk.locator("#setup-form").waitFor();
  assert.deepEqual(await desk.locator("#setup-form input").evaluateAll(fields => fields.map(f => f.id)),
    ["pin", "pin-again", "hub-name"]);
  assert.equal(await desk.locator("header .loggain").count(), 0);
  await desk.locator("#pin").fill(pin);
  await desk.locator("#pin-again").fill(otherPin);
  await desk.locator("#setup-form button[type=submit]").press("Enter");
  await desk.locator('#pin-again[aria-invalid="true"]:focus').waitFor();
  assert.equal((await get("/hub")).set_up, false);
  await desk.locator("#pin-again").fill(pin);
  await desk.locator("#hub-name").fill("Träffen i klubblokalen");
  await desk.locator("#setup-form button[type=submit]").press("Enter");
  await desk.locator('#open-practice:focus[href="/provbanan"]').waitFor();
  assert.equal(await desk.locator("#setup-form").count(), 0);
  step = "Ett andra fönster har kvar den första frågan";
  await phone.locator("#setup-form button[type=submit]").press("Enter");
  await phone.locator("#deltagare-pin:focus").waitFor();
  assert.ok(!(await phone.locator("#deltagare-pin").inputValue()));
  assert.equal(await phone.locator("#setup-form, #logout").count(), 0);
  assert.equal((await get("/hub")).name, "Träffen i klubblokalen");
  await second.close();
  step = "Välj Provbanan";
  await desk.locator("#logout").click();
  await desk.locator(".deltagarsida").waitFor();
  assert.equal((await get("/hub")).logged_in, false);
  await desk.locator(".loggain").click();
  await desk.locator("#deltagare-pin").fill(pin);
  await desk.locator("#deltagare-login button[type=submit]").click();
  await desk.locator("#change-meet").click();
  await desk.locator("#byt-traff button.traff").filter({ hasText: "Provbanan" }).click();
  await desk.locator("#change-meet").filter({ hasText: "Provbanan" }).waitFor();
  const now = () => get("/drift/1/now");
  const first = await now();
  assert.equal(first.meet_id, "provbanan");
  assert.equal(first.clock.running, false);

  step = "Anslut fyra boxar och en klocka";
  const log = await office.newPage();
  const clients = await office.newPage();
  await Promise.all([desk.goto("/drift"), clients.goto("/drift/klienter"), log.goto("/drift/logg")]);
  await desk.locator("#connect").click();
  async function invite(id, path) {
    const url = new URL((await desk.locator("#" + id).innerText()).trim());
    assert.equal(url.origin, baseURL);
    assert.equal(url.pathname, path);
    assert.ok(new URLSearchParams(url.hash.slice(1)).get("kod"));
    return path + url.hash;
  }
  const boxLink = await invite("connect-url", "/box");
  const screenLink = await invite("connect-screen", "/skarm");
  await desk.keyboard.press("Escape");
  const screenName = "Stationsklockan";
  const boxName = index => "Box " + (index + 1);
  async function joinClient(index) {
    const clock = index === stations.length;
    const context = clock ? await session(1920, 1080)
      : await session(index % 2 ? 920 : 390, 900, index % 2 ? "light" : "dark");
    const page = await context.newPage();
    await page.goto(clock ? screenLink : boxLink);
    await page.locator("#name").fill(clock ? screenName : boxName(index));
    assert.ok(await page.locator("#code").inputValue());
    await page.locator("#login-form button[type=submit]").click();
    await page.locator(clock ? "#waiting" : "#lcd").waitFor();
    return page;
  }

  const pages = await Promise.all([0, 1, 2, 3, 4].map(joinClient));
  const [north, hill, middle, lake, screen] = pages;
  const waiting = name => clients.locator("#waiting-clients > li").filter({ hasText: name });
  step = "Tilldela driftplatser och klocka";
  await desk.locator("#waiting-count").filter({ hasText: /^5$/ }).waitFor();
  await clients.locator("#waiting-clients > li").nth(4).waitFor();
  for (const [index, station] of stations.entries()) {
    const item = waiting(boxName(index));
    await item.getByLabel("Driftplats för " + boxName(index), { exact: true }).selectOption(places[index]);
    await button(item, "Tilldela").click();
    await pages[index].locator("#box-name").filter({ hasText: station }).waitFor();
  }
  const request = waiting(screenName);
  await request.getByLabel("Vy för " + screenName, { exact: true }).selectOption("clock");
  await button(request, "Visa").click();
  await screen.locator("#clock-view.analog.star").waitFor();
  await desk.locator("#waiting-count").filter({ hasText: /^0$/ }).waitFor();
  console.log("Fyra boxar och en skärm gick från Väntar till sin plats.");

  // Look for the same train on the same leg in Drift and on the dispatcher's live page.
  const [one, two] = trips;
  async function observe({ number, from, to, track }, state) {
    const data = await now();
    assert.equal(data.run_key, first.run_key);
    const leg = data.legs.find(l => l.train_number === number
      && l.from_place === places[from] && l.to_place === places[to]);
    assert.equal(leg.state, state, number);
    if (state === "arrived") assert.equal(leg.track, track);
    const line = desk.locator("#legs tr").filter({ has: desk.getByText(number, { exact: true }) })
      .filter({ hasText: stations[from] }).filter({ hasText: stations[to] });
    await line.locator("." + state).waitFor();
  }
  async function press(page, key, expected) {
    if (expected) {
      await page.getByRole("img", { name: expected }).waitFor();
      // The box ignores actions during the first 500 ms of a changed picture.
      await page.waitForTimeout(650);
    }
    const [sent] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/keys")),
      page.locator('button[data-key="' + key + '"]').click(),
    ]);
    const ack = await sent.json();
    assert.equal(ack.status, "accepted");
  }
  async function at(minute) {
    await desk.waitForFunction(m => {
      const time = document.querySelector("#clock b")?.textContent?.trim();
      return /^06:[0-5]\d$/.test(time) && Number(time.slice(-2)) >= m;
    }, minute, { timeout: 48000 });
  }

  step = "Starta klockan";
  await desk.getByRole("group", { name: "Visa trafik" }).getByRole("button", { name: /^Tåg/ }).first().click();
  for (const trip of trips) await observe(trip, "planned");
  const controls = desk.locator("#clock-controls");
  await controls.locator("summary").click();
  await button(controls, "12×").click();
  await controls.locator("summary").filter({ hasText: "×12" }).click();
  await desk.locator("#clock-toggle").click();
  await screen.locator("#clock-view.analog.gar").waitFor();
  assert.equal((await now()).clock.speed, 12);
  // Each box has its own stream. The clock can be running on the big screen
  // while a box still shows Paus and its key would belong to the old frame.
  await Promise.all([north, hill, middle, lake].map(page =>
    page.locator(".boxfart.gar").filter({ hasText: "×12" }).waitFor(),
  ));

  step = "Klarering och avgång för 101";
  await north.keyboard.type(one.number);
  await press(north, "#");
  await observe(one, "requested");
  await press(hill, "#", /101.*#Ja/);
  await observe(one, "cleared");
  await press(north, "#", /101.*#Avg/);
  await observe(one, "on_the_way");

  step = "Direktklart och avgång för 102";
  await at(5);
  await lake.keyboard.type(two.number);
  await press(lake, "#");
  await observe(two, "cleared"); // Direct clearance. No answer from Mellanå.
  await press(lake, "#", /102.*#Avg/);
  await observe(two, "on_the_way");
  await observe(one, "on_the_way");
  console.log("101 och 102 är på väg samtidigt.");

  step = "Ankomst för 101";
  await at(8);
  await press(hill, "#", /101.*#In/);
  await observe(one, "arrived");
  step = "Ankomst för 102";
  await at(13);
  await press(middle, "B", /102.*B:Akt/);
  await press(middle, "#", /102.*#In/);
  await observe(two, "arrived");
  step = "Stanna klockan och kontrollera loggen";
  await desk.locator("#clock-toggle").click();
  const face = screen.locator("#clock-view.analog.star");
  await face.waitFor();
  const paused = await now();
  assert.equal(paused.clock.running, false);
  console.log("Båda framme. Klockan stannade", paused.clock.time);

  async function journal() {
    const history = await get("/drift/1/log");
    await log.getByRole("searchbox", { name: "Sök i loggen" }).fill("10");
    for (const { number, from, to, track } of trips) {
      const events = history.filter(e => e.train === "t" + number).reverse();
      assert.deepEqual(events.map(e => e.kind),
        ["clearance.requested", "clearance.answered", "train.departed", "train.arrived"]);
      assert.deepEqual(events.map(e => e.place),
        [places[from], number === "101" ? places[to] : null, places[from], places[to]]);
      assert.equal(events[1].data.approved, true);
      const rows = log.locator("#log tr").filter({ has: log.getByText(number, { exact: true }) });
      await rows.filter({ hasText: "Ankomst spår " + track }).waitFor();
      assert.equal(await rows.count(), 4);
      for (const label of ["Klarering begärd", "Klart givet", "Avgång"]) {
        await rows.filter({ hasText: label }).waitFor();
      }
    }
  }
  async function assignments() {
    const list = await get("/drift/1/clients");
    assert.equal(list.length, 5);
    assert.ok(list.every(c => c.in_contact));
    return list.map(c => [c.name, c.client_id, c.places, c.view]).sort(([a], [b]) => a.localeCompare(b));
  }
  await journal();
  const before = await assignments();
  const hands = () => face.locator(".visare").evaluateAll(nodes =>
    nodes.map(n => [n.getAttribute("x2"), n.getAttribute("y2")]));
  const time = await hands();
  assert.equal(time.length, 3);
  assert.ok(time.flat().every(n => n !== null && Number.isFinite(Number(n))));
  async function checkClients() {
    for (const [index, station] of stations.entries()) {
      await pages[index].locator("#box-name").filter({ hasText: station }).waitFor();
      const row = clients.locator(".klientrad").filter({ hasText: boxName(index) });
      await row.getByText("Ansluten", { exact: true }).waitFor();
    }
    await face.waitFor();
    assert.deepEqual(await hands(), time);
    assert.deepEqual(await assignments(), before);
  }

  // A new server process opens the same database. No new clock start, PIN, codes or assignments.
  step = "Starta om Hubben och följ återanslutningen";
  await stop();
  const reconnected = pages.map(page => {
    const endpoint = page === screen ? "/api/screen/events" : "/api/terminal/events";
    return page.waitForResponse(r => r.url() === baseURL + endpoint && r.ok(), { timeout: 45000 });
  });
  const [address] = await Promise.all([start(new URL(baseURL).port), ...reconnected]);
  assert.equal(address, baseURL);
  await checkClients();
  console.log("Alla fem anslöt igen utan omladdning.");
  const again = await now();
  assert.equal(again.run_key, paused.run_key);
  assert.deepEqual(again.legs, paused.legs);
  assert.equal(again.clock.running, false);
  assert.equal(again.clock.seconds, paused.clock.seconds);
  // Reload separately. This exercises the session saved in each tab.
  step = "Ladda om flikarna och jämför med före omstarten";
  await Promise.all([...pages, desk, log, clients].map(p => p.reload()));
  await checkClients();
  await desk.locator("#clock b").filter({ hasText: paused.clock.time }).waitFor();
  await desk.locator("#waiting-count").filter({ hasText: /^0$/ }).waitFor();
  await journal();
  assert.equal((await now()).clock.seconds, paused.clock.seconds);
  assert.deepEqual(errors, []);
  console.log("Efter omstarten finns samma fem klienter, två ankomster, åtta loggrader och samma klockslag.");
} catch (error) {
  // Only fixed steps and a line number from this file. No request, code or client data.
  const frame = error?.stack?.match(/^\s*at [^\n]*?\/steg3\.mjs:(\d+):\d+\)?$/m);
  const line = frame ? ",line=" + frame[1] : "";
  console.log("::error file=apps/trafikledning/e2e/steg3.mjs" + line + "::Pi-paketet · " + step);
  throw error;
} finally {
  try {
    await Promise.all([browser?.close(), stop()]);
  } finally {
    await rm(root, { recursive: true });
  }
}
