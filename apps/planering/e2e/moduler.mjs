// PLAN-06, CAD-12. A real Hub with hub.prov_cad's local ID and CAD.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ locale: "sv-SE", baseURL });
  const errors = [];
  page.setDefaultTimeout(15000);
  page.on("pageerror", e => errors.push(e.message));
  const login = await page.request.get("/api/hub/id/login?next=/planering");
  assert.ok(login.ok());
  const path = "/api/planering/1/meets/provtraffen";
  const original = await (await page.request.get(path)).json();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
    await page.goto("/planering/provtraffen/data");
    if (width === 390) {
      // The list was read before CAD published revision 3.
      await page.route("**" + path + "/cad", async route => {
        const response = await route.fetch();
        const list = await response.json();
        list.assemblies[0].revision = 2;
        await route.fulfill({ response, json: list });
      }, { times: 1 });
    }
    await page.locator("#add-source").press("Enter");
    await page.getByRole("button", { name: "Läs Provträffens anläggning" }).press("Enter");
    const panel = page.locator("#cad-review");
    await page.locator("#cad-review:focus").waitFor();
    assert.match(await panel.innerText(), /Revision 3 · H0 · 6 moduler/);
    assert.equal(await panel.getByRole("status").count(), width === 390 ? 1 : 0);
    if (width === 390) assert.match(await panel.innerText(), /Listan visade revision 2/);
    const rows = panel.locator("li");
    assert.equal(await rows.count(), 6);
    for (let i = 0; i < 6; i++) {
      const row = rows.nth(i);
      assert.equal(await row.locator("span").first().innerText(), "M-00" + (i + 1));
      assert.equal(await row.locator("span").last().innerText(), "Version 1");
    }
    assert.equal(await rows.first().locator("b").innerText(), "Aby station");
    assert.equal(await rows.last().locator("b").innerText(), "Cby station");
    assert.doesNotMatch(await panel.innerText(), /Provplaneraren/);
    assert.ok(await page.locator("#apply").isEnabled());
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.locator(".lada-innehall, .lada-panel, #cad-review").evaluateAll(
      nodes => nodes.map(e => e.scrollWidth - e.clientWidth),
    );
    console.log("Moduler", width, "revision 3, sex låsta versioner", layout);
    if (process.env.PROV_BILDER) {
      await mkdir(process.env.PROV_BILDER, { recursive: true });
      await page.screenshot({ path: join(process.env.PROV_BILDER, "cad-val-" + width + ".png"), animations: "disabled" });
    }
    assert.ok(layout.every(n => n <= 1));
    await panel.locator("summary").press("Enter");
    assert.ok(await rows.first().isHidden());
    // The Hub checks the home again on window focus and every five seconds.
    // A fresh response for the same home must not drag focus out of the list.
    const home = page.waitForResponse(r => r.url().endsWith("/api/sync/1/meets/provtraffen/home"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await home).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    assert.equal(await panel.locator("summary:focus").count(), 1);
    await page.keyboard.press("Escape");
    await page.locator("#drawer").waitFor({ state: "hidden" });
  }
  assert.deepEqual(await (await page.request.get(path)).json(), original);
  assert.deepEqual(errors, []);
  console.log("Granskningen ändrade inget i utkastet.");
} finally {
  await browser.close();
}
