// The screen polls for a picture and fetches the map separately. Change both under it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { testClockCodes } from "./qr-koder.mjs";

const pkg = JSON.parse(await readFile("contracts/examples/provbanan.meet.json", "utf8"));
const server = await createServer({ configFile: false, root: "apps/skarmar", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const time = new Date("2026-12-13T14:32:00Z");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(+time + 1000));
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-skarm", "demo"));
  const clock = { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false };
  let key = "a", meet = "provbanan", view = "tracks", version = 1;
  let mode = "ok", packages = 0, pictures = 0;
  let paused, release;
  const waiting = new Promise((ok) => { paused = ok; });
  const hold = new Promise((ok) => { release = ok; });
  await page.route("**/api/screen/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/screen/picture") {
      pictures++;
      if (mode === "broken") return route.fulfill({ contentType: "application/json", body: "{" });
      const now = { meet_id: meet, name: meet, version, clock, game_day: 2, traffic_day: "sat",
        places: [], legs: [], clearances: [], changes: [] };
      return route.fulfill({ json: { view, name: "Entrén", meet: "Träffen " + version, traffic_day: "sat", clock, package: key, now } });
    }
    assert.equal(path, "/api/screen/package");
    packages++;
    if (mode === "stalled") { mode = "ok"; return; }
    if (mode === "hold") { paused(); await hold; return route.fulfill({ status: 503 }); }
    const result = structuredClone(pkg);
    result.meet.id = mode === "wrong-meet" ? "annan" : meet;
    result.places[0].name = mode === "legacy" ? "Östby" : mode === "ok" ? (version === 1 ? "Norrby" : "Söderby") : "Fel plats";
    if (mode === "empty") result.places = [];
    if (mode === "partial") delete result.places;
    const headers = mode === "legacy" ? {} : { "X-TrainMeet-Package": mode === "wrong-key" ? "c" : key };
    return route.fulfill({ json: result, headers });
  });
  const next = async () => {
    const count = pictures;
    const arrived = page.waitForResponse((response) => response.url().endsWith("/api/screen/picture"));
    await page.clock.fastForward(2500);
    await arrived;
    assert.equal(pictures, count + 1);
  };
  const read = async () => {
    const response = page.waitForResponse((r) => r.url().endsWith("/api/screen/package"));
    await next();
    await (await response).finished();
  };
  await page.goto(server.resolvedUrls.local[0]);
  const body = page.locator("body");
  await page.getByText("Norrby", { exact: true }).first().waitFor();
  assert.equal(packages, 1);
  await next();
  assert.equal(packages, 1);
  key = "b";
  version = 2;
  mode = "hold";
  await next();
  await waiting;
  await page.getByText(/Hämtar banan|Träffen 2/).first().waitFor();
  assert.doesNotMatch(await body.innerText(), /Norrby/, "The previous version is still on the map");
  await page.getByText(/Hämtar banan/).waitFor();
  release();
  await page.waitForLoadState("networkidle");
  for (const [fail, screen, text] of [
    ["wrong-key", "graph", "Hämtar tidtabellen"],
    ["wrong-meet", "overview", "Hämtar träffen"],
    ["empty", "tracks", "Hämtar banan"],
    ["partial", "overview", "Hämtar träffen"],
  ]) {
    view = screen;
    mode = fail;
    await read();
    await page.waitForLoadState("networkidle");
    assert.doesNotMatch(await body.innerText(), /Norrby|Fel plats/);
    assert.ok((await body.innerText()).includes(text));
  }
  mode = "ok";
  await read();
  await page.getByText("Söderby", { exact: true }).first().waitFor();
  const after = packages;
  mode = "broken";
  await next();
  await page.waitForLoadState("networkidle");
  mode = "ok";
  await next();
  assert.equal(packages, after);
  // An older Hub can send the same key and version number for another meet.
  meet = "andra";
  mode = "legacy";
  await read();
  await page.getByText("Östby", { exact: true }).first().waitFor();
  assert.doesNotMatch(await body.innerText(), /Söderby/);
  view = "tracks";
  await next();
  await page.locator("#tracks-view").waitFor();
  assert.equal(packages, after + 1);
  // A missing response must not block all further reads of this same map.
  key = "ny";
  version++;
  mode = "stalled";
  const stuck = page.waitForRequest("**/api/screen/package");
  await next();
  const request = await stuck;
  const aborted = page.waitForEvent("requestfailed", r => r === request);
  const retry = page.waitForResponse("**/api/screen/package");
  await page.getByText("Klockan står still").waitFor();
  await page.getByText("14:32", { exact: true }).waitFor();
  assert.doesNotMatch(await body.innerText(), /Östby|Söderby/);
  for (let i = 0; i < 5; i++) await next();
  await aborted;
  await (await retry).finished();
  await page.getByText("Söderby", { exact: true }).first().waitFor();
  assert.equal(packages, after + 3);
  assert.deepEqual(errors, []);
  await page.close();
  await testClockCodes(browser, server.resolvedUrls.local[0]);
  console.log("3 views, new package held, 503, wrong key and meet, retry, broken picture and legacy Hub OK");
} finally {
  await browser?.close();
  await server.close();
}
