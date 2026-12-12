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
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1152 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", console.error);
    await page.route("**/connect.svg?*", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="20" y="90">QR · test</text></svg>' }));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/anslut.html");
    const open = () => page.locator("#connect").click();
    const panel = page.locator("#connect-panel");
    await open();
    await page.waitForFunction(() => window.count() === 1);
    await page.evaluate(() => window.answer("4827"));
    await page.locator("#connect-qr").waitFor();
    const src = await page.locator("#connect-qr").getAttribute("src");
    assert.equal(new URL(src, page.url()).searchParams.get("run"), "a".repeat(64));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "anslut-" + width + ".png") });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.evaluate(() => window.switchMeet("Ny träff"));
    await page.getByText(/Ny träff/).first().waitFor();
    await panel.waitFor({ state: "detached" });
    await open();
    await open(); // close before the first answer
    await open();
    await page.waitForFunction(() => window.count() === 2);
    assert.equal(await page.locator("#connect-qr").count(), 0);
    await page.evaluate(() => window.fail());
    await page.evaluate(() => window.answer("2222"));
    await page.locator("#connect-code").filter({ hasText: "2222" }).waitFor();
    assert.ok((await panel.innerText()).includes("Godkänn driftplatsen i Klienter"));
    assert.ok(!(await panel.innerText()).includes("4827"));
    await open();
    await open();
    await page.evaluate(() => window.access(false));
    await page.locator("#connect").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("3333"));
    await page.evaluate(() => window.access(true));
    await page.locator("#connect").waitFor();
    assert.equal(await panel.count(), 0);
    await open();
    assert.equal(await page.locator("#connect-qr").count(), 0);
    await page.evaluate(() => window.fail());
    await panel.waitFor({ state: "detached" });
    await open();
    await page.evaluate(() => window.logout());
    await page.locator("#connect").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("4444"));
    await page.evaluate(() => window.access(true));
    await page.locator("#connect").waitFor();
    assert.equal(await panel.count(), 0);
    await open();
    await page.evaluate(() => window.answer("5555", ""));
    await panel.waitFor({ state: "detached" });
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    await page.route("**/connect.svg?*", async (route) => {
      await delayed;
      await route.fulfill({ status: 409 }).catch(() => {});
    });
    await open();
    await page.evaluate(() => window.answer("5555"));
    await page.locator("#connect-qr").waitFor({state:"attached"});
    assert.ok(!(await panel.innerText()).includes("5555"));
    await page.evaluate(() => window.access(false));
    await panel.waitFor({state:"detached"});
    release();
    await page.evaluate(() => window.access(true));
    await page.route("**/connect.svg?*", (route) => route.fulfill({ status: 409 }));
    await open();
    await page.evaluate(() => window.answer("5555"));
    await panel.getByText(/Koden kunde inte bekräftas/).waitFor();
    assert.equal(await panel.locator("img").count(), 0);
    assert.ok(!(await panel.innerText()).includes("5555"));
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
