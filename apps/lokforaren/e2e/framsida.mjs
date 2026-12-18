// LF4, LOK-19. The two fronts in lok/foto-traff.jpg and lok/foto-saknas.jpg.
// Fixed comparison data. No camera, no image reader and no billable requests.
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
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    for (const mode of ["traff", "andra", "saknas"]) {
      await page.evaluate(mode => {
        const lok = window.lok;
        const me = window.answer("a", "20");
        const end = (place, place_name, time) => ({ place, place_name, time });
        const hit = mode === "traff";
        const start = hit ? end("s","Särö","05:00") : end("c","Charlottendal","03:01");
        const finish = hit ? end("t","Träkvista","05:58") : end("s","Särö","05:36");
        const operator = hit ? "SJ Regional" : "Green Cargo";
        const offer = { ...me.service, taken:false, driver:null, level:"medium", trains:["2231"], start, end:finish, operator };
        const match = { offer, start:"same", end:"same", operator:"same", number:"different" };
        const near = ["14","15"].map((number,i) => ({
          ...match, start:"different", end:"different", operator:i ? "different" : "unknown",
          offer:{ ...offer, number, service:{ kind:"duty", id:"d"+number }, trains:[i ? "4423" : "2320"],
            start:end("c","Charlottendal", i ? "03:24" : "03:15"),
            end:end("s","Särö",i ? "05:22" : "05:19"), operator:i ? "SJ" : null },
        }));
        me.service = null;
        me.clock = { ...me.clock, seconds:hit ? 17570 : 10215, time:hit ? "04:52" : "02:50" };
        document.documentElement.dataset.tema = "morkt";
        lok.clock.accept(me.clock);
        lok.clock.seconds = () => me.clock.seconds;
        const number = hit ? "34" : "24";
        const comparison = { number, start, end:finish, operator, matches:hit ? [match] : mode === "saknas" ? [] : near };
        const preview = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="96"><rect width="72" height="96" fill="white"/><text x="7" y="24" font-size="12">Tjänst '+number+'</text><path d="M7 39h55M7 48h43M7 57h50M7 74h38" stroke="#667"/></svg>');
        lok.state = { ...lok.state, phase:"app", me, language:"sv", meetName:"Höstträffen", comparison, pages:[{preview}] };
        lok.navigate("papper",true);
      },mode);
      const front = page.locator(".lok-jamfor");
      const offers = front.locator(".lok-forslag");
      await front.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const words = await front.innerText();
      if (mode === "traff") {
        assert.match(words,/Tjänst 34/);
        assert.match(words,/Tjänst 20/);
        assert.match(words,/2231/);
        assert.equal(await offers.locator(".same").count(),3);
        assert.equal(await offers.locator(".different").count(),1);
        assert.match(await offers.getByRole("button").innerText(),/20/);
      } else {
        assert.match(words,/Tjänst 24/);
        assert.equal(await offers.count(), mode === "andra" ? 2 : 0);
        if (mode === "saknas") assert.match(words,/Inget förslag/);
        else {
          assert.match(words, /Granska · 14/);
          assert.doesNotMatch(words, /Ta tjänsten/);
          for (const selector of [".lok-tillbaka", ".lok-tjanstval .lok-knappar button:last-child"]) {
            await offers.first().getByRole("button").click();
            await page.locator(".lok-framsida-nummer").waitFor();
            assert.equal(await page.locator(".lok-framsida-nummer").innerText(), "14");
            assert.equal(await page.evaluate(() => window.lok.state.paper), "24");
            await page.locator(selector).click();
            assert.equal(await page.evaluate(() => window.lok.state.route), "papper");
            await front.waitFor();
          }
        }
      }
      if (process.env.PROV_BILDER) {
        mkdirSync(process.env.PROV_BILDER, { recursive:true });
        await page.screenshot({path:join(process.env.PROV_BILDER,mode+"-"+width+".png")});
      }
      for (const lang of ["sv","en","da","nb","de"]) {
        await page.evaluate(lang => window.lok.setLanguage(lang), lang);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.ok(await front.evaluate(el => document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...el.querySelectorAll("button,section,p")].every(c => c.scrollWidth <= c.clientWidth + 1)), mode+lang+width);
        assert.equal(await front.locator(".lok-knappar button").count(), 2);
        if (mode === "traff") assert.ok(await offers.getByRole("button").evaluate(el =>
          el.getBoundingClientRect().bottom <= document.querySelector(".tm-bottenmeny").getBoundingClientRect().top),lang+width);
      }
    }
    assert.deepEqual(errors, []);
    console.log("Framsida",width,"5 språk, 34/20, flera förslag och ingen träff");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
