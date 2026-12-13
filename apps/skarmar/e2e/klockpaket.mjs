// A custom clock must load as one pack even on a slow link.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, root: "apps/skarmar", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-skarm", "demo"));
  let mode = "missing", mark = "a".repeat(64), layers = 0;
  await page.route("**/api/screen/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/screen/picture") {
      const clock = { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false };
      return route.fulfill({ json: { name: "Entrén", meet: "Provbanan", view: "clock",
        traffic_day: "sat", clock, package: null, now: null } });
    }
    if (path === "/api/screen/clock") {
      if (mode === "broken") return route.fulfill({ contentType: "application/json", body: "{" });
      if (mode === "builtin") return route.fulfill({ json: { style: "analog" } });
      return route.fulfill({ json: { id: "mitt-ur", style: "custom:mitt-ur", sha256: mark, motion: {},
        layers: ["dial", "hour", "minute", "second"], dark: ["dial"] } });
    }
    assert.ok(path.startsWith("/api/screen/clock/mitt-ur/"));
    const layer = path.split("/").at(-1);
    layers++;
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
  await tick("legacy", "dark-dial");
  assert.equal(await face.locator("image").count(), 4);
  await tick("builtin");
  await checkBuiltIn();
  assert.deepEqual(errors, []);
  console.log("Whole clock pack, retry, both themes, changed pack, broken reply, older Hub and built-in clock OK");
} finally {
  await browser?.close();
  await server.close();
}
