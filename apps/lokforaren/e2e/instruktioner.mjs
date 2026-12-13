// LF21 and LOK-34. Same language, sizes, clock, theme and text as lok/instruktioner.jpg.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const text = `Före start
Hämta ditt köruppdrag hos lokledaren. Kontrollera lokets adress innan du kör ut från uppställningen.

På linjen
Kör aldrig ut på linjen utan besked från tågklareraren eller körsignal. Högsta hastighet står i köruppdraget.

Om något händer
Stanna tåget och säg till trafikledningen i appen eller hos närmaste tågklarerare.`;
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    const show = (body, filename, active = true) => page.evaluate(([body, filename, active]) => {
      const lok = window.lok;
      const me = window.answer("a", "20");
      if (!active) me.service = null;
      document.documentElement.dataset.tema = "morkt";
      me.clock = { ...me.clock, time: "04:52", seconds: 17540 };
      lok.clock.accept(me.clock);
      lok.clock.seconds = () => me.clock.seconds;
      const instructions = { text: body ? { sv: body } : {}, pdf: filename ? "/instructions.pdf" : null, filename };
      lok.state = { ...lok.state, phase: "app", me, meetName: "Höstträffen", instructions };
      lok.navigate("instruktioner", true);
    }, [body, filename, active]);
    const shot = async label => {
      if (!process.env.PROV_BILDER) return;
      mkdirSync(process.env.PROV_BILDER, { recursive: true });
      await page.screenshot({ path: join(process.env.PROV_BILDER, "instruktioner-" + width + "-" + label + ".png") });
    };
    const measure = () => page.evaluate(() => {
      const bounds = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      };
      return { width: document.documentElement.scrollWidth, card: bounds(".lok-instruktioner"),
        links: bounds(".lok-lankar"), back: bounds("main .lok-knapp.stor"), nav: bounds(".tm-bottenmeny"),
        overflow: [...document.querySelectorAll("main, .lok-instruktioner *, .lok-lankar, .lok-lankar a, .lok-lankar span")]
          .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => [e.tagName, e.scrollWidth - e.clientWidth]) };
    });
    await show(text, "Höstträffen.pdf");
    await page.getByText("Före start", { exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.deepEqual(await page.locator("main h2").allTextContents(), ["Före start", "På linjen", "Om något händer"]);
    const normal = await measure();
    console.log(width, normal);
    assert.deepEqual(normal.overflow, []);
    assert.equal(normal.width, width);
    assert.ok(normal.back[1] + normal.back[3] < normal.nav[1], "Tillbaka ovanför flikarna");
    for (const link of await page.locator(".lok-lankar a, .lok-lankar button").all()) {
      assert.ok((await link.boundingBox()).height >= 44);
    }
    await shot("normal");
    const long = "Instruktioner_för_Höstträffens_deltagare_och_lokförare_bilaga_24.pdf";
    await show(text + "\n\n" + long, long);
    await page.getByText(long, { exact: true }).waitFor();
    await page.locator(".lok-lankar a").evaluate(el => el.scrollIntoView({ block: "center" }));
    await shot("lang");
    const extended = await measure();
    console.log(width, extended);
    assert.deepEqual(extended.overflow, []);
    assert.equal(extended.width, width);
    for (const lang of ["da", "nb", "de", "en", "sv"]) {
      await page.evaluate(lang => window.lok.setLanguage(lang), lang);
      const local = await measure();
      assert.equal(local.width, width, lang);
      assert.deepEqual(local.overflow, [], lang);
      assert.match(await page.locator(".lok-lankar a").innerText(), /24\.pdf/);
    }
    await show(null, long, false);
    await page.locator(".lok-instruktioner").waitFor({ state: "detached" });
    assert.equal(await page.locator(".lok-lankar button").count(), 0);
    assert.equal(await page.locator(".lok-lankar a").count(), 1);
    await show(text, null);
    await page.locator(".lok-lankar button").waitFor();
    assert.equal(await page.locator(".lok-lankar a").count(), 0);
    await page.locator(".lok-lankar button").tap();
    assert.equal(await page.evaluate(() => window.lok.state.sheet), "messages");
    assert.equal(await page.getByRole("radio").count(), 4);
    await page.locator(".lok-avbryt").tap();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.locator("main .lok-knapp.stor").tap();
    assert.equal(await page.evaluate(() => window.lok.state.route), "korplan");
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
