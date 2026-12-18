// LOK-28, LF15, om-taget.jpg. Synthetic duty based on the seven example rows.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { testBanan } from "./banan.mjs";
import { testPapper } from "./papper.mjs";

const route = ["Särö","Gårdsjö","Väster","Charlottendal","Träkvista"];
const visit = (id, place, arrival, departure, track, note) =>
  ({id,place,arrival,departure,track,note,stops:place!=="p2",day_offset:0});
const pkg = {
  meet:{id:"prov",name:"Höstträffen"},
  places:route.map((name,i)=>({id:"p"+i,code:"P"+i,name,kind:i===2?"halt":"manned"})).reverse(),
  sections:[{id:"s1",place_a:"p0",place_b:"p1"},{id:"s2",place_a:"p1",place_b:"p3"},{id:"s3",place_a:"p3",place_b:"p4"}],
  trains:[
    {id:"t1",number:"2231",days:["sat"],operator:"SJ Regional",calls:[
      visit("before","p0",null,"04:29","9","Utanför tjänsten"),
      visit("a","p0",null,"05:10","1","Före avgång, vänd loket på vändskivan och koppla till vagnarna på spår 1."),
      visit("b","p1","05:21","05:23","2"),
      visit("c","p2","05:29","05:29",null),
      visit("d","p3","05:32","05:34","3","Möte med tåg 2236 här."),
      visit("e","p4","05:48",null,"2","Ställ upp tåget på spår 2 och koppla loss loket."),
    ]},
    {id:"t2",number:"2231",days:["sun"],operator:"Söndagståget",calls:[
      visit("f","p4",null,"10:10","5","Söndagens tjänst"),visit("h","p3","10:24","10:26","3"),
      visit("i","p1","10:35","10:37","2"),visit("g","p0","10:48",null,"1")
    ]},
  ],
  duties:[{id:"d1",name:"20",legs:[
    {train:"t1",from_call:"a",to_call:"e",locomotive:"Rc 1",dcc_address:"0031",consist:"Två B7"},
    {train:"t2",from_call:"f",to_call:"g",locomotive:"Du 2",dcc_address:"78"},
  ]}],
};
const server=await createServer({configFile:false,server:{host:"127.0.0.1",port:0}});
await server.listen();
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  for (const width of [390,320]) {
    const page=await browser.newPage({viewport:{width,height:width===390?2200:844},deviceScaleFactor:width===390?2:1,hasTouch:true});
    const errors=[];
    page.setDefaultTimeout(5000);
    page.on("pageerror",err=>errors.push(err.message));
    page.on("request",r=>{if(r.method()!=="GET")errors.push(r.method());});
    let plan=pkg;
    let held;
    await page.route("**/api/drift/1/package",async r=>{
      if(held) await held;
      await r.fulfill({headers:{"X-TrainMeet-Revision":"v1","X-TrainMeet-Traffic-Day":"sat"},json:plan});
    });
    const url=server.resolvedUrls.local[0]+"apps/lokforaren/e2e/banbyte.html";
    await page.goto(url);
    const show=(night=false,mine=false)=>page.evaluate(({night,mine})=>{
      const lok=window.lok;
      const me=window.answer("a","20");
      const offer={ ...me.service, taken:false,driver:null,level:"easy",operator:"SJ Regional",trains:["2231"],
        start:{place:"p0",place_name:"Särö",time:night?"23:40":"05:10"},
        end:{place:"p4",place_name:"Träkvista",time:night?"00:20":"05:48",day_offset:night?1:0} };
      me.service=mine?offer:null;
      if (mine) me.assignment="prov";
      me.planRevision="v1";
      document.documentElement.dataset.tema="morkt";
      document.documentElement.lang="sv";
      me.clock.time="04:53";
      me.clock.seconds=17620;
      lok.clock.accept(me.clock);
      lok.clock.seconds=()=>17620;
      lok.state={...lok.state,phase:"app",me,meetName:"Höstträffen"};
      lok.paperHint("34");
      lok.select(offer);
    },{night,mine});
    await show();
    await page.locator("#topologi").waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    const shot=async label=>{if(process.env.PROV_BILDER)await page.screenshot({path:join(process.env.PROV_BILDER,"tjanst-"+width+"-"+label+".png")});};
    await shot("sv");
    // taget.jpg. All choices fit above the tabs, regardless of how many
    // calls come after them. No claim is made while reading the duty.
    await page.setViewportSize({width, height:width===390 ? 844 : 640});
    const summary=page.locator(".lok-tjanstval");
    const take=summary.getByRole("button",{name:"Ta tjänsten",exact:true});
    const read=summary.getByRole("button",{name:"Läs hela tjänsten"});
    const note=summary.getByRole("button",{name:/Allmänna instruktioner/});
    const bottom=(await page.locator(".tm-bottenmeny").boundingBox()).y;
    for (const button of [note,read,take]) {
      const box=await button.boundingBox();
      assert.ok(box.y >= 0 && box.y+box.height <= bottom, "Knappar på första skärmen");
    }
    assert.match(await summary.innerText(),/34 på ditt papper/);
    assert.equal(await summary.locator(".lok-startadress b").textContent(),"0031");
    assert.doesNotMatch(await summary.innerText(),/Du 2/);
    assert.equal(await summary.locator("a[download]").count(),0);
    await shot("kort");
    await read.press("Enter");
    await page.locator("#lok-hela:focus").waitFor();
    await page.getByRole("button",{name:"Tillbaka till kortet"}).press("Enter");
    assert.ok(await read.evaluate(el=>el.matches(":focus")));
    await note.press("Enter");
    await page.locator(".lok-anvisningar").waitFor();
    await page.getByRole("button",{name:"Tillbaka till kortet"}).press("Enter");
    await take.waitFor();
    assert.match(await summary.innerText(),/34 på ditt papper/);
    // Returning remounts the card. Even a cached plan arrives after the buttons.
    const table=page.locator(".lok-tidtabell");
    await table.waitFor();

    // #902. Read the instructions longer than the one-minute cache lifetime.
    // The front and actions belong to the offer; the details need the plan.
    await note.press("Enter");
    await page.locator(".lok-anvisningar").waitFor();
    await page.clock.setFixedTime(new Date(Date.now()+65000));
    let release;
    held=new Promise(resolve=>release=resolve);
    const reading=page.waitForRequest("**/package");
    await page.getByRole("button",{name:"Tillbaka till kortet"}).press("Enter");
    await reading;
    await take.waitFor();
    await read.press("Enter");
    const loading=page.locator("#lok-hela:focus [role=status]");
    await loading.waitFor();
    assert.equal(await loading.innerText(),"Hämtar tidtabell och bana …");
    assert.equal(await page.locator(".lok-tidtabell, .lok-startadress, #topologi").count(),0);
    await shot("vantar");
    for (const lang of ["da","nb","en","de","sv"]) {
      await page.evaluate(l=>window.lok.setLanguage(l),lang);
      assert.ok(await loading.evaluate(el=>el.innerText.length>0 && el.scrollWidth<=el.clientWidth+1),lang);
    }
    release();
    held=null;
    await table.waitFor();
    await page.locator("#topologi").waitFor();
    assert.equal(await page.locator("#lok-hela [role=status]").count(),0);
    assert.equal(await page.locator("#lok-hela:focus").count(),1);
    assert.equal(await summary.locator(".lok-startadress b").textContent(),"0031");
    await page.getByRole("button",{name:"Tillbaka till kortet"}).press("Enter");
    await page.setViewportSize({width,height:width===390?2200:844});
    assert.equal(await table.count(),1,"Tidtabellen saknas före Ta tjänsten");
    if(width===320) {
      await table.evaluate(node=>node.scrollIntoView({block:"center"}));
      await shot("tider");
    }
    assert.deepEqual(await table.locator("time").allTextContents(),["05:10","05:21","05:23","05:29","05:32","05:34","05:48"]);
    const content=await table.innerText();
    assert.match(content,/Väster.*ej uppehåll/);
    assert.equal(content.match(/Möte med tåg 2236 här/g)?.length,1);
    assert.doesNotMatch(await page.locator("body").innerText(),/Söndag|Utanför tjänsten/);
    assert.ok(await page.getByRole("button",{name:"Ta tjänsten"}).isVisible());
    assert.match(await page.locator("#topologi svg").getAttribute("aria-label"),/Särö.*Gårdsjö.*Charlottendal.*Träkvista/);
    const equipment = page.locator(".lok-dragfordon");
    assert.equal(await equipment.count(),1);
    assert.deepEqual(await equipment.locator("dd").allTextContents(),["Rc 1","0031","Två B7"]);
    assert.doesNotMatch(await page.locator(".lok-fordon").innerText(),/Du 2/);
    for(const lang of ["da","nb","en","de","sv"]) {
      await page.evaluate(l=>window.lok.setLanguage(l),lang);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll(".lok-tidtabell, .lok-tidtabell td, .lok-tidtabell th, .lok-dragfordon, .lok-dragfordon dt, .lok-dragfordon dd")].every(e=>e.scrollWidth<=e.clientWidth+1)),lang);
      assert.equal(await equipment.locator(".lok-adress").innerText(),"0031");
      assert.equal(await table.locator("time").count(),7);
    }
    // Large text must not cut off the minutes or squeeze a note into
    // the narrow arrival column. Keep the table accessible.
    const large=await page.addStyleTag({content:`
      .lok-tidtabell { font-size:32px }
      .lok-tidtabell table { font-size:30px }
      .lok-tidtabell th, .lok-tidtabell .lok-tidslag, .lok-tidtabell .lok-spartext { font-size:24px }
    `});
    assert.ok(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      [...el.querySelectorAll("td.tm-mono")].every(td=>td.scrollWidth<=td.clientWidth+1) &&
      [...el.querySelectorAll(".lok-besoksnot td")].every(td=>td.clientWidth>=el.clientWidth-2)));
    assert.equal(await table.getByRole("row").count(),11);
    assert.equal(await table.getByRole("cell").count(),31);
    await large.evaluate(el=>el.remove());
    const map=page.locator(".lok-topologi-ram");
    const visible=async name=>map.evaluate((box,name)=>{
      const rect=box.getBoundingClientRect();
      const text=[...box.querySelectorAll("text")].find(node=>node.textContent===name).getBoundingClientRect();
      return text.left>=rect.left && text.right<=rect.right;
    },name);
    assert.ok(await visible("Särö"),"Öppna vid avgångsplatsen även när tåget går åt vänster");
    for (const name of ["Gårdsjö","Charlottendal","Träkvista"]) assert.ok(await visible(name),name);
    assert.ok(await map.evaluate(box=>{
      const bounds=[...box.querySelectorAll("text")].map(e=>e.getBoundingClientRect()).sort((a,b)=>a.left-b.left);
      return bounds.every((b,i)=>!i || b.left-bounds[i-1].right>=9);
    }),"Namnen ska vara läsbara utan överlapp");
    if(width===320) {
      await map.evaluate(node=>node.scrollIntoView({block:"center"}));
      await shot("karta");
    }
    // When the line is wider than the phone it must start on the right, at Särö.
    plan=structuredClone(pkg);
    Object.assign(plan.duties[0].legs[0],{locomotive:"X".repeat(120),dcc_address:"01234567",consist:"W".repeat(120)});
    for (const stop of plan.places) if (["p1","p3"].includes(stop.id)) stop.name+="s södra godsbangård";
    await page.goto(url);
    await show();
    await map.waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    assert.ok(await map.evaluate(box=>box.scrollWidth>box.clientWidth));
    assert.ok(await equipment.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.equal(await summary.locator(".lok-startadress b").textContent(),"01234567");
    assert.ok(await visible("Särö"));
    await map.focus();
    await page.keyboard.press("Home");
    assert.ok(await visible("Träkvista"));
    await page.keyboard.press("End");
    assert.ok(await visible("Särö"));
    // The duty starts before midnight. The last three visits are from
    // an older plan without explicit offsets. The stop in Gårdsjö spans two days.
    plan=structuredClone(pkg);
    const calls=plan.trains[0].calls;
    Object.assign(calls[1],{departure:"23:40"});
    Object.assign(calls[2],{arrival:"23:55",departure:"00:02"});
    Object.assign(calls[3],{arrival:"00:08",departure:"00:08"});
    Object.assign(calls[4],{arrival:"00:12",departure:"00:14"});
    Object.assign(calls[5],{arrival:"00:20"});
    await page.goto(url);
    await show(true);
    await table.getByText("00:02",{exact:true}).waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    for (const lang of ["da","nb","en","de","sv"]) {
      await page.evaluate(l=>window.lok.setLanguage(l),lang);
      assert.deepEqual(await table.locator("td.tm-mono").allTextContents(),
        ["23:40","23:55","00:02+1","00:08+1","00:12+1","00:14+1","00:20+1"]);
      assert.ok(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
        [...el.querySelectorAll("td")].every(td=>td.scrollWidth<=td.clientWidth+1)),lang);
      assert.ok(await table.evaluate(el => [...el.querySelectorAll("td small")].every(day => {
        const time = day.previousElementSibling.getBoundingClientRect();
        const mark = day.getBoundingClientRect();
        return day.getClientRects().length === 1 && mark.left >= time.right &&
          mark.top < time.bottom && mark.bottom > time.top;
      })), "Dygn och klockslag måste rymmas på samma rad · " + lang);
    }
    await table.evaluate(node=>node.scrollIntoView({block:"center"}));
    await shot("natt");
    assert.ok(await table.evaluate(el => [...el.querySelectorAll("th, td b")].every(cell => {
      const text = document.createRange();
      text.selectNodeContents(cell);
      return text.getClientRects().length <= 1;
    })), "Rubrikerna och stationsnamnen i exemplet ska rymmas på en rad");
    // #907. The file link may be completely hidden under the fixed tabs,
    // even when the browser thinks it is inside the viewport.
    if (width===320) {
      plan=structuredClone(pkg);
      plan.duties[0].original_sha256="a".repeat(64);
      await page.setViewportSize({width,height:568});
      await page.goto(url);
      await show(false,true);
      const file=page.getByRole("link",{name:"Hämta tjänstens original som PDF"});
      await file.waitFor();
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      const read=page.getByRole("button",{name:"Läs hela tjänsten"});
      const inView=control=>control.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el===document.activeElement && [r.top+1,r.bottom-1].every(y=>
          el.contains(document.elementFromPoint(r.left+r.width/2,y)));
      });
      await read.focus();
      await page.keyboard.press("Tab");
      assert.ok(await inView(file),"PDF-länken ska synas ovanför flikarna");
      await page.keyboard.press("Shift+Tab");
      assert.ok(await inView(read),"Läs hela tjänsten ska synas när man går tillbaka");
    }
    assert.deepEqual(errors,[]);
    console.log(width,"Hela tjänsten före val, anmärkningar, rätt trafikdag och fem språk OK");
    await page.close();
  }
  await testBanan(browser, server.resolvedUrls.local[0]);
  await testPapper(browser, server.resolvedUrls.local[0]);
} catch (error) {
  // Only a known source file and its line. No request, input or page content.
  const place=error.stack?.match(/\/(tjanstekort|banan|papper)\.mjs:(\d+):\d+/);
  const source=place ? place[1]+".mjs,line="+place[2] : "tjanstekort.mjs";
  console.log("::error file=apps/lokforaren/e2e/"+source+"::Lokföraren · tjänstens kort, banan och pappret");
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
