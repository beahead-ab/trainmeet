// KLAR-07, TKL33 (#469). Two tabs share one origin and browser storage. Only the API is simulated.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = process.env.PROV_TKL ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL(process.env.PROV_TKL ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1240, height: 780 } });
  const errors = [];
  let station = "asen";
  await context.route("**/api/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const values = {
      "/api/tkl/1/state": { mode: "local", software: "TKL", set_up: true, unlocked: true, station: { name: station === "asen" ? "Åsen" : "Mellanå", station_id: station, level: 0 } },
      "/api/tkl/1/studio": { versions: [] },
      "/api/tkl/1/connection": { connected: false },
      "/api/tkl/1/program": { installation: "manual", version: "0.1.0", build: null, latest: null, state: "idle", connected: false, message: null },
      "/api/tkl/1/hubs": [],
    };
    if (req.method() !== "GET" || !(path in values)) errors.push(req.method() + " " + path);
    return route.fulfill({ json: values[path] ?? {} });
  });
  const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
  for (const page of [a, b]) {
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
  }
  async function settings(page) {
    await page.getByRole("button", { name: "Skärmar och ljud" }).click();
  }
  function card(page, n = new URL(page.url()).searchParams.get("skarm") ?? "1") {
    return page.getByRole("region", { name: new RegExp("^Skärm " + n + "(?: |$)") });
  }
  async function verify(page, expected, n) {
    const boxes = card(page, n).getByRole("checkbox");
    await boxes.first().waitFor();
    assert.deepEqual(await boxes.evaluateAll((items) => items.map((item) => item.checked)), expected, station + " " + page.url());
  }
  async function reload(page, expected) {
    await page.reload();
    await settings(page);
    await verify(page, expected);
  }

  await a.goto(url.origin + "/api/tkl/1/state");
  const original = [true, false, true];
  await a.evaluate(() => localStorage.setItem("tkl-ljud", JSON.stringify({ request: true, coming: false, alarm: true })));
  await a.goto(url.origin + "/installningar?skarm=1");
  await b.goto(url.origin + "/installningar?skarm=2");
  await settings(a);
  await settings(b);
  await verify(a, original);
  await verify(b, original);
  await verify(a, original, 2);
  await card(a).getByRole("checkbox", { name: "Begäran" }).uncheck();
  await reload(b, original);
  await card(a, 2).getByRole("checkbox", { name: "Tåg på väg hit" }).check();
  await card(b).getByRole("checkbox", { name: "Tåg på väg hit", checked: true }).waitFor();
  await card(b).getByRole("checkbox", { name: "Larm" }).uncheck();
  await card(a, 2).getByRole("checkbox", { name: "Larm", checked: false }).waitFor();
  await verify(a, [true, true, false], 2);
  await verify(b, [false, false, true], 1);
  await reload(a, [false, false, true]);
  await reload(b, [true, true, false]);
  await b.getByRole("link", { name: "Ställverket", exact: true }).first().click();
  await b.getByRole("link", { name: "Inställningar", exact: true }).first().click();
  assert.equal(new URL(b.url()).searchParams.get("skarm"), "2");
  await reload(b, [true, true, false]);
  await b.getByRole("heading", { name: "Ljud på skärm 2" }).waitFor();

  station = "mellana";
  await reload(b, original);
  await card(b).getByRole("checkbox", { name: "Larm" }).uncheck();
  await reload(b, [true, false, false]);
  station = "asen";
  await reload(b, [true, true, false]);
  await a.goto(url.origin + "/installningar");
  await settings(a);
  await verify(a, [false, false, true]);
  // Level zero has no track plan. It can still set a menu theme and keep
  // both the window number and its sound settings through a reload.
  await b.getByRole("button", { name: "Utseende" }).click();
  await b.getByText(/ingen spårplan/).waitFor();
  assert.equal(await b.getByRole("radio").count(), 0);
  assert.equal(new URL(b.url()).search, "?skarm=2");
  await b.getByRole("button", { name: "Mörkt" }).press("Enter");
  await b.getByRole("button", { name: "Spara", exact: true }).click();
  await b.reload();
  await b.locator("html[data-tkl-theme=dark]").waitFor();
  assert.equal(await a.locator("html").getAttribute("data-tkl-theme"), null);
  await settings(b);
  await verify(b, [true, true, false]);
  assert.deepEqual(errors, []);
  console.log("Ljudval per station och skärm, äldre inställning, två flikar och omladdning OK.");
} finally {
  await browser.close();
  await server?.close();
}
