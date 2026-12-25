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
    const page = await browser.newPage({ locale: "sv-SE", viewport: {width, height: width === 1920 ? 2711 : 844}});
    page.on("pageerror", e => console.error(e.message));
    // Let Vite finish the cold build before timing the controls.
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/klockkort.html");
    page.setDefaultTimeout(4500);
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
    const tabs = page.getByRole("group",{name:"Visa trafik"});
    if(width < 1120) {
      for (const [name,id] of [["Till trafiken","nu-trafik"],["Version och drift","nu-sida"]]) {
        await page.getByRole("button",{name,exact:true}).click();
        assert.equal(await page.evaluate(() => document.activeElement.id),id);
      }
      assert.deepEqual(await writes(),[]);
    }
    assert.deepEqual(await tabs.locator("button .antal").allTextContents(), ["5","64","1","1","3"]);
    const select = name => tabs.getByRole("button",{name}).click();
    const sections = page.locator("#nu-strackor tbody tr");
    assert.equal(await sections.count(),6);
    const occupied = sections.filter({hasText:"8042"});
    assert.match(await occupied.innerText(), /Belagd/);
    assert.match(await occupied.innerText(), /Mellby.*spår 4.*14:40/);
    assert.match(await sections.filter({hasText:"41"}).innerText(),/Väntar på svar/);
    assert.match(await sections.filter({hasText:"116"}).innerText(),/Klar/);
    assert.match(await sections.filter({hasText:"Sjöhagen"}).innerText(),/Direkt/);
    const side = page.locator("#nu-sida");
    assert.match(await side.innerText(),/Pi i Grimslöv/);
    assert.match(await side.innerText(),/5 min/);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await fits());
    if (width === 1920) assert.ok((await side.boundingBox()).x > (await tabs.boundingBox()).x + 1000);
    await select(/^Tåg/);
    assert.equal(await page.locator("#legs tr").count(),64);
    // Narrow screens used to wrap "8042" into "804" + "2". A table
    // can fit its frame and still split every train number and time.
    const train = page.locator("#legs tr").filter({has:page.getByText("8042",{exact:true})});
    const checkLeg = async () => {
      for (const value of ["8042","14:29","14:40","4"]) {
        const field = train.getByText(value,{exact:true});
        assert.ok(await field.evaluate(el => {
          const text = document.createRange();
          text.selectNodeContents(el);
          const rects = text.getClientRects();
          const frame = el.closest(".ram").getBoundingClientRect();
          return rects.length === 1 && rects[0].left >= frame.left - 1 && rects[0].right <= frame.right + 1;
        }), value + " ska rymmas på en rad vid " + width + " px");
      }
      const table = page.locator("table").filter({has:train});
      assert.equal(await table.getByRole("columnheader").count(),6);
      assert.equal(await train.getByRole("cell").count(),6);
      assert.ok(await table.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1));
      assert.match(await train.innerText(),/Östby → Mellby/);
      assert.match(await train.innerText(),/På väg/);
    };
    await checkLeg();
    await select(/^På linjen/);
    assert.equal(await page.locator("#legs tr").count(),1);
    assert.match(await page.locator("#legs").innerText(),/8042/);
    await checkLeg();
    if (width === 320) {
      await page.evaluate(() => document.body.style.fontSize = "30px");
      await checkLeg();
      await page.evaluate(() => document.body.style.removeProperty("font-size"));
    }
    await select(/^Väntar på svar/);
    assert.equal(await page.locator("#cases li").count(),1);
    assert.match(await page.locator("#cases").innerText(),/41/);
    await select(/^Ändringar/);
    assert.equal(await page.locator("#change-list li:visible").count(),3);
    await page.locator("#new-change").click();
    assert.equal(await page.locator("#change-panel .slag button").count(),10);
    assert.ok(await fits());
    await page.locator("#new-change").click();
    await select(/^Sträckor/);
    await page.locator("#switch-open").click();
    await page.locator("#switch-go").waitFor();
    assert.equal(await page.locator("#switch-changes [aria-pressed=true]").count(),2);
    assert.ok(await fits());
    if(process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"nu-trafik-"+width+".png"),fullPage:true});
    for (const input of [{admin:false}, {leader:{hub_name:"Fjärr-Pi",silent:1}}]) {
      await show(input);
      assert.equal(await page.locator("#changes,#switch,#automatiken,#nu-settings,#nu-strackor").count(),0);
      assert.match(await page.locator("#legs").innerText(),/8042/);
      if (input.leader) assert.match(await side.innerText(), /Fjärr-Pi/);
      else assert.doesNotMatch(await side.innerText(),/Pi i Grimslöv/);
    }
    await show();
    await show({detected:[{section:"C",place_a:"m",place_b:"o"}]});
    assert.equal(await sections.filter({hasText:"Belagd enligt detekteringen"}).count(),2);
    assert.equal(await sections.filter({hasText:"Belagd enligt detekteringen"}).filter({hasText:"Fri"}).count(),0);
    await show({legs:[], clearances:[{clearance_id:"p",section:"B",from_place:"v",to_place:"m",train_number:"67",status:"approved"}]});
    assert.match(await sections.filter({hasText:"67"}).innerText(),/Klar/);
    await show();
    assert.deepEqual(await writes(),[]);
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
