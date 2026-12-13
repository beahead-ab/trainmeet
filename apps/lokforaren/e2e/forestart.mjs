// LF14 and LOK-41. Tjänst 20 from lok/fore-start.jpg. Synthetic start and first departure.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    await page.evaluate(() => {
      const lok = window.lok;
      const me = window.answer("a", "20");
      const clock = { ...me.clock, time: "04:36", seconds: 16580 };
      const rows = [
        ["Särö", null, "05:10", "1", "Vänd loket på vändskivan i Särö"],
        ["Gårdsjö", "05:21", "05:23", "2"],
        ["Träkvista", "05:48", null, "2"],
      ].map(([place_name, arrival, departure, track, note], i) => ({
        place_name, place: "p" + i, call: "c" + i, place_code: "P" + i, train: "r", train_number: "2231",
        first_of_train: i === 0, last: i === 2, stops: true, arrival, departure, track, note,
      }));
      me.service.trains = ["2231"];
      me.service.start = { time: "05:00", place: "p0", place_name: "Särö" };
      me.start = { time: "05:00", seconds: 18000 };
      me.driver.state = "waiting_start";
      me.clock = clock;
      const korplan = { service: me.service.service, number: "20", clock, settings: {reality: false}, rows };
      document.documentElement.dataset.tema = "morkt";
      lok.clock.accept(clock);
      lok.clock.seconds = () => clock.seconds;
      lok.notificationsAskable = () => false;
      lok.state = { ...lok.state, phase:"app", meetName:"Höstträffen", me, korplan, papers: {"duty:d1": "34"} };
      lok.navigate("korplan", true);
    });
    const panel = page.locator(".lok-fore");
    await panel.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const shot = async name => {
      if (!process.env.PROV_BILDER) return;
      mkdirSync(process.env.PROV_BILDER, {recursive:true});
      await page.screenshot({path:join(process.env.PROV_BILDER, name + "-" + width + ".png")});
    };
    const texts = await panel.innerText();
    assert.ok(texts.includes("Vänd loket på vändskivan i Särö"));
    for (const word of ["24 min", "≈ 6 min", "04:36", "04:40", "04:50", "05:00", "05:10", "Inväntar start", "mot Gårdsjö"]) {
      assert.ok(texts.includes(word), word);
    }
    await shot("start");
    const sizes = [];
    for (const lang of ["da", "de", "en", "nb", "sv"]) {
      await page.evaluate(language => window.lok.setLanguage(language), lang);
      sizes.push(await page.evaluate(language => {
        const bottom = document.querySelector(".lok-fore .lok-knappar").getBoundingClientRect().bottom;
        const nav = document.querySelector(".tm-bottenmeny").getBoundingClientRect().top;
        return { language, bottom: Math.ceil(bottom), nav: Math.floor(nav), width: document.documentElement.scrollWidth };
      }, lang));
    }
    console.log(width, sizes);
    await page.evaluate(() => window.lok.setReminders(false));
    await shot("tyst");
    assert.ok(!(await panel.innerText()).includes("med ljud"));
    assert.ok((await panel.innerText()).includes("Körplanen öppnas"));
    assert.ok(sizes.every(s => s.width === width && s.bottom <= s.nav));
    await page.evaluate(() => {
      const { lok } = window;
      lok.state.korplan.rows[0].note = "Långanteckning".repeat(12);
      lok.setLanguage("sv");
    });
    await panel.getByText(/Långanteckning/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await panel.getByRole("button", {name:"Visa körplanen"}).tap();
    await page.locator(".lok-nu").waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
