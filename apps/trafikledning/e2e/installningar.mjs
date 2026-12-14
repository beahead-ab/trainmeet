import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  if (process.env.PROV_BILDER) await mkdir(process.env.PROV_BILDER, { recursive: true });
  for (const [width, height] of [[1920, 1631], [390, 844], [320, 844], [844, 390]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/installningar.html");
    const seconds = page.locator("#set-answer");
    const phone = page.locator("#phone-mly");
    const save = page.locator("#settings-save");
    const time = page.locator("#set-day-time");
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const visit = async (name, v = 4) => {
      await page.evaluate(([name, v]) => window.visit(name, v), [name, v]);
      await settle();
    };
    const hold = name => page.evaluate(name => window.hold(name), name);
    const release = async (name, status) => {
      await page.waitForFunction(name => window.waiting(name), name);
      await page.evaluate(([name, status]) => window.release(name, status ?? undefined), [name, status]);
      await settle();
    };
    const clean = async (answer, number) => {
      assert.equal(await seconds.inputValue(), answer);
      assert.equal(await phone.inputValue(), number);
      assert.equal(await time.inputValue(), "");
      for (const id of ["settings-save", "phone-save", "day-save"]) assert.ok(await page.locator("#" + id).isDisabled(), id);
    };
    await phone.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await clean("3", "201");

    // Keyboard anchors after account controls wrap and with a short viewport.
    for (const id of ["dygnsskifte", "hubben", "automatik"]) {
      await page.locator('.hogar a[href="#' + id + '"]').press("Enter");
      await settle();
      const bounds = await page.locator("#" + id).evaluate(section => ({
        header: document.querySelector(".hubbhuvud").getBoundingClientRect().bottom,
        top: section.querySelector("h2").getBoundingClientRect().top,
        control: section.querySelector("input,button").getBoundingClientRect().bottom,
      }));
      assert.ok(bounds.top >= bounds.header && bounds.control <= height, JSON.stringify({ width, ...bounds }));
    }
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "installningar-" + width + ".png") });

    await seconds.fill("7");
    await phone.fill("208");
    await page.locator("#dygnsskifte").getByText("Automatiskt", { exact: true }).click();
    await time.fill("04:30");
    await visit("Grimslöv");
    assert.equal(await time.inputValue(), "04:30");
    assert.equal(await seconds.inputValue(), "7");
    await visit("Värnamo");
    await clean("9", "302");
    await visit("Grimslöv");
    await clean("3", "201");
    assert.deepEqual(await page.evaluate(() => window.sent), []);

    // A previous visit may return after A → B → A. Both reads and writes expire.
    await hold("save");
    await seconds.fill("7");
    await save.click();
    await hold("phones");
    await hold("automation");
    await visit("Värnamo");
    assert.equal(await seconds.count(), 0);
    assert.equal(await phone.count(), 0);
    await visit("Grimslöv", 5);
    await release("phones");
    await release("automation");
    await release("save");
    await clean("6", "201");

    // A late poll cannot undo a save, or a save undo a newer edit.
    await hold("automation");
    await page.evaluate(() => window.tick(3000));
    await hold("save");
    await seconds.fill("8");
    await save.click();
    await seconds.fill("12");
    await release("save");
    await release("automation");
    assert.equal(await seconds.inputValue(), "12");
    assert.ok(await save.isEnabled());
    await page.locator("#automatik").getByText("Avbryt", { exact: true }).click();
    await clean("8", "201");
    await hold("save");
    await seconds.fill("13");
    await save.click();
    await release("save", 0);
    assert.equal(await seconds.inputValue(), "13");
    assert.ok(await save.isEnabled());

    // Switching during the first POST must prevent a second POST.
    await hold("phone");
    await phone.fill("208");
    await page.locator("#phone-nby").fill("209");
    await page.locator("#phone-save").click();
    await visit("Värnamo");
    await release("phone");
    await clean("9", "302");
    assert.deepEqual(await page.evaluate(() => window.sent.filter(row => row.length === 3)), [["Grimslöv", "mly", "208"]]);

    // Same meet, version and day, but a new run. Only the first number
    // belonged to a request when the old run ended. Do not send the second.
    await hold("phone");
    await phone.fill("305");
    await page.locator("#phone-nby").fill("306");
    await time.fill("04:15");
    await seconds.fill("11");
    await page.locator("#phone-save").click();
    await page.waitForFunction(() => window.waiting("phone"));
    await page.evaluate(() => window.restart());
    await settle();
    await release("phone");
    assert.deepEqual(await page.evaluate(() => window.sent.filter(row => row.length === 3 && row[0] === "Värnamo")), [["Värnamo", "mly", "305"]]);
    await clean("9", "302");

    // Permission loss clears all three forms, even after an unrelated late answer.
    await hold("save");
    await seconds.fill("17");
    await save.click();
    await time.fill("03:45");
    await hold("phone");
    await phone.fill("309");
    await page.locator("#phone-save").click();
    await release("phone", width === 390 ? 401 : 403);
    await release("save");
    for (const input of [seconds, phone, time]) assert.equal(await input.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Inställningar: träff, version, sena svar, behörighet och ankarlänkar godkända.");
} finally {
  await browser?.close();
  await server.close();
}
