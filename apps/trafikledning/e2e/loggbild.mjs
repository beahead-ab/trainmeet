// Visual comparison to img/hub/logg.jpg with the complete menu and all eight counts.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({configFile:false, server:{host:"127.0.0.1",port:0}});
await server.listen();
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  for (const width of [1920,1366,390,320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport:{width,height:width===1920?1363:844}, timezoneId:"Europe/Stockholm"});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method()!=="GET") errors.push(r.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/loggbild.html");
    await page.getByText("Live",{exact:true}).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const find = page.getByRole("searchbox",{name:"Sök i loggen"});
    const place = page.getByRole("combobox",{name:"Driftplats"});
    const train = page.getByRole("combobox",{name:"Tåg"});
    const groups = page.getByRole("group",{name:"Händelseslag"});
    assert.deepEqual((await groups.locator(".antal").allTextContents()).map(Number),[1087,412,598,6,14,43,5,9]);
    assert.equal(await page.locator("#waiting-count").textContent(),"3");
    assert.equal(await page.locator("#log tr").count(),13);
    assert.equal(await page.getByRole("button",{name:"Ångra"}).count(),1);
    const geometry = () => page.evaluate(() => {
      const area = q => {
        const node = document.querySelector(q);
        const box = node.getBoundingClientRect();
        return [box.x,box.y,box.width,box.height].map(Math.round);
      };
      return {search:area(".log-filters input"), left:area(".log-list"),right:area(".log-panels aside"),
        groups:area(".chips"),columns:[...document.querySelectorAll(".log-list th")].map(el => Math.round(el.getBoundingClientRect().left+parseFloat(getComputedStyle(el).paddingLeft))),
        padding:parseInt(getComputedStyle(document.querySelector(".log-filters input")).paddingLeft),
        height:document.documentElement.scrollHeight};
    });
    const dimensions = await geometry();
    console.log(width,JSON.stringify(dimensions));
    if(process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"loggbild-"+width+".png")});
    await find.focus();
    await find.press("Tab");
    assert.ok(await place.evaluate(el=>document.activeElement===el));
    await place.selectOption("long");
    await page.getByText("Visar 0 av 0").waitFor();
    await place.press("Tab");
    assert.ok(await train.evaluate(el=>document.activeElement===el));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    if(process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"lang-"+width+".png")});
    assert.ok(dimensions.padding >= 30, "Söktexten behöver plats bredvid söksymbolen");
    const chosen = page.locator(".log-filters .log-value").first();
    assert.equal(await chosen.innerText(),"Mellbygodsbangårdens södra infart");
    assert.ok(await chosen.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    assert.match(await page.locator(".log-panels aside").innerText(),/var tredje minut/);
    assert.match(await page.locator(".log-panels aside").innerText(),/När det sista tåget har flyttats frigörs spåret/);
    if(width === 1920) {
      assert.equal(dimensions.search[2],386);
      assert.ok(Math.abs(dimensions.search[1]-86) <= 4);
      assert.ok(Math.abs(dimensions.left[1]-227) <= 5);
      assert.equal(dimensions.left[1],dimensions.right[1]);
      assert.ok(Math.abs(dimensions.right[0]-1530) <= 2);
      assert.equal(dimensions.right[2],358);
      assert.ok(dimensions.groups[3] < 52);
      assert.ok(dimensions.columns.every((x,i) => Math.abs(x-[50,165,279,409,490,645,1223][i]) <= 4));
    }
    await place.selectOption("mb");
    await train.selectOption("41");
    await find.fill("Västby");
    await groups.getByRole("button",{name:/^Klarering/}).click();
    await page.getByText("Visar 1 av 1").waitFor();
    assert.match(await page.locator("#log").innerText(),/14:32:04/);
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
