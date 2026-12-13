// LF11, LOK-24 and LOK-41. Tjänst 20 from lok/korplan-andrad.jpg.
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
      const clock = { ...me.clock, time: "05:15", seconds: 18930 };
      const rows = [
        ["Särö", null, "05:10", "1", "Före avgång: vänd loket på vändskivan och koppla på spår 1."],
        ["Gårdsjö", "05:21", "05:25", "3"],
        ["Väster", null, "05:29", null],
        ["Charlottendal", "05:32", "05:34", "3", "Möte med tåg 2236 här."],
        ["Träkvista", "05:48", null, "2"],
      ].map(([place_name, arrival, departure, track, note], i) => ({
        place_name, place: "p" + i, call: "c" + i, place_code: "P" + i, train: "r", train_number: "2231",
        first_of_train: i === 0, last: i === 4, stops: i !== 2, arrival, departure, track, note, changed: i === 1,
        changes: i === 1 ? [
          {field: "track", seconds: 18840, previous: "2"},
          {field: "departure", seconds: 18840, previous: "05:23"},
        ] : [],
      }));
      me.service.trains = ["2231"];
      me.clock = clock;
      const korplan = { service: me.service.service, number: "20", clock, settings: {reality: false}, rows };
      document.documentElement.dataset.tema = "morkt";
      lok.clock.accept(clock);
      lok.clock.seconds = () => clock.seconds;
      lok.state = { ...lok.state, phase:"app", me, korplan, papers: {"duty:d1": "34"} };
      lok.marks.note(rows, clock.seconds);
      lok.navigate("korplan", true);
    });
    const banner = page.locator(".lok-andrat-banner");
    await banner.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForFunction(() => document.querySelector(".lok-nu")?.getBoundingClientRect().top < 480);
    assert.match(await banner.innerText(), /05:14/);
    const changed = page.locator(".lok-andrade-varden");
    const values = await changed.allTextContents();
    assert.equal(values.length, 2);
    assert.match(values[0], /spår 3 .*spår 2/);
    assert.match(values[1], /05:25 .*05:23/);
    assert.match(await page.locator(".lok-nasta").innerText(), /Gårdsjö/);
    const positions = await page.evaluate(() => {
      const pos = selector => Math.round(document.querySelector(selector).getBoundingClientRect().top);
      const last = [...document.querySelectorAll(".lok-andrade-varden")].at(-1);
      return { header: pos(".lok-sidhuvud"), top: Math.ceil(document.querySelector(".tm-sidhuvud").getBoundingClientRect().bottom),
        banner: pos(".lok-andrat-banner"), line: pos(".lok-nu"), last: Math.ceil(last.getBoundingClientRect().bottom),
        track: pos(".lok-andrade-varden"), panel: pos(".lok-nasta"), width: document.documentElement.scrollWidth };
    });
    console.log(width, positions);
    if (process.env.PROV_BILDER) {
      mkdirSync(process.env.PROV_BILDER, {recursive:true});
      await page.screenshot({path:join(process.env.PROV_BILDER, "körplan-" + width + ".png")});
    }
    assert.equal(positions.width, width);
    assert.ok(positions.header >= positions.top - 1);
    assert.ok(positions.last < positions.panel);
    for (const language of ["da", "de", "en", "nb", "sv"]) {
      await page.evaluate(lang => window.lok.setLanguage(lang), language);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, language);
      assert.match(await changed.last().textContent(), /05:23/);
    }
    await page.evaluate(() => {
      window.lok.clock.seconds = () => 18840 + 600;
      window.lok.navigate("korplan", true);
    });
    await banner.waitFor({state:"detached"});
    assert.equal(await changed.count(), 0);
    assert.match(await page.locator(".lok-tidsaxel").innerText(), /05:25/);
    // At a later stop the clock follows along. A driver looking back must keep their place.
    const advance = seconds => page.evaluate(seconds => {
      window.lok.clock.seconds = () => seconds;
      window.lok.navigate("korplan", true);
    }, seconds);
    await advance(5 * 3600 + 33 * 60);
    await page.waitForFunction(() => window.scrollY > 0);
    assert.ok(await page.evaluate(() => {
      const line = document.querySelector(".lok-nu").getBoundingClientRect();
      return line.top >= document.querySelector(".tm-sidhuvud").getBoundingClientRect().bottom &&
        line.bottom < document.querySelector(".lok-nasta").getBoundingClientRect().top;
    }));
    await page.locator(".lok-tidsaxel").dispatchEvent("touchstart");
    await page.evaluate(() => window.scrollTo(0, 0));
    await advance(5 * 3600 + 35 * 60);
    await page.waitForFunction(() => document.querySelector(".lok-nu").textContent.includes("05:35"));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.setViewportSize({width: 720, height: 360});
    assert.equal(await page.locator(".lok-nasta").evaluate(e => getComputedStyle(e).position), "static");
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
