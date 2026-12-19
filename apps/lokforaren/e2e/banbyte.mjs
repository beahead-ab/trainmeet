// LOK-28. Preserve the same duty and train ids when the active plan changes.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { testJag } from "./jag.mjs";

function plan(name) {
  return {
    meet:{id:"prov",name:"Prov"},
    places:[{id:"nby",name:"Norrby",kind:"manned"},{id:"dep",name,code:"Dp",kind:"shadow_yard"}],
    sections:[{id:"s",place_a:"nby",place_b:"dep"}],
    trains:[{id:"t101",number:"101",days:["sat"],operator:name+" AB",calls:[{id:"a",place:"nby"},{id:"b",place:"dep"}]}],
    duties:[{id:"d1",legs:[{train:"t101",from_call:"a",to_call:"b"}]}],
  };
}
const server = await createServer({configFile:false, server:{host:"127.0.0.1",port:0}});
await server.listen();
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  for (const width of [390,320]) {
    const page=await browser.newPage({viewport:{width,height:844}});
    page.setDefaultTimeout(5000);
    // Only the initial Vite bundle can take longer on a cold worker.
    page.setDefaultNavigationTimeout(30000);
    const errors=[];
    page.on("pageerror", e=>errors.push(e.message));
    let driver="a", revision="one", name="Sjövik", number="1";
    const reads=[];
    let hold, wrong, packageOnly;
    await page.route("**/api/drift/1/**", async route=>{
      const headers=revision ? {"X-TrainMeet-Revision":revision} : {};
      if(route.request().url().endsWith("/me")){
        const json=await page.evaluate(([id,n])=>window.answer(id,n),[driver,number]);
        return route.fulfill({headers,json});
      }
      assert.ok(route.request().url().endsWith("/package"));
      reads.push(revision);
      const json=plan(wrong || name);
      if (wrong) headers["X-TrainMeet-Revision"]="future";
      if (packageOnly) headers["X-TrainMeet-Revision"]="transitional";
      if(hold)await hold;
      await route.fulfill({headers,json});
    });
    await page.goto(server.resolvedUrls.local[0]+"apps/lokforaren/e2e/banbyte.html");
    const read=()=>page.evaluate(()=>window.lok.refresh());
    const show=()=>page.evaluate(()=>window.lok.select(window.lok.state.me.service));
    const close=()=>page.evaluate(()=>window.lok.navigate("tag"));
    const line=page.locator("#topologi");
    await read();
    await show();
    await line.getByText("Sjövik").waitFor();
    assert.match(await line.locator("svg").getAttribute("aria-label"),/Norrby.*Sjövik/);
    await close();
    await line.waitFor({state:"detached"});
    await show();
    await line.getByText("Sjövik").waitFor();
    assert.deepEqual(reads,["one"]);
    let release;
    hold=new Promise(r=>release=r);
    revision="two";name="Åsen";number="2";
    const loading=page.waitForRequest("**/package");
    await read();
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
    assert.doesNotMatch(await page.locator("body").innerText(),/Sjövik/,"Föregående bana ligger kvar i tjänstekortet");
    await loading;
    assert.equal(await page.locator(".lok-framsida-nummer").innerText(), "2");
    assert.deepEqual(reads,["one","two"]);
    hold=null;
    revision="three";name="Mellby";number="3";
    await read();
    await line.getByText("Mellby").waitFor();
    release();
    await page.waitForLoadState("networkidle");
    assert.doesNotMatch(await page.locator("body").innerText(),/Åsen|Sjövik/);
    await close();
    await line.waitFor({state:"detached"});
    driver="b";revision="four";name="Östby";
    await read();
    await show();
    await line.getByText("Östby").waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(),/Mellby|Åsen|Sjövik/);
    assert.deepEqual(reads,["one","two","three","four"]);
    // A package can arrive before /me has caught up. Wait for a matching read.
    revision="five";name="Nyby";number="5";wrong="Förtidig";
    const early=page.waitForResponse("**/package");
    await read();
    await (await early).finished();
    await page.waitForLoadState("networkidle");
    assert.doesNotMatch(await page.locator("body").innerText(),/Östby|Förtidig/);
    wrong=null;
    await line.getByText("Nyby").waitFor({timeout:15000});
    assert.deepEqual(reads.slice(-2),["five","five"]);
    // Old hubs supply neither header. Avoid sharing the unverified cache.
    revision=null;name="Hult";
    await read();
    await line.getByText("Hult").waitFor();
    await close();
    await line.waitFor({state:"detached"});
    name="Broby";packageOnly=true;
    await show();
    await line.getByText("Broby").waitFor();
    assert.deepEqual(reads.slice(-2),[null,null]);
    assert.deepEqual(errors,[]);
    console.log(width,"Tjänstekort, omöppning, versionsbyte, fördröjt svar och ny förare OK");
    await page.close();
  }
  await testJag(browser, server.resolvedUrls.local[0]);
} finally {
  await browser?.close();
  await server.close();
}
