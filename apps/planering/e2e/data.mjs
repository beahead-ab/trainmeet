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
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1575 } });
    page.setDefaultTimeout(4500);
    page.on("pageerror", console.error);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    const phone = page.getByLabel("Telefon Mellby");
    await phone.fill("202");
    await phone.press("Enter");
    await phone.focus();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"data-"+width+".png")});
    const save = page.locator("#save");
    await page.locator("#undo").click();
    assert.equal(await phone.inputValue(), "201");
    assert.ok(await save.isDisabled());
    await page.locator("#redo").click();
    assert.equal(await phone.inputValue(), "202");
    await save.click();
    assert.ok(await page.locator("#undo").isDisabled());
    assert.ok(await page.locator("#redo").isDisabled());
    await phone.fill("203");
    await phone.press("Enter");
    await page.evaluate(() => window.reply(200));
    await page.getByText("Ändringen är sparad.",{exact:true}).waitFor();
    const detail = page.locator("#detail .par").filter({hasText:"Telefon"}).locator("dd");
    assert.equal(await detail.innerText(), "203");
    assert.ok(await save.isEnabled());
    await page.locator("#undo").click();
    assert.equal(await phone.inputValue(), "202");
    assert.equal(await detail.innerText(), "202");
    await page.locator("#redo").click();
    await save.click();
    assert.deepEqual(await page.evaluate(() => window.sent), [
      { revision: 4, changes: [{ place: "Mly", phone: "202" }] },
      { revision: 5, changes: [{ place: "Mly", phone: "203" }] },
    ]);
    await page.evaluate(() => window.reply(500));
    await page.locator("#save:enabled").waitFor();
    assert.equal(await phone.inputValue(), "203");
    await save.click();
    await page.evaluate(() => window.reply(412));
    await page.locator("#detail").waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => window.sent.length), 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
