// LF3, LF4, LOK-18, LOK-19. The number on the paper must fit beside the camera.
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
  for (const width of [320,390]) {
    const page = await browser.newPage({ viewport:{width,height:844}, deviceScaleFactor:2, isMobile:true, hasTouch:true });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    const done = { service:{kind:"duty",id:"d1"}, number:"1", trains:["101","104"], done:true, taken:false,
      start:{time:"06:00",place:"nby",place_name:"Norrby"}, end:{time:"07:34",place:"nby",place_name:"Norrby"} };
    let resume;
    const slow = new Promise(resolve => { resume = resolve; });
    await page.route("**/drivers/services**", async route => {
      const number = new URL(route.request().url()).searchParams.get("q");
      if (number === "2") await slow;
      const offer = number === "1" ? done : { ...done, service:{kind:"duty",id:"d"+number}, number, done:false };
      await route.fulfill({json:{kind:"duty",revision:5,services:[{...offer,exact:true}]}});
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    await page.evaluate(offer => {
      const lok = window.lok;
      const me = window.answer("a","1");
      me.service = null;
      lok.state = { ...lok.state, phase:"app", me, meetName:"Provbanan", services:{kind:"duty", services:[offer]} };
      document.documentElement.dataset.tema = "morkt";
      lok.navigate("tag",true);
    },done);
    const input = page.getByRole("searchbox");
    await input.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) {
      mkdirSync(process.env.PROV_BILDER,{recursive:true});
      await page.screenshot({path:join(process.env.PROV_BILDER,"nummer-"+width+".png")});
    }
    for (const language of ["sv","nb","da","en","de"]) {
      await page.evaluate(lang => window.lok.setLanguage(lang), language);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const [need,space] = await input.evaluate(el => {
        const sample = document.createElement("span");
        const style = getComputedStyle(el,"::placeholder");
        sample.style.cssText = "position:absolute;white-space:pre";
        sample.style.font = style.font;
        sample.style.letterSpacing = style.letterSpacing;
        sample.textContent = el.placeholder;
        document.body.append(sample);
        const need = sample.getBoundingClientRect().width;
        sample.remove();
        const field = getComputedStyle(el);
        return [need,el.clientWidth-parseFloat(field.paddingLeft)-parseFloat(field.paddingRight)];
      });
      assert.ok(need <= space, language+" "+width+" px: "+need+" > "+space);
    }
    await page.evaluate(() => window.lok.setLanguage("sv"));
    const camera = page.locator(".lok-kamera");
    assert.ok(await camera.evaluate(el => el.clientWidth>=44 && el.clientHeight>=44));
    const file = page.waitForEvent("filechooser");
    await camera.click();
    assert.ok((await file).isMultiple());
    await input.fill("1");
    await page.getByText("Träff på numret 1").waitFor();
    assert.equal(await input.inputValue(),"1");
    assert.equal(await page.getByRole("button",{name:"Det är min tjänst"}).count(),0);
    await page.getByText("Klar",{exact:true}).first().waitFor();
    await input.fill("3");
    await page.getByText("Träff på numret 3").waitFor();
    const take = page.getByRole("button",{name:"Det är min tjänst"});
    await take.waitFor();
    const request = page.waitForRequest("**/services?q=2");
    await input.fill("2");
    await request;
    await page.getByText("Söker …",{exact:true}).waitFor();
    assert.equal(await take.count(),0);
    assert.equal(await page.locator(".lok-framsida-nummer").count(),0);
    resume();
    await page.getByText("Träff på numret 2").waitFor();
    assert.equal(await page.locator(".lok-framsida-nummer").textContent(),"2");
    await take.waitFor();
    assert.deepEqual(errors,[]);
    console.log("Nummer från pappret", width, "fem språk, kamera och avslutad tjänst");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
