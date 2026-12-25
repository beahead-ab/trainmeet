// A custom clock must load as one pack even on a slow link.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, root: "apps/skarmar", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-skarm", "demo"));
  let mode = "missing", mark = "a".repeat(64), layers = 0;
  await page.route("**/api/screen/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/screen/picture") {
      const clock = mode === "running" || mode === "silent"
        ? { time: "14:32", seconds: 52378, speed: 2, game_day: 2, running: true }
        : { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false };
      return route.fulfill({ json: { name: "Entrén", meet: "Provbanan", view: "clock",
        traffic_day: "sat", clock, leader_silent: mode === "silent", package: null, now: null } });
    }
    if (path === "/api/screen/clock") {
      if (mode === "broken") return route.fulfill({ contentType: "application/json", body: "{" });
      if (mode === "invalid") return route.fulfill({ json: { style: 1 } });
      if (mode === "builtin") return route.fulfill({ json: { style: "analog" } });
      const motion = { minute: "jump", minute_bounce: true, second: "sweep", sweep_seconds: 58.5 };
      return route.fulfill({ json: { id: "mitt-ur", style: "custom:mitt-ur", sha256: mark, motion,
        layers: ["dial", "hour", "minute", "second"], dark: ["dial"] } });
    }
    assert.ok(path.startsWith("/api/screen/clock/mitt-ur/"));
    const layer = path.split("/").at(-1);
    layers++;
    if (layer === "minute" && mode === "stalled") { mode = "ok"; return; }
    if (layer === "minute" && mode === "missing") return route.fulfill({ status: 503 });
    if (layer === "hour" && mode === "corrupt") return route.fulfill({ contentType: "image/png", body: "broken" });
    const sha = mode === "changing" && layer === "dark-dial" ? "f".repeat(64) : mark;
    const colour = layer === "dark-dial" ? "black" : "white";
    const shape = layer.endsWith("dial") ? '<circle cx="100" cy="100" r="95" fill="' + colour + '"/>' :
      '<path stroke="orange" d="M100 100V20"/>';
    const body = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">' + shape + '</svg>';
    return route.fulfill({ contentType: "image/svg+xml", body, headers: mode === "legacy" ? {} : { "X-TrainMeet-Clock": sha } });
  });
  const tick = async (choice, lastLayer) => {
    mode = choice;
    // Let the app schedule the next poll only after its current images have decoded.
    const url = "**/api/screen/clock" + (lastLayer ? "/mitt-ur/" + lastLayer : "");
    await (await page.waitForResponse(url)).finished();
    if (choice === "ok" || choice === "legacy") await face.waitFor();
    else await page.locator(".urtavla .visare").first().waitFor();
  };
  const face = page.locator(".urtavla-egen");
  const checkBuiltIn = async () => {
    assert.equal(await face.count(), 0, "A partial pack was drawn");
    assert.equal(await page.locator(".urtavla .visare").count(), 3);
  };
  const missing = page.waitForResponse("**/api/screen/clock/mitt-ur/minute");
  await page.goto(server.resolvedUrls.local[0]);
  assert.equal((await missing).status(), 503);
  await page.waitForLoadState("networkidle");
  await checkBuiltIn();
  await tick("ok", "dark-dial");
  assert.equal(await face.locator("image").count(), 4);
  const dial = async () => Buffer.from((await face.locator("image").first().getAttribute("href")).split(",")[1], "base64").toString();
  assert.match(await dial(), /black/);
  const first = layers;
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator("[data-tema=ljust]").waitFor();
  assert.match(await dial(), /white/);
  await tick("ok");
  assert.equal(layers, first, "A complete pack should be reused");
  mark = "b".repeat(64);
  await tick("changing", "dark-dial");
  await checkBuiltIn();
  await tick("corrupt", "hour");
  await checkBuiltIn();
  await tick("ok", "dark-dial");
  assert.equal(await face.locator("image").count(), 4);
  await tick("broken");
  await checkBuiltIn();
  await tick("invalid");
  await checkBuiltIn();
  await tick("legacy", "dark-dial");
  assert.equal(await face.locator("image").count(), 4);
  await tick("builtin");
  await checkBuiltIn();

  // A real animation frame, with controlled time. The next poll is two seconds away.
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
  mode = "running";
  await page.reload();
  await face.waitFor();
  const angle = i => face.locator("image").nth(i).evaluate(el =>
    Number(el.getAttribute("transform").split("(")[1].split(" ")[0]));
  assert.equal(await angle(2), 192);
  const initial = await angle(3);
  await page.clock.runFor(150);
  assert.ok(await angle(3) > initial && await angle(3) < 360, "The second hand should sweep between ticks");
  await page.clock.runFor(350);
  assert.equal(await angle(3), 360, "Wait at twelve for the minute change");
  assert.equal(await angle(2), 192);
  await page.clock.runFor(550);
  assert.ok(await angle(3) < 1);
  assert.ok(Math.abs(await angle(2) - 198) > 0.01, "A jump should bounce briefly when requested");
  await page.clock.runFor(850);
  assert.equal(await angle(2), 198);
  mode = "ok";
  const stopped = page.waitForResponse("**/api/screen/picture");
  await page.clock.runFor(150);
  await stopped;
  await page.locator("#clock-view.star.egen").waitFor();
  await page.clock.runFor(600);
  assert.equal(await angle(2), 192);
  assert.equal(await angle(3), 0);
  // The screen still shows the meet time with reduced motion. No sweep between
  // readings and no recoil at the next minute. Changing the preference works live.
  await page.emulateMedia({ reducedMotion: "reduce" });
  mode = "running";
  await page.reload();
  await face.waitFor();
  const start = await angle(3);
  await page.clock.runFor(160);
  assert.equal(await angle(3), start);
  await page.clock.runFor(900);
  assert.equal(await angle(2), 198);
  const afterJump = await angle(3);
  assert.ok(afterJump >= 0 && afterJump < 1, "A minute has passed at double speed");
  await page.clock.runFor(150);
  assert.equal(await angle(3), afterJump);
  // The browser dispatches media changes on its own rendering cycle. Wait
  // for the visible response before advancing the controlled meet clock.
  const before = await face.locator("[data-hand=second]").getAttribute("transform");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(last => {
    const hand = document.querySelector("[data-hand=second]");
    return hand && hand.getAttribute("transform") !== last;
  }, before);
  const resumed = await angle(3);
  assert.ok(resumed > afterJump);
  await page.clock.runFor(150);
  assert.ok(await angle(3) > resumed);
  assert.equal(await angle(2), 198);
  // A newly opened screen can reach the Hub even when the leader is silent.
  // The last clock reading was running. Neither hand may continue past it.
  mode = "silent";
  await page.reload();
  await page.locator("#clock-view.senast.egen").waitFor();
  assert.equal(await angle(3), initial);
  await page.clock.runFor(1400);
  assert.equal(await angle(3), initial);
  assert.equal(await angle(2), 192);
  mode = "running";
  await page.clock.runFor(700);
  await page.locator("#clock-view.gar.egen").waitFor();
  await page.clock.runFor(150);
  assert.ok(await angle(3) > initial);
  // A layer can stall before a response arrives. Until a whole new
  // face has been read we must keep showing all three built-in hands.
  mark = "c".repeat(64);
  mode = "stalled";
  const minute = "**/api/screen/clock/mitt-ur/minute";
  const held = page.waitForRequest(minute);
  await page.reload();
  const request = await held;
  const aborted = page.waitForEvent("requestfailed", r => r === request);
  const retry = page.waitForResponse(minute);
  for (let i = 0; i < 5; i++) {
    const next = page.waitForResponse("**/api/screen/picture");
    await page.clock.fastForward(2500);
    await (await next).finished();
    if (i < 3) await checkBuiltIn();
  }
  await aborted;
  await (await retry).finished();
  await face.waitFor();
  assert.equal(await face.locator("image").count(), 4);
  assert.deepEqual(errors, []);
  console.log("Clock packs, stalled minute hand, retry, themes, changes, fallback, sweep, bounce, stop and reduced motion OK");
} finally {
  await browser?.close();
  await server.close();
}
