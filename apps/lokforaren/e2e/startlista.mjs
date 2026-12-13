// LF2–4, LF18–19. The same paper and times as valj-tjanst, sok-nummer
// and valj-tag. All 48 duty numbers and the two very long names are local.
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
  for (const width of [390,320]) {
    const page = await browser.newPage({ viewport:{width,height:844}, deviceScaleFactor:2, hasTouch:true, isMobile:true });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    const pause = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const shot = async name => {
      if (!process.env.PROV_BILDER) return;
      mkdirSync(process.env.PROV_BILDER,{recursive:true});
      await page.screenshot({path:join(process.env.PROV_BILDER,name+"-"+width+".png")});
    };
    const station = (place, time) => ({ place, time, place_name:{
      s:"Särö",t:"Träkvista",g:"Gårdsjö",c:"Charlottendal",long:"Enmycketlångstationförattprovaskärmensbredd",
    }[place] });
    const row = (n,from,to,start,end,operator,level="easy",driver_name=null,kind="duty") => ({
      service:{kind,id:kind+n}, number:String(n), start:station(from,start), end:station(to,end), operator, level,
      taken:!!driver_name, driver_name, driver:driver_name ? "b" : null, trains:[n===34?"4451":n===20?"2231":String(n)],
      matches_level:level==="medium",
    });
    let items = [
      row(19,"t","c","04:20","05:24","Green Cargo","medium","Olle"),
      row(20,"s","t","05:00","05:58","SJ Regional"),
      row(22,"s","s","05:00","07:19","SJ Regional"),
      row(25,"t","g","05:00","08:55","Tågab","medium","Maja"),
      row(24,"g","g","05:00","08:21","Green Cargo","experienced"),
      row(26,"c","s","05:10","06:30","Hector Rail"),
      row(34,"c","t","05:43","07:13","Green Cargo"),
      row(79,"long","t","06:10","07:10","Ettbolagmedmycketlångtnamn","experienced","Ettlångtförarnamn"),
      ...Array.from({length:40},(_,i) => row(100+i,"t","g","06:20","08:34","Tågab",i===0?"medium":"easy")),
    ];
    let kind = "duty";
    await page.route("**/drivers/services**", route => {
      const q = new URL(route.request().url()).searchParams.get("q");
      const services = q ? items.filter(o => o.number.includes(q)).map(o => ({...o, exact:o.number===q})) : items;
      return route.fulfill({ json:{services,kind,revision:4} });
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    const start = () => page.evaluate(({items,kind}) => {
      const lok = window.lok;
      const me = window.answer("a","20");
      me.service = null;
      me.clock = { ...me.clock, seconds:17530, time:"04:52" };
      lok.clock.accept(me.clock);
      lok.clock.seconds = () => me.clock.seconds;
      document.documentElement.dataset.tema = "morkt";
      lok.state = { ...lok.state, phase:"app", me, language:"sv", meetName:"Höstträffen", query:"", serviceFilters:{}, services:{kind, services:items, revision:4} };
      lok.navigate("tag",true);
      window.scrollTo(0,0);
    },{items,kind});
    await start();
    const rows = page.locator(".lok-tjanst");
    const selects = page.locator(".lok-filter-val select");
    const ids = () => page.locator(".lok-tjanst .lok-nummer").allTextContents();
    const input = page.getByRole("searchbox");
    await rows.first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await rows.count(),48);
    assert.match(await rows.first().innerText(),/06:20/);
    const hard = rows.filter({hasText:"över din nivå"}).first();
    assert.match(await hard.innerText(),/Green Cargo/);
    assert.match(await hard.innerText(),/08:21/);
    const check = async lang => {
      await pause();
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll("body, .lok-tjanst, .lok-tjanst span, .lok-filter, .lok-filter-svar, .lok-framsida")]
          .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.innerText.slice(0,35)]));
      assert.deepEqual(clipped,[],lang+" "+width+" "+JSON.stringify(clipped.slice(0,3)));
      assert.ok(await selects.evaluateAll(els => els.every(el => el.clientHeight >= 42)));
    };
    await check("sv");
    await shot("niva");
    await selects.nth(2).selectOption("all");
    await selects.first().selectOption("04:20");
    assert.deepEqual((await ids()).slice(0,6),["19","20","22","24","25","26"]);
    await shot("start");
    await selects.first().selectOption("05:00");
    await selects.nth(1).selectOption("s");
    assert.deepEqual(await ids(),["20","22"]);
    await shot("saro");
    await selects.nth(2).selectOption("experienced");
    await page.getByText("Inga träffar med de här valen.").waitFor();
    await selects.nth(1).selectOption("long");
    assert.deepEqual(await ids(),["79"]);
    for (const lang of ["sv","nb","da","de","en"]) {
      await page.evaluate(l => window.lok.setLanguage(l), lang);
      await check(lang);
      assert.match(await page.locator(".lok-filter-svar").innerText(),/Enmycketlångstation/);
    }
    await page.evaluate(() => window.lok.setLanguage("sv"));
    await input.fill("34");
    await page.getByText("Träff på numret 34").waitFor();
    assert.equal(await selects.count(),0);
    await shot("nummer");
    for (const lang of ["da","nb","en","de","sv"]) {
      await page.evaluate(l => window.lok.setLanguage(l),lang);
      await check(lang);
      const gap = await page.locator(".lok-nummertraff .lok-knapp").last().evaluate(el =>
        document.querySelector(".tm-bottenmeny").getBoundingClientRect().top - el.getBoundingClientRect().bottom);
      assert.ok(gap>=0,lang+" "+width+" marginal "+gap);
    }
    await page.getByRole("button",{name:"Stämmer inte · leta på starttiden"}).click();
    await page.getByText("Papper 34",{exact:false}).first().waitFor();
    await selects.first().waitFor();
    assert.equal(await selects.first().inputValue(),"");
    await selects.nth(1).selectOption("s");
    assert.deepEqual(await ids(),["20","22"]);
    await page.getByRole("button",{name:"Rensa filter"}).click();
    assert.equal(await rows.count(),48);

    kind = "train";
    items = [
      row(2231,"s","t","05:00","05:48","SJ",null,null,kind),
      row(2512,"t","g","05:00","06:30","Tågab",null,"Maja",kind),
      row(530,"c","s","05:39","06:30","SJ",null,null,kind),
      row(4451,"c","t","05:43","07:13","GC",null,null,kind),
    ];
    await start();
    await page.getByText("Välj tåg",{exact:true}).waitFor();
    assert.equal(await selects.count(),2);
    assert.equal(await page.locator("input[type=file]").count(),0);
    await shot("tag");
    for (const lang of ["sv","nb","da","de","en"]) {
      await page.evaluate(l => window.lok.setLanguage(l),lang);
      await check(lang);
      await input.fill("2231");
      await page.locator(".lok-framsida").waitFor();
      assert.equal(await page.locator(".lok-varning").count(),0);
      assert.equal(await page.locator(".lok-knappar .primar").first().isEnabled(),true);
      await input.fill("2512");
      await page.locator(".lok-framsida-nummer",{hasText:"2512"}).waitFor();
      assert.equal(await page.locator(".lok-knappar .primar").first().isDisabled(),true);
      await input.fill("900");
      await page.locator(".lok-upplysning",{hasText:"900"}).waitFor();
      await page.locator(".lok-upplysning button").click();
      await selects.first().waitFor();
      assert.equal(await page.evaluate(()=>window.lok.state.paper),null);
    }
    await page.evaluate(offer => {
      const lok = window.lok;
      lok.setLanguage("sv");
      const assigned = {...offer,taken:true,driver:"a"};
      lok.state = { ...lok.state, me:{...lok.state.me, service:assigned, claimed_by:"dispatcher"},
        services: { ...lok.state.services, services:lok.state.services.services.map(item => item.number===offer.number ? assigned : item) } };
      lok.navigate("tag",true);
    },items[0]);
    await page.getByText("Från trafikledningen").first().waitFor();
    await shot("utdelat");
    await page.getByRole("button",{name:"Ta tåget",exact:true}).click();
    assert.equal(await page.evaluate(()=>window.lok.state.route),"korplan");
    assert.deepEqual(errors,[]);
    console.log("Startlista",width,"48 tjänster, tid, station, nivå, 4 tåg och 5 språk");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
