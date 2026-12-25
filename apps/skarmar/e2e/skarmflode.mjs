// Real HTTP stream in Chrome, no Hub or credentials. Break a frame in the middle of Ö.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const key = "simulerad-tv";
const clock = { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false };
const frame = (view, meet) => ({ name: "Entrén", meet, view, clock, traffic_day: "sat" });
const event = picture => "event: picture\r\ndata: " + JSON.stringify(picture) + "\r\n\r\n";
const errors = [];
let polls = 0, stream;
const senders = [];
const nextStream = () => new Promise(resolve => senders.push(resolve));
const server = await createServer({
  configFile: false, root: "apps/skarmar", server: { host: "127.0.0.1", port: 0 },
  plugins: [{ name: "synthetic-screen", configureServer(vite) {
    vite.middlewares.use((request, response, next) => {
      if (!request.url.startsWith("/api/screen/events")) return next();
      if (request.url !== "/api/screen/events" || request.headers.authorization !== "Bearer " + key) {
        errors.push("Fel adress eller saknad skärmnyckel");
        return response.writeHead(401).end();
      }
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
      stream = response;
      stream.write(": start\r\n\r\n");
      senders.shift()?.();
    });
  } }],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(value => sessionStorage.setItem("trainmeet-skarm", value), key);
  const time = new Date("2026-12-13T14:32:00Z");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(+time + 1000));
  await page.route("**/api/screen/picture", route => {
    assert.equal(route.request().headers().authorization, "Bearer " + key);
    polls++;
    const picture = !stream ? frame(null, "Start") : frame("clock_digital", "Åter via HTTP");
    return route.fulfill({ json: picture, headers: { "X-TrainMeet-Events": "1" } });
  });
  let release, reached, packages = 0;
  const held = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { reached = resolve; });
  await page.route("**/api/screen/package", async route => {
    packages++;
    reached();
    await held;
    await route.fulfill({ json: { meet: { id: "x" }, trains: [], places: [], sections: [] } });
  });
  const wait = async (promise) => {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Skärmen följde inte bilden")), 5000);
    });
    try { await Promise.race([promise, limit]); } finally { clearTimeout(timer); }
  };
  const started = nextStream();
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator("#waiting").waitFor();
  await wait(started);
  const initial = polls; // StrictMode can start and cancel an initial fetch.
  const data = Buffer.from(event(frame("clock_digital", "Östby")));
  const split = data.indexOf("Ö") + 1;
  stream.write(data.subarray(0, split));
  await page.waitForTimeout(45);
  stream.write(data.subarray(split));
  await page.getByText("Östby", { exact: true }).waitFor();
  const tracks = { ...frame("tracks", "Spåren"), package: "k1", now: {
    meet_id: "x", name: "Spåren", version: 1, clock, game_day: 2, traffic_day: "sat",
    places: [], legs: [], clearances: [], changes: [],
  } };
  stream.write(event(tracks));
  await wait(pending);
  await page.clock.fastForward(2500);
  await page.getByText(/Hämtar banan/).waitFor();
  stream.write(event(tracks) + event(frame("clock_digital", "Västby")));
  await page.getByText("Västby", { exact: true }).waitFor();
  release();
  assert.equal(packages, 1, "En långsam karta ska inte hämtas igen på varje tick");
  assert.equal(polls, initial, "Ingen parallell hämtning när flödet är öppet");
  const again = nextStream();
  await page.clock.fastForward(14000); // Silent proxy. No more bytes.
  await page.getByText("Kontakt saknas · senast 14:32", { exact: true }).waitFor();
  assert.equal(await page.locator(".stopp").count(), 0);
  await page.clock.fastForward(2100);
  await page.getByText("Åter via HTTP", { exact: true }).waitFor();
  assert.equal(await page.locator("#state").innerText(), "Klockan står still");
  await wait(again);
  stream.write(event({ ...frame("clock_digital", "Åsen"), leader_silent: true, clock: { ...clock, running: true } }));
  await page.getByText("Inga nya besked · senast 14:32", { exact: true }).waitFor();
  stream.write(event(frame("clock_digital", "Åsen")));
  await page.getByText("Klockan står still", { exact: true }).waitFor();
  assert.equal(await page.locator("#meet").innerText(), "Åsen");
  stream.end("event: gone\ndata: {}\n\n" + event(frame("clock_digital", "För sent")));
  await page.locator("#login").waitFor();
  await page.clock.fastForward(20000);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("trainmeet-skarm")), null);
  assert.equal(await page.locator("#clock-view").count(), 0);
  assert.equal(polls, initial + 1);
  assert.deepEqual(errors, []);
  console.log("Skärmflöde, vybyte med väntande paket, avbrott, HTTP, återanslutning och indragen åtkomst OK");
} finally {
  stream?.end();
  await browser?.close();
  await server.close();
}
