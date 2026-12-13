// LF12, LOK-25, LOK-40. Compare lok/ta-over.jpg with the train's current
// section. Väster is a pass, and the previous driver's identity is private.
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
    await page.evaluate(() => {
      const lok = window.lok;
      const me = window.answer("a", "20");
      const end = (place, place_name, time) => ({place, place_name, time});
      const handover = {
        train_number:"2231", from_name:"Gårdsjö", to_name:"Charlottendal", released_at:"05:27",
        next_stops:[end("c","Charlottendal","05:32"), end("t","Träkvista","05:48")],
      };
      const offer = {
        ...me.service, taken:false, driver:null, level:"easy", released_on_line:true, trains:["2231","2232"],
        start:end("s","Särö","05:10"), end:end("t","Träkvista","05:58"), handover,
      };
      const rest = Array.from({length:47}, (_, i) => ({
        service:{kind:"duty", id:"o"+i}, number:String(32+i), level:"easy", taken:i===0, driver_name:i===0?"Jon":null,
        start:end(i===1?"t":"c", i===1?"Träkvista":"Charlottendal", ["05:39","05:42","05:43"][i] ?? "05:59"),
        end:end(i===0?"s":"t", i===0?"Särö":"Träkvista", ["06:34","07:50"][i] ?? "07:13"),
        operator:["SJ Regional","Tågab","Green Cargo"][i],
      }));
      me.service = null;
      me.settings.reality = true;
      me.clock = { ...me.clock, seconds:19690, time:"05:28" };
      document.documentElement.dataset.tema = "morkt";
      lok.clock.accept(me.clock);
      lok.clock.seconds = () => me.clock.seconds;
      lok.state = { ...lok.state, phase:"app", me, meetName:"Höstträffen", services:{kind:"duty", services:[offer,...rest],revision:4} };
      lok.navigate("tag",true);
    });
    const card = page.locator(".lok-utan-forare");
    await card.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const text = await card.innerText();
    assert.match(text,/Tjänst 20 · tåg 2231/);
    assert.match(text,/mellan Gårdsjö och Charlottendal/);
    assert.match(text,/Släppt 05:27/);
    assert.match(text,/Charlottendal 05:32 · Träkvista 05:48/);
    assert.match(text,/05:58/);
    assert.doesNotMatch(text,/Väster|Kim|2232/);
    assert.equal(await page.locator(".lok-tjanst").count(),47);
    assert.match(await page.locator(".lok-avsnitt").first().innerText(),/48/);
    assert.match(await page.locator(".lok-tjanst").first().innerText(),/SJ Regional/);
    if (process.env.PROV_BILDER) {
      mkdirSync(process.env.PROV_BILDER,{ recursive:true });
      await page.screenshot({path:join(process.env.PROV_BILDER,"ta-over-"+width+".png")});
    }
    for (const language of ["sv","en","da","nb","de"]) {
      await page.evaluate(lang => window.lok.setLanguage(lang), language);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.match(await card.innerText(),/Gårdsjö.*Charlottendal/s);
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.querySelector("button").getBoundingClientRect().bottom < document.querySelector(".tm-bottenmeny").getBoundingClientRect().top &&
        document.documentElement.scrollWidth <= innerWidth + 1), language+" "+width);
    }
    for (const mode of ["off","late","older","arrived"]) {
      await page.evaluate(mode => {
        const { lok } = window;
        const { me, services } = lok.state;
        me.settings.reality = mode !== "off";
        services.revision = mode === "late" ? 3 : mode === "older" ? null : 4;
        if (mode === "arrived") services.services[0].handover = null;
        lok.navigate("tag",true);
      },mode);
      await card.locator(".lok-byte").waitFor({ state:"detached" });
      assert.doesNotMatch(await card.innerText(),/Gårdsjö|05:27/);
      assert.match(await card.innerText(),/2231, 2232/);
    }
    assert.deepEqual(errors,[]);
    console.log("Ta över",width,"fem språk, rätt tåg, sträcka, två stopp, avstängt, sent svar, äldre Hubb och ankomst");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
