// Drive the real Förare component against delayed, synthetic answers.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1245 } });
    await page.route("**/api/drift/1/drivers/connect.svg", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/forare.html");
    const pending = () => page.waitForFunction(() => window.pendingReads() === 1);
    const sara = page.locator("#forarna li").filter({ hasText: "Sara" });
    await pending();
    await page.evaluate(() => window.answer("Sara"));
    await sara.waitFor();
    await page.locator("#forare img").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "forare-" + width + ".png"), fullPage: true });
    const pick = sara.locator("select");
    assert.equal(await pick.inputValue(), "duty:24");
    await pending();
    await page.evaluate(() => window.answer("Sara", true));
    await sara.locator("button:disabled").waitFor();
    assert.equal(await pick.inputValue(), "");
    await pick.selectOption("duty:33");
    assert.ok(await sara.locator("button").isEnabled());
    await pending();
    await page.evaluate(() => window.meet("B"));
    await page.waitForFunction(() => window.pendingReads() === 2);
    assert.equal(await page.locator("#forare").count(), 0);
    await page.evaluate(() => window.answer("Tidigare"));
    await page.evaluate(() => window.answer("Nuvarande"));
    await page.getByText("Nuvarande", { exact: true }).waitFor();
    await pending();
    await page.locator("input[name=reality]").click();
    await page.locator("#forare").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("Gammalt svar"));
    await pending();
    assert.equal(await page.locator("#forare").count(), 0);
    await page.evaluate(() => window.meet("B", false));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    await page.evaluate(() => window.meet("B", true));
    await page.waitForFunction(() => window.pendingReads() === 2);
    await page.evaluate(() => { window.answer("Tidigare"); window.answer("Lokledare", false, true); });
    await page.getByText("Lokledare", { exact: true }).first().waitFor();
    assert.ok(await page.locator("input[name=reality]").isDisabled());
    assert.equal(await page.locator("#slapp-in-lokledare").count(), 0);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
