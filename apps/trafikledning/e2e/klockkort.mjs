// No live endpoints. Check keyboard, midnight, day change, external clock and read-only views.
import { chromium } from "playwright-core";
import { createServer } from "vite";
import assert from "node:assert/strict";
import { join } from "node:path";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.CHROME_PATH});
  for (const width of [1920,390,320,768]) {
    const page = await browser.newPage({viewport: {width, height: width === 1920 ? 2711 : 844}});
    page.setDefaultTimeout(4500);
    page.on("pageerror", e => console.error(e.message));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/klockkort.html");
    const show = args => page.evaluate(args => {
      window.show(args);
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    },args);
    const writes = () => page.evaluate(() => window.writes);
    const field = page.locator("#jump-slider");
    await field.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) {
      await page.screenshot({path:join(process.env.PROV_BILDER,"klockkort-" + width + ".png")});
      await page.locator("#nu-clock").screenshot({path:join(process.env.PROV_BILDER,"kort-" + width + ".png")});
    }
    // An untouched slider must follow the actual clock. A hand-picked time stays put.
    await show({clock:{seconds: 52400, time:"14:33"}});
    assert.equal(await field.inputValue(), "873", "Samma tid som klockan fram till första valet");
    const card = page.locator("#nu-clock");
    assert.match(await card.innerText(),/v4 körs/);
    assert.match(await card.innerText(),/v5 finns/);
    assert.equal(await card.locator(".trafikdygn").count(),3);
    const active = card.locator('[aria-current="date"]');
    assert.match(await active.innerText(),/Lördag/);
    assert.equal(await active.locator(".tidsstaplar i").count(),48);
    assert.ok(await active.locator(".tidsstaplar i[data-antal]:not([data-antal='0'])").count() > 0);
    assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width < 700) {
      const choose = page.getByLabel("Visa dygn");
      await choose.selectOption("1");
      await page.getByText(/Du tittar på dag 1/).waitFor();
      assert.equal(await page.locator("#jump-slider,#jump").count(),0);
      await page.getByRole("button", {name:"Till dag 2", exact:true}).click();
      await field.waitFor();
      assert.deepEqual(await writes(),[]);
    }
    await field.press("ArrowRight");
    await show({clock:{seconds: 52500, time:"14:35"}});
    assert.match(await page.locator(".klockprov").innerText(),/8042/);
    assert.equal(await field.inputValue(),"874");
    assert.equal(await page.locator("#jump-time").inputValue(),"14:34");
    await field.press("End");
    assert.equal(await field.getAttribute("aria-valuetext"), "23:59");
    assert.deepEqual(await writes(),[]);
    await page.locator("#jump").click();
    assert.deepEqual((await writes()).map(({action,time,game_day})=>[action,time,game_day]),[["jump","23:59",2]]);
    await show({clock:{running:false,seconds: 86340,time:"23:59"},jump:{seq:44,from_time:"14:35",to_time:"23:59",closed:1}});
    await page.locator("#undo-jump").click();
    assert.equal((await writes())[1].jump,44);
    await show({clock:{seconds: 86460,time:"00:01"}});
    assert.equal(await field.inputValue(),"1");
    assert.match(await active.innerText(),/Lördag/);
    await page.locator("#jump-time").fill("03:45");
    assert.equal(await field.inputValue(),"225");
    await show({game_day:3,traffic_day:"sun",clock:{game_day:3,time:"05:00",seconds:18000}});
    assert.equal(await field.inputValue(),"300");
    assert.match(await active.innerText(),/Söndag/);
    const external_clock = {name:"Testpass",available:true,can_control:false};
    for (const input of [{admin:false}, {leader:{hub_name:"Pi",silent:1}}, {external_clock}]) {
      await show(input);
      assert.equal(await page.locator("#jump-slider,#jump,#clock-toggle").count(),0);
    }
    await show({external_clock:{...external_clock,can_control:true}});
    assert.equal(await page.locator("#clock-toggle").count(),1);
    assert.equal(await page.locator("#jump-slider,#jump").count(),0);
    await show({elapsedMs: 60000, external_clock:{...external_clock,available:false}});
    assert.equal(await card.locator("time").innerText(),"14:32");
    await show({elapsedMs: 60000, stale:true});
    assert.equal(await card.locator("time").innerText(),"14:32");
    assert.equal(await page.locator("#clock-controls,#jump,#new-day").count(),0);
    await show({elapsedMs: 15000});
    assert.equal(await card.locator("time").innerText(),"14:33");
    await card.locator(".klockfart summary").click();
    assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    assert.equal((await writes()).length,2);
    await card.locator("#clock-toggle").click();
    await card.getByRole("button", {name: "6×",exact:true}).click();
    await card.locator(".klockbyte summary").click();
    assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await card.locator("#new-day").click();
    assert.equal((await writes())[2].action, "stop");
    assert.equal((await writes())[3].speed, 6);
    assert.equal((await writes())[4].time, "05:00");
    await show({clock:{running:false}});
    await card.locator("#clock-toggle").click();
    assert.equal((await writes())[5].action, "start");
    console.log(width,"Tre dygn, halvtimmesstaplar, klocka, tidshopp, ångra, midnatt, FastClock, läsare och följare OK");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
