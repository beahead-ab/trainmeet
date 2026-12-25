import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Reproduce a live update between the two presses, then check the panel's actual
// viewport bounds and keyboard scrolling. Only the fixture receives start calls.
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  if (process.env.PROV_BILDER) await mkdir(process.env.PROV_BILDER, { recursive: true });
  for (const [width, height] of [[1920, 1244], [390, 844], [320, 844], [844, 390]]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0] + "apps/hubben/e2e/byt-traff.html");
    await page.locator("#change-meet").click();
    const panel = page.locator("#byt-traff");
    const restart = page.locator("#restart-meet");
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const update = async change => { await page.evaluate(value => window.updateNow(value), change); await settle(); };
    const calls = () => page.evaluate(() => window.starts);
    const unarmed = async () => assert.equal(await restart.textContent(), "Börja om med samma träff");
    const bounds = async () => {
      const box = await panel.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0 && box.y + box.height <= height + 1, JSON.stringify(box));
      const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (documentWidth > width && process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, `overflow-${width}-${height}.png`), fullPage: true });
      assert.ok(documentWidth <= width, `Document width ${documentWidth} exceeds viewport ${width} × ${height}`);
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth));
    };
    await bounds();

    // A -> B -> A cannot revive a previous confirmation.
    await restart.click();
    await update({ meet_id: "varnamo", name: "Värnamo Moduldagar", version: 6 });
    await unarmed();
    await restart.click();
    assert.deepEqual(await calls(), []);
    await update({ meet_id: "grimslov", name: "Grimslöv 2027", version: 4 });
    await unarmed();
    await restart.click();
    assert.deepEqual(await calls(), []);

    // A replacement run with the same plan and days must disarm the old choice too.
    for (const change of [{ run_key: "b".repeat(64) }, { version: 5 }, { traffic_day: "sun" }, { game_day: 2 }]) {
      await update(change);
      await unarmed();
      await restart.click();
      assert.deepEqual(await calls(), []);
    }
    // Changing the selected day away and back also needs a fresh first press.
    await page.locator("#new-day").selectOption("mon");
    await page.locator("#new-day").selectOption("sun");
    await unarmed();
    await restart.click();
    // Ordinary clock polling preserves an intentional confirmation.
    await update({ clock: { time: "14:33", seconds: 52380, speed: 4, running: true, game_day: 2 } });
    assert.equal(await restart.textContent(), "Tryck igen för att börja om");
    await restart.click();
    assert.deepEqual(await calls(), [{ meet: "grimslov", version: 5, traffic_day: "sun" }]);

    await page.locator("#change-meet").click();
    await restart.click();
    await page.locator("#change-meet").click();
    await page.locator("#change-meet").click();
    await unarmed();
    await restart.click();
    assert.equal((await calls()).length, 1);
    // Choosing another meet keeps H40's single click.
    await panel.getByRole("button", { name: "Värnamo Moduldagar version 6" }).click();
    assert.deepEqual((await calls()).at(-1), { meet: "varnamo", version: 6, traffic_day: "sun" });

    // Withdrawal and return of the running choice also discard its confirmation.
    await update({ version: 4 });
    await page.locator("#change-meet").click();
    await restart.click();
    await page.evaluate(() => window.withdrawCurrent(true));
    await restart.waitFor({ state: "detached" });
    await page.evaluate(() => window.withdrawCurrent(false));
    await unarmed();

    // Nu can report withdrawal before the list refreshes. Do not offer restart
    // based on the older list, and do not restore the confirmation afterwards.
    await restart.click();
    await update({ withdrawn: true });
    await restart.waitFor({ state: "detached" });
    await update({ withdrawn: false });
    await unarmed();

    await page.evaluate(() => window.longList());
    await settle();
    await bounds();
    assert.ok(await panel.evaluate(element => element.scrollHeight > element.clientHeight));
    const last = panel.getByRole("button", { name: "Provbanan för prov Prov", exact: true });
    await panel.locator("button:enabled").first().focus();
    let reached = false;
    for (let count = 0; count < 40; count++) {
      if (await last.evaluate(element => element === document.activeElement)) { reached = true; break; }
      await page.keyboard.press("Tab");
    }
    assert.ok(reached, "The final meet must be reachable by keyboard");
    const lastBox = await last.boundingBox();
    const panelBox = await panel.boundingBox();
    assert.ok(lastBox.y >= panelBox.y && lastBox.y + lastBox.height <= panelBox.y + panelBox.height + 1);
    await restart.focus();
    await bounds();
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, `byt-traff-${width}-${height}.png`) });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Byt träff: confirmation, day changes, single-click selection and scrolling passed at all four viewports.");
} finally {
  await browser?.close();
  await server.close();
}
