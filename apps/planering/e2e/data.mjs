import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { visits } from "./besok.mjs";
import { filterColumns } from "./kolumnfilter.mjs";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  await visits(browser, server.resolvedUrls.local[0]);
  await filterColumns(browser, server.resolvedUrls.local[0]);
  // At 520 px the header scrolls out of the way. Above it the header sticks.
  for (const height of [520, 521]) {
    const page = await browser.newPage({ viewport: { width: 844, height } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    await page.locator("tr").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.locator(".tm-hoppa").press("Enter");
    await page.waitForURL("**#innehall");
    await page.waitForFunction(() => {
      const header = document.querySelector(".tm-sidhuvud").getBoundingClientRect();
      const main = document.querySelector("#innehall").getBoundingClientRect();
      return Math.abs(main.top - (innerHeight <= 520 ? 0 : header.bottom)) <= 1;
    });
    await page.close();
  }
  for (const width of [320, 390, 1440]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height:844 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    await page.locator("#blocks button").filter({hasText:"Köruppdrag"}).click();
    await page.locator('[aria-labelledby="block-duties"] tbody tr').first().click();
    const detail = page.locator("#detail");
    await detail.getByText(/alla som kan läsa/).waitFor();
    const address = detail.getByLabel("DCC-adress").first();
    const second = detail.getByLabel("DCC-adress").nth(1);
    await address.fill("31x");
    await address.press("Enter");
    assert.ok(await page.locator("#save").isDisabled());
    await address.fill("0031");
    await address.press("Enter");
    await second.fill("7");
    await second.press("Enter");
    await page.locator("#undo").click();
    assert.equal(await second.inputValue(),"");
    await page.locator("#redo").click();
    assert.equal(await second.inputValue(),"7");
    assert.equal(await address.inputValue(),"0031");
    assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.locator("#save").click();
    await page.waitForFunction(()=>window.sent.length===1);
    assert.deepEqual(await page.evaluate(()=>window.sent[0]), {revision:4, changes:[
      { duty:"d0",train:"t0",from_call:"0-0",to_call:"0-2",vehicle_field:"dcc_address",value:"0031" },
      { duty:"d0",train:"t0",from_call:"0-2",to_call:"0-4",vehicle_field:"dcc_address",value:"7" },
    ]});
    await page.evaluate(()=>window.reply(412));
    await page.locator("#missing-edits").waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    await page.close();
  }
  // #743. A source row is a file. The other rows can refer to more than one file.
  for (const width of [320, 1366]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height:844 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html?filer");
    await page.locator("#blocks").getByRole("button", { name: "6 Underlag" }).click();
    const files = page.locator('[aria-labelledby="block-sources"] tbody');
    const types = files.locator("td:nth-child(2)");
    const source = page.locator("#filter-source");
    const detail = page.locator("#detail");
    await types.first().waitFor();
    assert.deepEqual(await types.allTextContents(), ["JSON", "ST", "BILD", "GRAF", "STN", "CAD"]);
    await types.first().click();
    assert.match(await detail.innerText(), /64 tåg med 412 besök/);
    assert.match(await detail.innerText(), /Regel från planeringsfilen/);
    assert.match(await detail.innerText(), /Tomt omlopp/);
    const linked = detail.getByRole("button", { name: "Visa 412 tågbesök" });
    await linked.waitFor();
    assert.doesNotMatch(await detail.innerText(), /Lästa sidor/);
    await source.selectOption("1");
    assert.equal(await detail.count(), 0);
    assert.deepEqual(await types.allTextContents(), ["ST"]);
    assert.equal(await page.locator('[aria-labelledby="block-places"] tbody tr').count(), 3);
    await files.locator("tr").press("Enter");
    assert.match(await detail.innerText(), /Stationslistor/);
    assert.match(await detail.innerText(), /Inget eget i utkastet|\d+ (driftplats|tågbesök)/);
    assert.match(await detail.innerText(), /Jämförd med planeringsfilen/);
    assert.match(await detail.innerText(), /2 av 3 rader stämmer/);
    assert.equal(await linked.count(), 0);
    await detail.evaluate(el => el.scrollIntoView({ block: "center" }));
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "fil-dom-" + width + ".png") });
    assert.doesNotMatch(await detail.innerText(), /64 tåg|Regel från|Tomt omlopp/);
    await page.locator("#clear").click();
    for (const [term, file] of [["GRAF", "Tidtabell.pdf"], ["banbild", "Banan.pdf"], ["utsida", "Mellby.station.json"], ["från CAD", "Hallens anläggning.json"]]) {
      await page.locator("#search").fill(term);
      assert.equal(await types.count(), 1);
      await types.click();
      assert.equal(await detail.locator("h2").innerText(), file);
      if (file.endsWith(".pdf")) {
        const pages = detail.locator(".par").filter({ hasText: "Lästa sidor" }).locator("dd");
        assert.equal(await pages.innerText(), file === "Banan.pdf" ? "2" : "1");
        if (process.env.PROV_BILDER && file === "Banan.pdf") {
          await detail.evaluate(el => el.scrollIntoView({ block: "center" }));
          await page.screenshot({ path: join(process.env.PROV_BILDER, "fil-sidor-" + width + ".png") });
        }
      } else assert.doesNotMatch(await detail.innerText(), /Lästa sidor/);
      assert.doesNotMatch(await detail.innerText(), /64 tåg|Regel från|Tomt omlopp/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await page.locator("#search").fill("Grimslöv.json");
    await files.locator("tr").press("Enter");
    await linked.press("Enter");
    await page.locator('[aria-labelledby="block-calls"] tbody tr:focus').waitFor();
    assert.equal(await source.inputValue(), "0");
    assert.equal(await page.locator("#search").inputValue(), "");
    assert.match(await page.locator("#block-calls").innerText(), /412 av 412/);
    assert.equal(await detail.count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.close();
  }
  for (const [width, height] of [[1920,1575], [1366,768], [390,844], [320,844]]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height } });
    page.setDefaultTimeout(4500);
    page.on("pageerror", console.error);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    const phone = page.getByLabel("Telefon Mellby");
    await phone.fill("202");
    await phone.press("Enter");
    await phone.focus();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"data-"+width+".png")});
    const layout = await page.evaluate(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      const rows = s => new Set(Array.from(document.querySelectorAll(s), el => el.offsetTop)).size;
      return {
        card: rect("#data").width,
        saveAligned: Math.abs(rect("#save").top - rect("#search").top) < 8,
        chips: rows("#blocks button"),
        sources: rows(".vald-rad .kalla"),
        tables: Array.from(document.querySelectorAll("#data .rulla"), el => el.scrollWidth - el.clientWidth),
        overflow: ["#data",".chiprad",".filterrad","#detail"].map(s => {
          const el = document.querySelector(s);
          return el.scrollWidth - el.clientWidth;
        }),
      };
    });
    assert.deepEqual(await page.locator('#blocks [aria-pressed="true"]').allTextContents(), ["8 Driftplatser", "5 Sträckor"]);
    assert.equal(await page.locator("#row-count").innerText(), "13 rader · 1 osparad ändring");
    assert.deepEqual(layout.overflow, [0,0,0,0]);
    assert.equal(layout.sources, 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (width >= 1366) {
      assert.equal(layout.card, width === 1920 ? 1856 : 1318);
      assert.ok(layout.saveAligned);
      assert.deepEqual(layout.tables, [0,0]);
      if (width === 1920) assert.equal(layout.chips, 1);
    } else {
      for (const table of await page.locator("#data .rulla").all()) {
        assert.ok(await table.evaluate(el => {
          const before = el.scrollLeft;
          el.scrollLeft = el.scrollWidth;
          const scrolled = el.scrollLeft > before && window.scrollX === 0;
          el.scrollLeft = before;
          return scrolled;
        }));
      }
    }
    if (process.env.PROV_BILDER && width < 400) {
      await page.evaluate(() => window.scrollTo(0,0));
      await page.screenshot({path:join(process.env.PROV_BILDER,"filter-"+width+".png")});
    }
    const lines = page.locator('[aria-labelledby="block-sections"] tbody');
    const east = lines.getByRole("row").filter({has: page.getByText("C", {exact:true})});
    assert.match(await east.innerText(), /Mellby · Mot Östby/);
    assert.match(await lines.innerText(), /Mellby · Mot Sjöhagen/);
    if (width === 1920) {
      const size = await page.locator('[aria-labelledby="block-places"] tbody tr').first().boundingBox();
      assert.ok(size.height >= 58 && size.height < 68, JSON.stringify(size));
      assert.ok(await page.locator("#detail .varifran").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    }
    // Choose a place and a section without a pointer. Enter inside a field
    // edits its value, so row navigation must not also handle that event.
    const places = page.locator('[aria-labelledby="block-places"] tbody');
    assert.equal(await places.locator('tr[tabindex="0"]').count(), 1);
    assert.equal(await lines.locator('tr[tabindex="0"]').count(), 1);
    await lines.locator('tr[tabindex="0"]').focus();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    assert.ok(await east.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    assert.ok(await east.evaluate(row => {
      const bounds = row.getBoundingClientRect();
      return bounds.top >= document.querySelector("header").getBoundingClientRect().bottom - 1 &&
        bounds.bottom <= innerHeight + 1 && getComputedStyle(row).outlineStyle !== "none";
    }));
    await page.keyboard.press("Tab");
    const trackChoice = east.getByRole("combobox", {name:"Spår", exact:true});
    assert.ok(await trackChoice.evaluate(el => el === document.activeElement));
    await page.keyboard.press("ArrowUp");
    assert.equal(await trackChoice.inputValue(), "single");
    await page.keyboard.press("ArrowDown");
    assert.equal(await trackChoice.inputValue(), "double");
    await page.locator("#undo").click();
    await page.locator("#undo").click();
    const heading = page.locator("#detail h2");
    assert.equal(await heading.innerText(), "C · Mellby – Östby");
    assert.match(await page.locator("#detail").innerText(), /Mellby · Mot Östby/);
    await page.locator("#detail").getByRole("button",{name:"Stäng"}).press("Enter");
    assert.ok(await east.evaluate(el => el === document.activeElement));
    await places.locator('tr[tabindex="0"]').focus();
    await page.keyboard.press("Home");
    for(let i=0;i<3;i++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    assert.equal(await heading.innerText(), "Mly · Mellby");
    await page.keyboard.press("Tab");
    assert.ok(await phone.evaluate(el => el === document.activeElement));
    assert.equal(await phone.inputValue(), "202");
    await phone.press("End");
    await phone.press("ArrowLeft");
    assert.equal(await phone.evaluate(el => el.selectionStart), 2);
    if (width === 1366 || width === 320) {
      await page.locator("#filter-source option").last().evaluate(el => {
        el.textContent = "Stationslista-" + "Långt-filnamn-".repeat(12) + ".pdf";
      });
      assert.ok(await page.locator(".filterrad").evaluate(el => el.scrollWidth <= el.clientWidth));
      await page.locator("#search").fill("Mot Östby");
      assert.equal(await lines.locator("tr").count(), 1);
      assert.match(await lines.innerText(), /Mellby · Mot Östby/);
      await page.locator("#search").fill("Mellby");
      assert.equal(await page.locator('[aria-labelledby="block-places"] tbody tr').count(), 1);
      await page.locator("#clear").click();
      assert.equal(await phone.inputValue(), "202");
      assert.equal(await page.locator('[aria-labelledby="block-places"] tbody tr').count(), 8);
      if (width === 320) {
        const overflow = await page.evaluate(() => {
          const nodes = [...document.querySelectorAll("#data,#data *,#fjarromraden,#fjarromraden *")];
          const sizes = nodes.map(el => parseFloat(getComputedStyle(el).fontSize));
          nodes.forEach((el,i) => el.style.setProperty("font-size", (2*sizes[i])+"px", "important"));
          return ["#data", "#add-source", "#new-area", "#fjarromraden", ".chiprad", ".filterrad", "#detail", "#detail dd"]
            .filter(s => [...document.querySelectorAll(s)].some(el => el.scrollWidth > el.clientWidth+1));
        });
        assert.deepEqual(overflow, []);
        assert.ok(await page.locator("#filter-certainty").evaluate(el => {
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = getComputedStyle(el).font;
          return ctx.measureText(el.selectedOptions[0].text).width + 32 <= el.clientWidth;
        }));
      }
      await page.close();
      continue;
    }
    const info = page.locator("#detail dl");
    assert.match(await info.innerText(), /TKL Mellby · v3/);
    assert.match(await info.innerText(), /Mot Västby · Vänster → B/);
    assert.match(await info.innerText(), /Mot Östby · Höger → C/);
    assert.match(await info.innerText(), /Mot Sjöhagen · Höger → E/);
    if (process.env.PROV_BILDER) {
      await info.evaluate(el => el.scrollIntoView({block:"center"}));
      await page.screenshot({path:join(process.env.PROV_BILDER,"utsida-"+width+".png")});
    }
    const save = page.locator("#save");
    await page.locator("#undo").click();
    assert.equal(await phone.inputValue(), "201");
    assert.ok(await save.isDisabled());
    await phone.fill("");
    await phone.press("Tab");
    assert.equal(await phone.inputValue(), "");
    await page.locator("#undo").click();
    assert.equal(await phone.inputValue(), "201");
    await phone.focus();
    await phone.press("Tab");
    assert.ok(await save.isDisabled());
    const station = page.getByLabel("Station för Mellby");
    await station.selectOption("alt");
    assert.match(await info.innerText(), /Alternativ · v1 · osparat val/);
    assert.doesNotMatch(await lines.innerText(), /Mot Östby|Mot Sjöhagen/);
    assert.ok(!(await info.innerText()).includes("→ B"));
    await station.selectOption("");
    assert.doesNotMatch(await lines.innerText(), /Mot Östby|Mot Sjöhagen/);
    assert.ok(!(await info.innerText()).includes("Utfarter"));
    await page.locator("#undo").click();
    await page.locator("#undo").click();
    assert.match(await info.innerText(), /TKL Mellby · v3/);
    assert.match(await east.innerText(), /Mellby · Mot Östby/);
    await phone.fill("202");
    await phone.press("Enter");
    await page.locator("#undo").click();
    await page.locator("#redo").click();
    assert.equal(await phone.inputValue(), "202");
    await save.click();
    assert.ok(await page.locator("#undo").isDisabled());
    assert.ok(await page.locator("#redo").isDisabled());
    await phone.fill("203");
    await phone.press("Enter");
    await page.evaluate(() => window.reply(200));
    await page.getByText("Ändringen är sparad.",{exact:true}).waitFor();
    const detail = page.locator("#detail .par").filter({hasText:"Telefon"}).locator("dd");
    assert.match(await info.innerText(), /TKL Mellby · v3/); // v4 is available but not pinned
    assert.match(await station.locator("option:checked").innerText(), /version 3/);
    assert.equal(await detail.locator("strong").innerText(), "203");
    assert.match(await detail.innerText(), /Träffens leknummer/);
    assert.ok(await save.isEnabled());
    await page.locator("#undo").click();
    assert.equal(await phone.inputValue(), "202");
    assert.equal(await detail.locator("strong").innerText(), "202");
    await page.locator("#redo").click();
    await save.click();
    assert.deepEqual(await page.evaluate(() => window.sent), [
      { revision: 4, changes: [{ place: "Mly", phone: "202" }] },
      { revision: 5, changes: [{ place: "Mly", phone: "203" }] },
    ]);
    await page.evaluate(() => window.reply(500));
    await page.locator("#save:enabled").waitFor();
    assert.equal(await phone.inputValue(), "203");
    await page.locator("tr").filter({hasText:"Vby"}).first().click();
    const other = page.getByLabel("Telefon Västby");
    await other.fill("207");
    await other.press("Enter");
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    const tracks = page.locator("#blocks button").filter({hasText:"27 Spår"});
    await tracks.click();
    const pick = async (name, track) => {
      const row = page.locator('[aria-labelledby="block-tracks"] tr').filter({has:page.locator("td:first-child").filter({hasText:name})})
        .filter({has:page.locator("td:nth-child(2)").getByText(track, {exact:true})});
      await row.click();
      assert.equal(await page.locator("#detail h2").innerText(), name + " · spår " + track);
      assert.equal(await page.locator("tr.vald-rad").count(), 1);
    };
    await pick("Västby", "1");
    const yard = page.getByRole("group", {name:"Rangeringsmål"});
    const goal = name => yard.getByRole("checkbox", { name, exact:true });
    await goal("Mellby").check();
    assert.equal(await goal("Västby").count(),0);
    await pick("Mellby", "1");
    assert.equal(await goal("Fy Syd").isChecked(),false);
    await goal("Fy Syd").check();
    await goal("Västby").check();
    await page.locator("#undo").click();
    assert.ok(!await goal("Västby").isChecked() && await goal("Fy Syd").isChecked());
    await page.locator("#redo").click();
    assert.ok(await goal("Västby").isChecked());
    assert.ok(await yard.evaluate(el=>{
      const rects=[...el.querySelectorAll("label")].map(node=>node.getBoundingClientRect());
      return el.scrollWidth<=el.clientWidth+1 && rects.every((r,i)=>r.height>=44 && (!i || r.top>=rects[i-1].bottom));
    }),"Varje mål behöver en egen läsbar rad");
    if (process.env.PROV_BILDER) {
      await yard.evaluate(el => {el.scrollTop=0;el.scrollIntoView({block:"center"});});
      await page.screenshot({path:join(process.env.PROV_BILDER,"mal-"+width+".png")});
    }
    await pick("Mellby", "5b");
    assert.equal(await goal("Fy Syd").isChecked(),false);
    assert.ok((await page.locator("#detail").innerText()).includes("8572"));
    if (process.env.PROV_BILDER) {
      await page.locator("#detail h2").evaluate(el => el.scrollIntoView({block:"center"}));
      await page.screenshot({path:join(process.env.PROV_BILDER,"spar-"+width+".png")});
    }
    await save.click();
    const goals = await page.evaluate(()=>window.sent.at(-1).changes.filter(c=>"destinations" in c));
    assert.deepEqual(goals.at(-1),{place:"Mly",track:"1",destinations:["FyS","Vby"]});
    await page.evaluate(() => window.reply(412));
    await page.locator("#detail").waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => window.sent.length), 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const conflict = page.locator("#missing-edits");
    await conflict.waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await conflict.locator("li").filter({hasText:"Rangeringsmål"}).count(),3);
    for(let i=0;i<3;i++) await page.locator("#undo").click();
    await page.locator("#undo").click(); // Västby
    await page.locator("#undo").click(); // Mellby
    await conflict.waitFor({state:"detached"});
    await page.locator("tr").filter({hasText:"Vby"}).first().click();
    await page.locator("#detail").getByRole("button", {name:"5a", exact:true}).click();
    await page.locator("tr").filter({hasText:"Mly"}).first().waitFor();
    await page.locator("#redo").click();
    await page.locator("#redo").click();
    for(let i=0;i<3;i++) await page.locator("#redo").click();
    await conflict.waitFor();
    assert.ok(await save.isDisabled());
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    assert.equal(await phone.inputValue(), "201"); // reused ID, no implicit replay
    await conflict.getByRole("button").click();
    await pick("Mellby", "5b");
    assert.ok(!await goal("Fy Syd").isChecked());
    await save.click();
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), {
      revision: 7, changes: [{ place: "Vby", phone: "207" }],
    });
    await page.evaluate(() => window.reply(200));
    await page.locator("#undo:disabled").waitFor();
    assert.equal(await page.locator("#detail h2").innerText(), "Mellby · spår 5b");
    await goal("Västby").check();
    await goal("Fy Syd").check();
    await save.click();
    await page.evaluate(() => window.reply(200));
    await page.locator("#undo:disabled").waitFor();
    assert.ok(await goal("Västby").isChecked() && await goal("Fy Syd").isChecked());
    await pick("Mellby","1");
    assert.ok(!await goal("Västby").isChecked());
    await pick("Mellby","5b");
    assert.ok(await goal("Fy Syd").isChecked());
    // Same place IDs and revision, different meet. No inherited edit or late answer.
    const visit = async (id) => {
      await page.evaluate((name) => window.openMeet(name), id);
      await page.getByText("Plan " + id, { exact: true }).waitFor();
      await save.waitFor();
    };
    await visit("A");
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    await phone.fill("204");
    await phone.press("Enter");
    assert.ok(await save.isEnabled());
    await visit("B");
    assert.ok(await save.isDisabled());
    assert.equal(await phone.count(), 0);
    await page.evaluate(() => window.openMeet("slow"));
    await page.waitForFunction(() => window.waiting);
    await visit("A");
    await page.evaluate(() => window.release());
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    await settle();
    assert.equal(await page.title(), "Plan A · Planering");
    assert.equal(await page.locator(".sidrubrik .overrubrik").textContent(), "Plan A");
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    await phone.fill("205");
    await phone.press("Enter");
    // At some heights Enter leaves Save inside the viewport but under the sticky header.
    // Also cover reaching it from below, as when tabbing back through the editor.
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const reachable = () => save.evaluate(button => {
      const box = button.getBoundingClientRect();
      const bottom = document.querySelector(".hubbhuvud").getBoundingClientRect().bottom;
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.top >= bottom && box.bottom <= innerHeight && button.contains(hit);
    });
    await save.focus();
    assert.ok(await reachable(), `Spara under sidhuvudet efter Enter vid ${width} px`);
    await save.evaluate(button => button.scrollIntoView({ block: "start" }));
    assert.ok(await reachable(), `Spara under sidhuvudet efter rullning vid ${width} px`);
    await save.click();
    await visit("B");
    await page.evaluate(() => window.reply(200));
    await settle();
    assert.equal(await page.locator(".sidrubrik .overrubrik").textContent(), "Plan B");
    assert.ok(await save.isDisabled());
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/rights.html");
    await save.waitFor();
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    await phone.fill("222");
    await phone.press("Enter");
    await save.click();
    await page.waitForFunction(() => window.denyList !== undefined);
    const readOnly = async () => {
      await settle();
      assert.equal(await save.count(), 0);
      assert.equal(await page.locator("#add-source").count(), 0);
      assert.equal(await phone.count(), 0);
      assert.ok(await page.locator("#tables").isVisible());
    };
    await readOnly();
    await page.evaluate(() => window.denyList());
    await readOnly();
    await page.evaluate(() => window.releaseOld());
    await readOnly();
    // Same ID session after a 403. Hide the old grant even while a new
    // list is unavailable. Retry only that read, never the rejected write.
    await page.addInitScript(() => { window.removeRole = true; });
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/rights.html");
    await save.waitFor();
    await page.locator("tr").filter({hasText:"Mly"}).first().click();
    await phone.fill("224");
    await phone.press("Enter");
    await save.click();
    await page.waitForFunction(() => typeof window.denyList === "function");
    await readOnly();
    await page.evaluate(() => window.denyList());
    const retryGrant = page.getByRole("button", {name:"Kontrollera behörigheten igen"});
    await retryGrant.waitFor();
    await page.evaluate(() => window.releaseOld());
    await readOnly();
    assert.equal(await page.evaluate(() => window.listReads), 1);
    await retryGrant.press("Enter");
    await page.waitForFunction(() => window.listReads === 2);
    await readOnly();
    assert.equal(await retryGrant.count(), 0);
    assert.equal(await page.evaluate(() => window.changes), 1);
    await page.close();
  }
  {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    const row = page.locator("tr").filter({hasText:"Mly"}).first();
    await row.click();
    const phone = page.getByLabel("Telefon Mellby");
    await phone.fill("208");
    await phone.press("Enter");
    await page.locator("#save:enabled").waitFor();
    await page.evaluate(() => { window.homeGeneration = 2; window.dispatchEvent(new Event("focus")); });
    await page.getByText(/Dina osparade ändringar/).waitFor();
    assert.equal(await page.locator("#save").count(), 0);
    assert.match(await row.innerText(), /208/);
    await page.close();
  }
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1417 : 844 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/versioner.html");
    await page.locator("#followers li").first().waitFor();
    await page.locator("#proposals button").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const fits = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      for (const list of ["#proposals", "#followers", "#findings", "#double-track", "#deviations", ".versionssida .lista-kort"]) {
        assert.ok(await page.locator(list).evaluate(el => el.scrollWidth <= el.clientWidth));
      }
    };
    await fits();
    const by = page.locator("#versions .utgivare");
    const latest = page.locator("#versions tr").first().locator("summary");
    await latest.filter({ hasText: "Vad har ändrats?" }).waitFor();
    assert.deepEqual(await by.allTextContents(), [
      "AvLinnea Berg", "VarMolnet", "AvAdministratör", "VarPi Grimslöv", "AvEva Lund", "VarMolnet", "Av—", "Var—",
    ]);
    await latest.press("Enter");
    assert.equal(await page.locator("#versions details[open] p").innerText(), "Nytt möte för 4103 i Grimslöv.");
    await fits();
    await latest.press("Enter");
    await page.evaluate(() => window.scrollTo(0, 0));
    const layout = await page.locator(".versionssida").evaluate(root => {
      const area = name => {
        const { x, y, width, bottom } = root.querySelector(name).getBoundingClientRect();
        return { x, y, width, bottom };
      };
      return [".versionshem", ".kontroll", ".nasta", "#forslag", ".lista-kort"].map(area);
    });
    const [home, check, next, proposals, history] = layout;
    assert.ok(home.bottom < check.y && history.y > Math.max(check.bottom, next.bottom, proposals.bottom));
    if (width === 1920) {
      // img/hub/versioner.jpg, with the extra double track question still available.
      assert.ok(Math.abs(home.x - 32) < 3 && Math.abs(home.width - 1856) < 4);
      assert.ok(Math.abs(check.y - 331) < 12 && check.y === next.y && check.y === proposals.y);
      assert.ok(Math.abs(check.width - 604) < 4 && Math.abs(next.x - 658) < 4 && Math.abs(proposals.x - 1284) < 4);
      assert.ok(history.bottom <= 1417);
    } else {
      assert.ok(check.bottom < next.y && next.bottom < proposals.y);
    }
    assert.deepEqual(await page.locator("#fyndantal b").allTextContents(), ["0", "2", "1"]);
    assert.equal(await page.locator(".versionsnummer b").innerText(), "v5");
    const active = page.locator("#versions tr").filter({ has: page.locator(".planlage.drift") });
    assert.equal(await active.locator("b").innerText(), "Version 4");
    assert.doesNotMatch(await page.locator(".nasta").innerText(), /9801/);
    const totals = page.locator(".jamforelse dd");
    await totals.first().waitFor();
    assert.deepEqual(await totals.allTextContents(), ["3","0","0","0","0","1"]);
    assert.equal(await page.locator("#change-note").inputValue(), "");
    const jump = async id => {
      const link = page.locator(`.versionssida a[href="#${id}"]`);
      await link.focus();
      await page.keyboard.press("Enter");
      await page.locator(`#${id}:focus`).waitFor();
      assert.ok(await page.locator("#" + id).evaluate(el => el.getBoundingClientRect().top >= document.querySelector("header").getBoundingClientRect().bottom - 1));
    };
    if (width < 400) {
      await jump("nasta-rubrik");
      await jump("forslag-rubrik");
      await jump("versioner-rubrik");
    }
    await jump("rimlighet-rubrik");
    await jump("pi-rubrik");
    await jump("export-from");
    assert.match(await page.locator(".lista-kort > p").innerText(), /fortsätter med en varning i Nu/);
    const exportFrom = page.locator("#export-from");
    const paper = page.getByRole("link", { name: "Körpapper som PDF" });
    const downloads = [];
    page.on("download", item => downloads.push(item.suggestedFilename()));
    let resume;
    const held = new Promise(resolve => { resume = resolve; });
    await page.route("**/export/koruppdrag-pdf*", async route => {
      const url = new URL(route.request().url());
      const v = url.searchParams.get("version");
      if (!v) return route.fulfill({ status:409, json:{ detail:"Det finns inga köruppdrag i den här planen." } });
      if (v === "1") await held;
      return route.fulfill({
        contentType:"application/zip", body:"PK",
        headers:{"content-disposition": 'attachment; filename="grimslov-v' + v + '-koruppdrag.zip"'},
      });
    });
    await paper.click();
    await page.locator("#exports [role=alert]").filter({hasText:"inga köruppdrag"}).waitFor();
    await fits();
    await exportFrom.selectOption("1");
    assert.equal(await page.locator("#exports [role=alert]").count(), 0);
    const waiting = page.waitForRequest(/koruppdrag-pdf\?version=1$/);
    await paper.click();
    await waiting;
    await page.getByRole("link", { name:/Skapar körpapper/, disabled:true }).waitFor();
    await exportFrom.selectOption("2");
    resume();
    const ready = page.waitForEvent("download");
    await paper.click();
    await ready;
    assert.deepEqual(downloads, ["grimslov-v2-koruppdrag.zip"]);
    assert.match(await page.locator('#exports a[href*="/koruppdrag?"]').getAttribute("href"), /version=2$/);
    await exportFrom.selectOption("");
    await page.evaluate(() => window.scrollTo(0,0));
    if (process.env.PROV_BILDER) {
      await page.screenshot({path:join(process.env.PROV_BILDER,"versioner-"+width+".png")});
      await page.locator("#proposals").evaluate(el => el.scrollIntoView({block:"center"}));
      await page.screenshot({path:join(process.env.PROV_BILDER,"forslag-"+width+".png")});
    }
    const withdraw = page.locator("#versions button").first();
    await withdraw.press("Enter");
    await page.locator("#withdraw-4 p:focus").waitFor();
    assert.ok(await page.locator("#withdraw-confirm").isVisible());
    await fits();
    await page.locator("#versions").getByRole("button", { name: "Avbryt" }).click();
    assert.equal(await page.locator("#withdraw-confirm").count(), 0);
    assert.ok(await withdraw.evaluate(el => el === document.activeElement));
    if (width === 320) {
      // The role ends between two requests. A late reply cannot bring back the name or message.
      const refresh = state => page.evaluate(value => {
        window.historyTest = value;
        window.dispatchEvent(new Event("focus"));
      }, state);
      await refresh({ slow: true });
      await page.waitForFunction(() => !!window.releaseHistory);
      await refresh({ hidden: true });
      await latest.filter({ hasText: "Kontroll" }).waitFor();
      await page.evaluate(() => window.releaseHistory());
      await fits();
      assert.doesNotMatch(await page.locator("#versions").textContent(), /Linnea|4103|Administratör|Pi Grimslöv/);
      await refresh({});
      await latest.filter({ hasText: "Vad har ändrats?" }).waitFor();
      // Same number in a different meet, missing contact and a withdrawn run.
      const drift = state => page.evaluate(next => { window.current = next; }, state);
      await drift({ meet_id: "annan" });
      await page.locator(".aktiv-version").waitFor({state:"detached"});
      assert.equal(await active.count(), 0);
      assert.equal(await totals.count(), 0, "No running version for this meet");
      // Pi reports for this meet only, while Drift here runs another one (H83).
      await refresh({ running: 3 });
      await active.filter({ hasText: "Pi vid spåren" }).waitFor();
      await totals.first().waitFor();
      await page.locator(".jamfor-traff span").filter({hasText: "Pi vid spåren"}).waitFor();
      await fits();
      assert.match(await page.locator(".versionsnummer").innerText(), /Jämfört med v3 som körs/);
      assert.match(await page.locator(".versionsnummer").innerText(), /Senast publicerad var version 4/);
      await refresh({ running: 3, silence: 52 });
      await page.locator(".jamfor-rubrik").filter({hasText: "Pi vid spåren"}).waitFor();
      assert.match(await page.locator(".versionsnummer").innerText(), /v3 · senast bekräftad/);
      await refresh({ running: 3, hidden: true });
      await page.locator(".aktiv-version").waitFor({ state: "detached" });
      assert.equal(await totals.count(), 0);
      assert.doesNotMatch(await page.locator(".versionssida").innerText(), /Pi vid spåren/);
      await refresh({ running: 3, wrong: true });
      const recheck = page.getByRole("button", { name: "Hämta versioner och utkast" });
      await recheck.waitFor();
      assert.ok(await page.locator("#publish").isDisabled());
      await refresh({});
      await recheck.press("Enter");
      await page.locator("#check-reviewed:focus").waitFor();
      await page.locator("#publish:enabled").waitFor();
      await latest.filter({ hasText: "Vad har ändrats?" }).waitFor();
      await page.evaluate(() => { window.comparison = { hold: true }; });
      await drift({ version: 2 });
      await page.waitForFunction(() => !!window.releaseComparison);
      await page.evaluate(() => { window.comparison = {}; });
      await drift({ version: 3, leader: { hub_name: "Pi Grimslöv", silent: 76, heard: "2027-03-12T14:32:00Z" } });
      await page.locator(".jamfor-rubrik.tyst").waitFor();
      await totals.first().waitFor();
      await page.evaluate(() => window.releaseComparison());
      await fits();
      assert.match(await page.locator(".versionsnummer").innerText(), /v3 · senast bekräftad/);
      assert.match(await page.locator(".versionsnummer").innerText(), /Senast publicerad var version 4/);
      assert.match(await page.locator(".jamfor-rubrik").innerText(), /Pi Grimslöv/);
      assert.match(await page.locator("#versions tr").nth(1).innerText(), /Senast bekräftad/);
      assert.equal(await active.count(), 0, "No live status when the leader is silent");
      assert.equal(await totals.first().innerText(), "5", "late v2 cannot overwrite v3");
      await page.evaluate(() => { window.comparison = { fail: true }; });
      await drift({ version: 4 });
      const retry = page.getByRole("button", { name: "Försök jämföra igen" });
      await retry.waitFor();
      assert.equal(await totals.count(), 0);
      await page.evaluate(() => { window.comparison = { revision: 5 }; });
      await retry.press("Enter");
      await page.locator(".nasta .att-kolla").filter({ hasText: "annat underlag" }).waitFor();
      assert.ok(await page.locator("#publish").isDisabled());
      await page.evaluate(() => { window.comparison = {}; });
      await page.getByRole("button", { name: "Hämta versioner och utkast" }).press("Enter");
      await totals.first().waitFor();
      assert.equal(await totals.first().innerText(), "3");
      await drift({ version: 1, withdrawn: true });
      await active.locator("b").filter({ hasText: "Version 1" }).waitFor();
      assert.equal(await active.locator("button, a").count(), 0);
      assert.match(await page.locator(".aktiv-version").innerText(), /Tillbakadragen/);
      await drift(null);
      await page.locator(".aktiv-version").waitFor({state:"detached"});
      assert.equal(await active.count(), 0);
      assert.match(await page.locator(".versionsnummer").innerText(), /v1 · senast bekräftad/);
      await drift({ version: 3 });
      await active.locator("b").filter({ hasText: "Version 3" }).waitFor();
      await drift({ version: 5 });
      const review = page.getByRole("button", { name: "Hämta versioner och utkast" });
      await review.waitFor();
      await fits();
      assert.equal(await active.count(), 0);
      assert.equal(await page.locator("#versions button, #versions a").count(), 0);
      assert.ok(await page.locator("#publish").isDisabled());
      await drift(null);
      await page.locator(".aktiv-version").waitFor({state:"detached"});
      assert.ok(await review.isVisible());
      assert.ok(await page.locator("#publish").isDisabled());
      await drift({ version: 3 });
      await active.locator("b").filter({ hasText: "Version 3" }).waitFor();
      assert.ok(await page.locator("#publish").isDisabled());
      await review.press("Enter");
      await page.locator("#check-reviewed:focus").waitFor();
      await page.locator("#publish:enabled").waitFor();
      await fits();
    }
    await withdraw.click();
    await page.evaluate(() => window.moveHome({ here: true, generation: 0, slow: true }));
    await page.evaluate(() => window.moveHome({ here: false, generation: 1, hub_name: "Pi B" }));
    await page.locator("#reclaim").waitFor();
    await page.evaluate(() => window.releaseHome());
    const readOnly = async () => {
      await page.locator("#versions tr").first().waitFor();
      assert.equal(await page.locator("#publish, #versions button, #proposals button, #double-track button, #deviations button, #link-code").count(), 0);
      assert.ok(await page.locator("#exports").isVisible());
    };
    await readOnly();
    await page.locator("#reclaim").click();
    await page.locator("#reclaim-confirm").waitFor();
    await page.evaluate(() => window.moveHome(null));
    await page.locator("#reclaim-confirm").waitFor({state:"detached"});
    await readOnly();
    await page.evaluate(() => window.moveHome({ here: true, generation: 2, hub_name: "Molnet" }));
    await page.locator("#publish:enabled").waitFor();
    assert.equal(await page.locator("#withdraw-confirm").count(), 0);
    // Simulated home change between reading and publishing, then loss of PIN rights.
    await page.locator("#publish").click();
    await page.locator("#reclaim").waitFor({ timeout: 3500 });
    await readOnly();
    await page.locator("#reclaim").click();
    await page.locator("#reclaim-confirm").click();
    await page.locator("#reclaim").waitFor({state:"detached"});
    await readOnly();
    await page.evaluate(() => window.moveHome({ here: true, generation: 4, hub_name: "Molnet" }));
    await page.locator("#publish:enabled").waitFor();
    assert.equal(await page.locator("#versions button").count(), 0);
    await page.close();
  }
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1245 : 844 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(same => { window.same = same; window.failFirst = same; }, width === 320);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/forarna.html");
    if (width === 320) await page.getByRole("button", {name:"Försök igen"}).click();
    const field = page.locator("#instruktioner-text");
    const language = page.locator("#forarna-instruktioner select");
    const submit = page.locator("#forarna-instruktioner button[type=submit]");
    const driver = page.locator("#forarna-papper input[value=driver]");
    await submit.waitFor();
    await driver.waitFor();
    const duties = page.locator("#forarna-nivaer");
    const originals = page.locator("#forarna-original");
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const pdf = page.locator("#instruktioner-pdf");
    const payment = page.locator("#forarna-papper");
    const editor = page.locator("#forarna-instruktioner");
    const [left, right, links, paper, dutiesList] = await Promise.all(
      [editor, payment, pdf, originals, duties].map(card => card.boundingBox()),
    );
    if (width === 1920) {
      assert.ok(Math.abs(left.x - 32) <= 1 && Math.abs(left.width - 1224) <= 1);
      assert.ok(Math.abs(right.x - 1288) <= 1 && Math.abs(right.y - left.y) <= 1);
      assert.ok(dutiesList.y >= right.y + right.height && dutiesList.x === right.x);
      assert.ok(links.y + links.height < 1245 && left.y + left.height < 1245);
      assert.ok(await field.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    } else {
      assert.ok(links.y + links.height < 844);
      assert.ok(right.y > left.y && dutiesList.y > right.y);
    }
    assert.ok(paper.y > dutiesList.y);
    assert.equal(await duties.locator(".antal-tjanster").innerText(), "48 köruppdrag");
    assert.equal(await duties.locator(".lista li").count(), 48);
    assert.equal(await payment.locator("input[value=meet]").isChecked(), true);
    const unsaved = page.locator("#osparat-sprak");
    assert.equal(await unsaved.count(), 0);
    const preview = page.locator("#forhandsvisa-text");
    const sample = page.locator("#forartext");
    await preview.press("Enter");
    assert.deepEqual(await sample.locator("h3").allTextContents(), ["Före start", "På linjen", "Om något händer"]);
    assert.equal(await sample.getAttribute("lang"), "sv");
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    await preview.press("Space");
    assert.ok(await sample.isHidden());
    await duties.locator("details:not([open]) summary").click();
    await originals.locator("select").selectOption("d0");
    await originals.locator('input[type="file"]').setInputFiles({
      name:"fel.pdf",mimeType:"application/pdf",buffer:Buffer.from("not a pdf")
    });
    await originals.getByRole("alert").waitFor();
    await originals.locator("select").selectOption("");
    assert.equal(await originals.getByRole("alert").count(),0);
    for (const card of [duties, originals]) {
      assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await duties.locator("details[open] summary").nth(1).click();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok(await field.evaluate(el => el.clientWidth >= el.parentElement.parentElement.clientWidth - 4));
    assert.ok(await driver.evaluate(el => el.getBoundingClientRect().right <= el.nextElementSibling.getBoundingClientRect().left));
    if (process.env.PROV_BILDER) {
      await page.screenshot({path:join(process.env.PROV_BILDER,"forarna-"+width+".png")});
      await field.evaluate(el => el.scrollIntoView({block:"center"}));
      await page.screenshot({path:join(process.env.PROV_BILDER,"instruktioner-"+width+".png")});
    }
    const original = await field.inputValue();
    // The general instructions in both Värnamo fixtures use explicit
    // headings, emphasis and list items without intervening blank lines.
    const imported = "## Allmänt\nStart 05:00.\n## Tjänster\n- **Fråga** om något är oklart.\n## Tågklarering\n- Läs numret.";
    await field.fill(imported);
    await preview.press("Enter");
    assert.deepEqual(await sample.locator("h3").allTextContents(), ["Allmänt", "Tjänster", "Tågklarering"]);
    assert.deepEqual(await sample.locator("li").allTextContents(), ["Fråga om något är oklart.", "Läs numret."]);
    assert.equal(await sample.locator("strong").innerText(), "Fråga");
    assert.equal(await field.inputValue(), imported);
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    await preview.press("Space");
    await field.fill(original);
    const saved = page.locator("#sparade-sprak");
    const fallback = page.locator("#annat-sprak");
    assert.equal(await saved.innerText(), "Sparad text · Svenska, Engelska");
    for (const [lang, name] of [["da", "Danska"], ["nb", "Norska"], ["de", "Tyska"]]) {
      await language.selectOption(lang);
      assert.equal(await field.getAttribute("lang"), lang);
      assert.equal(await field.inputValue(), "");
      assert.ok(await fallback.isVisible());
      await field.fill(name);
      assert.ok(await fallback.isHidden());
      assert.equal(await unsaved.innerText(), "Osparad text · " + name);
      await field.fill("");
    }
    assert.equal(await unsaved.count(), 0);
    await field.fill("Vor dem Start\nFahrplan lesen.");
    await submit.click();
    await page.waitForFunction(() => window.sent.length === 1);
    await language.selectOption("nb");
    await field.fill("Før avgang");
    await page.evaluate(() => window.finishText(true));
    await saved.filter({ hasText: "Tyska" }).waitFor();
    assert.equal(await saved.innerText(), "Sparad text · Svenska, Engelska, Tyska");
    assert.equal(await unsaved.innerText(), "Osparad text · Norska");
    assert.equal(await field.inputValue(), "Før avgang");
    await field.fill("");
    await language.selectOption("de");
    assert.equal(await field.inputValue(), "Vor dem Start\nFahrplan lesen.");
    await field.fill("");
    assert.ok(await fallback.isVisible());
    await submit.click();
    await page.waitForFunction(() => window.sent.length === 2);
    assert.deepEqual(await page.evaluate(() => window.sent.map(item => [item.language,item.text])),
      [["de","Vor dem Start\nFahrplan lesen."],["de",null]]);
    await page.evaluate(() => { window.sent = []; window.finishText(true); });
    await page.getByText("Sparad text · Svenska, Engelska", { exact: true }).waitFor();
    await language.selectOption("sv");
    assert.equal(await field.inputValue(), original);
    await field.fill("Svensk text");
    await language.selectOption("en");
    assert.equal(await unsaved.innerText(), "Osparad text · Svenska");
    assert.equal(await field.inputValue(), width === 320 ? original : "Read first.");
    await field.fill("English notes");
    assert.equal(await unsaved.innerText(), "Osparad text · Svenska, Engelska");
    await preview.click();
    assert.equal(await sample.locator("p").innerText(), "English notes");
    assert.equal(await sample.getAttribute("lang"), "en");
    assert.equal(await sample.locator("h3").count(), 0);
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    await language.selectOption("sv");
    assert.equal(await sample.locator("p").innerText(), "Svensk text");
    await preview.click();
    assert.equal(await field.inputValue(), "Svensk text");
    await submit.click();
    await page.waitForFunction(() => window.sent.length === 1);
    assert.equal(await page.evaluate(() => window.sent[0].language), "sv");
    await field.fill("Nyare svensk text");
    await page.evaluate(() => window.finishText(true));
    await page.locator("#forarna-instruktioner button[type=submit]:enabled").waitFor();
    assert.equal(await field.inputValue(), "Nyare svensk text");
    await language.selectOption("en");
    assert.equal(await field.inputValue(), "English notes");
    await submit.click();
    await page.waitForFunction(() => window.sent.length === 2);
    await page.evaluate(() => window.finishText(false));
    await page.locator("#forarna-instruktioner button[type=submit]:enabled").waitFor();
    assert.equal(await field.inputValue(), "English notes");
    await driver.click();
    await page.waitForFunction(() => !!window.finishChoice);
    await page.evaluate(() => { window.homeGeneration = 2; window.dispatchEvent(new Event("focus")); });
    await page.getByText(/Dina osparade ändringar/).waitFor();
    await page.evaluate(() => window.finishChoice());
    await page.locator("#forarna-papper input[value=driver]:disabled").waitFor();
    assert.ok(await page.locator("#forarna-papper input[value=meet]").isChecked());
    assert.equal(await field.inputValue(), "English notes");
    await page.close();
  }
  // S6. No plan is not the same as a filter with no matches.
  {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 320, height: 844 } });
    page.setDefaultTimeout(7500);
    const external = [];
    page.on("request", r => { if (r.url().startsWith("https://")) external.push(r.url()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html?list&empty");
    const examples = page.getByRole("navigation", { name: "Provbilder i specifikationen" });
    await examples.waitFor();
    assert.equal(await examples.locator("a").count(), 5);
    assert.equal(await page.getByRole("searchbox").count(), 0);
    assert.equal(await page.locator("#ny").count(), 0);
    assert.deepEqual(await page.locator("#meets a").allTextContents(), ["Provbanan"]);
    await examples.getByRole("link", { name: "Klockorna och tågdiagrammet" }).focus();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(external, []);
    await page.close();
  }
  // ID10. Two clubs use the same name. The confirmed ID, not the name,
  // determines which row has a plan after another planner got there first.
  for (const width of [320, 1366]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: 844 } });
    page.setDefaultTimeout(7500);
    const posted = [];
    await page.route("**/api/planering/1/meets", async route => {
      assert.equal(route.request().method(), "POST");
      posted.push(route.request().postDataJSON());
      await page.evaluate(() => { window.saved = true; });
      await route.fulfill({ status: 409, json: { detail: "Den träffen i TrainMeet ID finns redan i hubben." } });
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html?list&compete");
    const choice = club => page.locator("#id-meets li").filter({ hasText: club });
    await choice("Exempelklubben").getByRole("button").press("Enter");
    const notice = page.locator("#create-review:focus");
    await notice.filter({ hasText: "Granska träffarna" }).waitFor();
    assert.match(await notice.innerText(), /Höstträff Mellby/);
    assert.equal(await choice("Exempelklubben").getByRole("link").getAttribute("href"), "/planering/mellby");
    assert.ok(await choice("Grannklubben").getByRole("button").isEnabled());
    assert.equal(await page.locator("#meets a").filter({ hasText: "Höstträff Mellby" }).count(), 1);
    assert.deepEqual(posted.map(row => row.id_meet), ["00000000-0000-4000-b000-000000000001"]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.close();
  }
  // S2, H40. A restart is a confirmation of the displayed meet, version and day.
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 779 : 844 } });
    page.setDefaultTimeout(7500);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html?list");
    await page.locator("#id-meets .vem").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.match(await page.locator("#id-meets .vem").first().innerText(), /Värnamo 2026\nExempelklubben/);
    const shot = async name => {
      if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,name+"-"+width+".png")});
    };
    const rows = page.locator("#meets tr");
    const plan = rows.first().getByRole("navigation", { name: "Planering för Grimslöv 2027" });
    const search = page.getByRole("searchbox", { name: "Sök träff" });
    await plan.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await shot("traffar");
    assert.equal(await rows.count(), 5);
    assert.equal(await rows.nth(1).locator("a").count(), 0, "Ingen egen plan för kopian");
    assert.deepEqual(await rows.last().locator("a").allTextContents(), ["Provbanan"]);
    assert.ok(await page.locator(".traffkort").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    for (const tab of ["data", "bana", "graf", "versioner", "forarna", "klockan"]) {
      const link = plan.locator(`[href="/planering/grimslov/${tab}"]`);
      await link.focus();
      assert.ok(await link.evaluate(a => {
        const r = a.getBoundingClientRect();
        const header = document.querySelector(".hubbhuvud").getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= header.bottom && r.bottom <= innerHeight;
      }), tab + " går inte att nå på " + width);
    }
    await search.fill("  HÖSTtrÄFF ");
    assert.equal(await rows.count(), 1);
    assert.match(await rows.innerText(), /Höstträff Mellby/);
    const filters = page.getByRole("group", { name: "Visa träffar" });
    await filters.getByRole("button", { name: "Med version 0" }).press("Enter");
    await rows.getByText(/Ingen träff passar/).waitFor();
    assert.equal(await page.locator(".traffexempel").count(), 0);
    await page.getByRole("button", { name: "Visa alla", exact: true }).press("Enter");
    assert.ok(await search.evaluate(el => el === document.activeElement));
    assert.equal(await rows.count(), 5);
    await filters.getByRole("button", { name: "Prov 1" }).click();
    assert.equal(await rows.count(), 1);
    assert.deepEqual(await rows.locator("a").allTextContents(), ["Provbanan"]);
    await filters.getByRole("button", { name: "Alla 5" }).click();
    await page.getByRole("button", { name: "Träffar i ID" }).click();
    assert.ok(await page.locator("#ny-rubrik").evaluate(el => el === document.activeElement));
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await page.evaluate(() => window.scrollTo(0, 0));
    const toggle = page.locator("#change-meet");
    await toggle.click();
    const menu = page.locator("#byt-traff");
    const restart = page.locator("#restart-meet");
    await restart.waitFor();
    await shot("byt");
    assert.ok(await menu.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await restart.click();
    await page.locator("#new-day").selectOption("mon");
    assert.match(await restart.innerText(), /^Börja om/);
    await restart.click();
    await page.evaluate(() => { window.other = true; });
    await toggle.filter({hasText:"Värnamo"}).waitFor();
    assert.match(await restart.innerText(), /^Börja om/);
    assert.equal(await page.locator("#new-day").inputValue(), "sat");
    await restart.click();
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await toggle.click();
    await toggle.click();
    assert.match(await restart.innerText(), /^Börja om/);
    await menu.getByText("Grimslöv 2027").click();
    assert.deepEqual(await page.evaluate(() => window.sent), [{
      meet:"grimslov", version:4, traffic_day:"sat", game_day:1, expected_run:"b".repeat(64),
    }]);
    await page.close();
  }
  for (const width of [320, 390, 760, 768, 820, 1024, 1920]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1244 : 844 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    await page.locator("tr").first().waitFor();
    const tabs = page.locator(".tm-flikar");
    assert.ok(await tabs.evaluate(el => el.clientWidth > 0 && document.documentElement.scrollWidth <= innerWidth));
    for (const label of ["Bana", "Graf", "Versioner", "Förarna", "Klockan"]) {
      const link = tabs.getByText(label, {exact:true});
      await link.focus();
      assert.ok(await link.evaluate(a => a.getBoundingClientRect().right <= innerWidth && a.getBoundingClientRect().left >= 0));
      assert.ok((await link.getAttribute("href")).startsWith("/planering/grimslov/"));
    }
    if (width === 390) {
      await tabs.getByText("Versioner", {exact:true}).press("Enter");
      await page.waitForURL("**/planering/grimslov/versioner");
      await page.locator("#versions").getByText("Version 4", {exact:true}).waitFor();
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
