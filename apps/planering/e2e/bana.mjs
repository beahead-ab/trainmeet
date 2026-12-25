import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { routes } from "./strackor.mjs";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  await routes(browser, server.resolvedUrls.local[0]);
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width <= 390 ? 844 : 1281 } });
    page.setDefaultTimeout(4500);
    page.setDefaultNavigationTimeout(30000);
    page.on("pageerror", console.error);
    const open = async (mode = "") => {
      await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/bana.html?mode=" + mode);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const path = page.locator("g.lank.double path.traff").first();
      await path.evaluate(el => el.scrollIntoView({block:"center",inline:"center"}));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
      const pos = await path.boundingBox();
      await page.mouse.click(pos.x+pos.width/2,pos.y+pos.height/2);
      await page.locator("#choice h2").waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
    };
    await open();
    const shot = async label => {
      if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,label+"-"+width+".png")});
    };
    await page.evaluate(()=>window.scrollTo(0,0));
    await shot("bana");
    const modeBar = page.getByRole("group", { name:"Kartläge" });
    const sections = modeBar.getByRole("button", { name:"Sträckor", exact:true });
    const behind = modeBar.getByRole("button", { name:"Banbild bakom" });
    const only = modeBar.getByRole("button", { name:"Bara banbilden" });
    assert.equal(await sections.getAttribute("aria-pressed"), "true");
    assert.ok(await behind.isDisabled() && await only.isDisabled());
    if (width === 1920) {
      const map = await page.locator("svg.karta").boundingBox();
      const choice = await page.locator("#choice").boundingBox();
      assert.ok(map.width > 1200 && map.x + map.width < choice.x);
    }
    const c = page.getByRole("button", { name: /^Sträcka C Mellby – Östby/ });
    assert.equal(await c.count(), 1);
    const whole = page.getByRole("button", { name: "Hela banan" });
    const dialog = page.getByRole("dialog", { name: "Hela banan" });
    await whole.press("Enter");
    await dialog.waitFor({ timeout: 4000 });
    assert.equal(await dialog.locator(".platser .plats").count(), 8);
    assert.equal(await dialog.locator(".lank.double.vald").count(), 2);
    const area = dialog.getByRole("region", { name: "Banan" });
    assert.ok(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
    await shot("hel");
    await dialog.getByRole("button", { name: "Förstora" }).press("Enter");
    await dialog.getByRole("button", { name: /^Sjö Sjöhagen/ }).press("Space");
    assert.equal(await dialog.locator(".plats.vald .kod").textContent(), "Sjö");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await whole.evaluate(el => el === document.activeElement));
    assert.equal(await c.getAttribute("aria-pressed"), "true");
    await whole.click();
    if (width <= 390) {
      await dialog.getByRole("button", { name: "Driftplatser" }).click();
      await dialog.getByRole("list").getByRole("button", { name: /Sjöhagen/ }).click();
    } else {
      await dialog.getByRole("combobox").selectOption({ label: "Sjöhagen" });
    }
    await dialog.getByRole("button", { name: "Visa uppgifter" }).click();
    assert.ok(await page.locator("#choice").evaluate(el => el === document.activeElement));
    assert.match(await page.locator("#choice h2").innerText(), /Sjöhagen/);
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    const inMap = () => page.locator("#map").evaluate(el => {
      const frame = el.getBoundingClientRect();
      const items = [...el.querySelectorAll(".plats.vald, .lank.vald .traff")];
      return items.length > 0 && items.every(item => {
        const b = item.getBoundingClientRect();
        return b.left >= frame.left - 1 && b.right <= frame.right + 1;
      });
    });
    // From the far left of the ordinary map, select the opposite end
    // in Hela banan. The map and the details must agree on return.
    await page.locator("#map").evaluate(el => { el.scrollLeft = 0; });
    await whole.click();
    await dialog.getByRole("button", { name: "Förstora" }).click();
    await dialog.getByRole("combobox").selectOption({ label: "Fy Syd" });
    await dialog.getByRole("button", { name: "Visa uppgifter" }).click();
    await page.locator("#map .plats.vald").getByText("Fy Syd", { exact: true }).waitFor();
    assert.match(await page.locator("#choice h2").innerText(), /Fy Syd/);
    assert.ok(await inMap(), "Fy Syd måste synas i kartan när vi läser uppgifterna");
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    const other = page.getByRole("button", { name: /^Sträcka A / });
    await other.press("Enter");
    assert.equal(await other.getAttribute("aria-pressed"), "true");
    await c.press("Space");
    assert.ok(await inMap(), "Båda delarna av C ska synas");
    assert.equal(await c.getAttribute("aria-pressed"), "true");
    assert.equal(await other.getAttribute("aria-pressed"), "false");
    const exits = page.locator("#section-exits");
    assert.match(await exits.innerText(), /Mellby · höger · mot Östby/);
    assert.match(await exits.innerText(), /Östby · vänster · mot Mellby/);
    const panel = await page.locator("#choice").boundingBox();
    const select = await page.getByLabel("Klarering").boundingBox();
    assert.ok(select.x + select.width <= panel.x + panel.width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if(width===390) {
      await page.locator("#choice dl").evaluate(el=>el.scrollIntoView({block:"center"}));
      await shot("bana-val");
    }
    await open("mixed");
    assert.equal(await page.locator(".plats.osaker", { hasText: "Ekudden ?" }).count(), 1);
    assert.equal(await page.locator(".lank.double.osaker").count(), 1);
    assert.match(await page.locator("#unsure b").innerText(), /3 uppgifter/);
    const uncertain = page.locator("#unsure summary");
    const confirmAll = page.locator("#confirm-all");
    const size = await uncertain.boundingBox();
    assert.ok(size && size.width >= 44 && size.height >= 44, "The review needs a full touch target");
    const button = await confirmAll.boundingBox();
    assert.ok(button && button.height >= 44 && (
      size.x + size.width + 8 <= button.x || size.y + size.height + 8 <= button.y
    ), "Leave space between reviewing a list and confirming it");
    await uncertain.press("Enter");
    const list = await page.locator("#unsure ul").boundingBox();
    const focused = await uncertain.boundingBox();
    assert.ok(focused && list && focused.y + focused.height + 8 <= list.y, "Keep the focus ring clear of the list");
    await page.keyboard.press("Tab");
    assert.ok(await confirmAll.evaluate(el => document.activeElement === el));
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    assert.equal(await page.locator("#unsure li").count(), 3);
    await page.locator("#confirm-all").click();
    assert.deepEqual(await page.evaluate(() => window.sent[0]), {
      revision: 4, changes: [{confirm:"place:Eku"},{confirm:"section:D"},{confirm:"part:C.1"}],
    });
    await page.evaluate(() => window.reply(412));
    await page.waitForFunction(() => window.refreshed);
    assert.match(await page.locator("#unsure b").innerText(), /3 uppgifter/);
    assert.equal(await page.evaluate(() => window.sent.length), 1);
    const checkReview = async (at, failed = false, uncertain = false) => {
      const message = page.locator(at + " #bana-review:focus");
      await message.waitFor();
      const text = await message.innerText();
      assert.match(text, failed ? /Ladda om sidan/ : uncertain ? /Kontrollera uppgifterna/ : /Granska/);
      if (uncertain) {
        assert.match(text, /Sparningen kunde inte bekräftas/);
        assert.doesNotMatch(text, /sparades inte/);
      }
      assert.ok(await message.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom - 1
          && box.bottom <= innerHeight + 1 && box.width <= innerWidth;
      }), "Review the changed plan below the sticky header");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => window.sent.length), 1, "No second decision by holding Enter");
    };
    await checkReview("main");
    assert.equal(await page.locator("#choice #bana-review").count(), 0);
    await page.locator("#confirm-all").press("Enter");
    assert.equal(await page.evaluate(() => window.sent[1].revision), 6);
    await page.evaluate(() => window.reply(200));
    await page.locator("#bana-review").waitFor({state:"hidden"});
    await open("part");
    assert.match(await exits.innerText(), /Östby · vänster · utfart saknas/);
    assert.match(await page.locator("#unsure b").innerText(), /1 uppgift är osäker/);
    await page.locator("#confirm-choice").click();
    assert.deepEqual(await page.evaluate(() => window.sent[0].changes), [{confirm:"part:C.1"}]);
    await page.evaluate(() => window.reply(412));
    await checkReview("#choice");
    await open("lostChoice");
    const trackChoice = name => page.locator("#choice").getByRole("button", { name, exact: true });
    await trackChoice("Enkel").press("Enter");
    await page.evaluate(() => window.reply(502));
    await checkReview("#choice", false, true);
    assert.equal(await trackChoice("Enkel").getAttribute("aria-pressed"), "true");
    await shot("bana-enkel");
    await trackChoice("Dubbel").press("Enter");
    assert.equal(await page.evaluate(() => window.sent[1].revision), 5);
    await page.evaluate(() => window.reply(200));
    await page.locator("#bana-review").waitFor({ state: "hidden" });
    await open("lostChoiceOffline");
    await page.locator("#confirm-all").press("Enter");
    await page.evaluate(() => window.reply(0));
    await checkReview("main", true, true);
    assert.equal(await page.locator("#choice button, #choice select, #confirm-all, .ny-stracka").count(), 0);
    await open("offlineReview");
    await page.locator("#choice").getByRole("button", {name:"Enkel",exact:true}).press("Enter");
    await page.evaluate(() => window.reply(412));
    await checkReview("#choice", true);
    assert.equal(await page.locator("#choice button, #choice select, #confirm-all, .ny-stracka").count(), 0);
    await page.getByRole("button", {name:/^Sträcka C Mellby – Östby/}).press("Enter");
    assert.equal(await page.locator("#choice select, #choice button").count(), 0);
    await open("reader");
    assert.equal(await page.locator("#unsure, #confirm-all, #confirm-choice").count(), 0);
    assert.equal((await exits.innerText()).match(/utfart saknas/g)?.length, 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await whole.click();
    await dialog.getByRole("button", { name: "Visa uppgifter" }).click();
    assert.equal(await page.locator("#choice button, #choice select").count(), 0);
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    for (const mode of ["picture", "incomplete", "cad", "other"]) {
      await open(mode);
      if (mode === "incomplete") assert.match(await page.locator("#map-fallback").innerText(), /Sjöhagen/);
      if (mode === "cad") assert.match(await page.locator("#cad-legend").innerText(), /Provhallen/);
      if (mode === "other") {
        assert.ok(await only.isDisabled());
        assert.match(await page.locator(".kartfel").innerText(), /bytts ut/);
      }
      const shown = mode === "picture";
      assert.equal(await page.locator("#picture-legend").count(), shown ? 1 : 0);
      await whole.click();
      assert.equal(await page.locator("#picture").count(), shown ? 1 : 0);
      assert.equal(await dialog.locator(".banbild line.dubbel").count(), shown ? 1 : 0);
      assert.equal(await dialog.locator(".plats").count(), 8);
      if (mode === "incomplete") assert.match(await dialog.innerText(), /Placeringen av Sjöhagen/);
      await page.keyboard.press("Escape");
      if (mode === "incomplete") {
        assert.ok(await behind.isDisabled());
        await only.press("Enter");
        assert.equal(await page.locator("#map .ren-banbild text").count(), 7);
      }
      assert.equal(await page.evaluate(() => window.sent.length), 0);
    }
    for (const mode of ["two", "readerTwo"]) {
      await open(mode);
      const source = page.getByRole("combobox", {name:"Underlag"});
      const show = async name => {
        await modeBar.evaluate(el => el.scrollIntoView({block:"center"}));
        if (width === 1920) await page.evaluate(() => window.scrollTo(0,0));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        assert.ok(await modeBar.evaluate(el => el.scrollWidth <= el.clientWidth));
        if (mode === "two") await shot("lage-" + name);
      };
      const position = () => page.locator("#map .plats").filter({hasText:"Sjöhagen"}).locator("rect").getAttribute("y");
      assert.equal(await source.inputValue(), "cad");
      const cadY = Number(await position());
      assert.ok(Number.isFinite(cadY));
      assert.equal(await behind.getAttribute("aria-pressed"), "true");
      await show("cad");
      await only.press("Enter");
      assert.equal(await page.locator("#map .ren-banbild circle").count(), 8);
      assert.equal(await page.locator("#map .lank, #map .plats, #choice select").count(), 0);
      await show("bara-cad");
      await source.selectOption("picture");
      assert.equal(await only.getAttribute("aria-pressed"), "true");
      assert.match(await page.locator("#choice h2").innerText(), /Banan.pdf/);
      await show("bara-bild");
      await whole.press("Enter");
      await dialog.locator(".ren-banbild").waitFor();
      assert.equal(await dialog.locator('select[aria-label="Välj en sträcka eller driftplats"], .plats, .lank').count(), 0);
      if (width === 1920) {
        await dialog.getByRole("button", {name:"Förstora"}).press("Enter");
      } else {
        await dialog.getByRole("button", {name:/^FyS/}).press("Enter");
        await dialog.locator(".kartmal").waitFor();
        assert.match(await dialog.locator(".valt-mal").innerText(), /Fy Syd/);
        assert.ok(await dialog.locator(".kartmal").evaluate(el => {
          const box = el.getBoundingClientRect(), frame = el.closest(".karta-yta").getBoundingClientRect();
          return box.x >= frame.x && box.right <= frame.right && box.y >= frame.y && box.bottom <= frame.bottom;
        }));
      }
      assert.equal(await dialog.getAttribute("data-zoom"), "true");
      await page.keyboard.press("Escape");
      await behind.press("Enter");
      assert.ok(Number(await position()) > cadY + 100, "Do not use CAD positions for the imported picture");
      assert.equal(await page.locator("#map .lank.double.vald").count(), 2);
      await show("bakom");
      await sections.press("Enter");
      assert.equal(await page.locator("#picture, #map .banbild").count(), 0);
      await show("strackor");
      await source.selectOption("cad");
      assert.equal(Number(await position()), cadY);
      if (mode === "readerTwo") assert.equal(await page.locator("#choice button, #choice select").count(), 0);
      assert.equal(await page.evaluate(() => window.sent.length), 0, "No edits from map modes");
    }
    if (width < 500) {
      // ST13. At twice the text size labels may wrap between words. Keep
      // individual words intact, including the last letters of the place names.
      const style = await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      const broken = async locator => locator.evaluateAll(nodes => nodes.flatMap(el => {
        const words = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const match of node.textContent.matchAll(/\S+/gu)) {
            const range = new Range();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            if (range.getClientRects().length > 1) words.push(match[0]);
          }
        }
        return words;
      }));
      await page.evaluate(() => document.fonts.ready.then(() => true));
      assert.deepEqual(await broken(modeBar.locator("button")), []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await only.press("Enter");
      await whole.press("Enter");
      const places = dialog.locator(".bildlista li button");
      await places.first().waitFor();
      assert.equal(await places.count(), 8);
      assert.deepEqual(await broken(places), []);
      await places.last().press("Enter");
      await dialog.locator(".kartmal").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".hel-karta:focus").waitFor();
      assert.equal(await page.evaluate(() => window.sent.length), 0);
      await style.evaluate(el => el.remove());
    }
    // Keep the same places reachable when a phone rotates to landscape.
    // A place on the picture only moves the view, never the plan selection.
    if (width === 320 || width === 1920) {
      await open("readerTwo");
      await only.press("Enter");
      const source = page.getByRole("combobox", {name:"Underlag"});
      const jump = dialog.getByRole("combobox", {name:"Förstora vid en plats"});
      for (const layer of ["picture", "cad"]) {
        await source.selectOption(layer);
        await whole.press("Enter");
        if (width === 320) {
          assert.equal(await jump.count(), 0, "Use the visible list in portrait");
          await page.setViewportSize({ width: 568, height: 320 });
        }
        await jump.waitFor();
        assert.equal(await jump.locator("option").count(), 9);
        await dialog.getByRole("button", { name:"Förstora" }).press("Enter");
        assert.ok(await dialog.locator(".ren-banbild g circle").evaluateAll(points => {
          const frame = points[0].closest(".karta-yta").getBoundingClientRect();
          return points.some(point => {
            const box = point.getBoundingClientRect();
            return box.x >= frame.x && box.right <= frame.right && box.y >= frame.y && box.bottom <= frame.bottom;
          });
        }), "Zoom must show a place, even if the middle of the diagram is empty");
        assert.equal(await dialog.locator(".kartmal").count(), 0, "Zoom does not choose a place");
        await dialog.getByRole("button", { name:"Visa hela banan" }).press("Enter");
        await jump.focus();
        for (const name of ["Fy Syd", "Fy Norr"]) {
          await jump.selectOption({ label: await jump.locator("option").filter({ hasText: name }).innerText() });
          await dialog.locator(".kartmal").waitFor();
          assert.ok(await jump.evaluate(el => document.activeElement === el));
          assert.ok(await dialog.locator(".kartmal").evaluate(el => {
            const box = el.getBoundingClientRect(), frame = el.closest(".karta-yta").getBoundingClientRect();
            return box.x >= frame.x && box.right <= frame.right && box.y >= frame.y && box.bottom <= frame.bottom;
          }));
          assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
        }
        if (width === 320) {
          await page.setViewportSize({ width: 320, height: 844 });
          await dialog.locator(".valt-mal").waitFor();
          assert.match(await dialog.locator(".valt-mal").innerText(), /Fy Norr/);
        }
        await dialog.getByRole("button", {name:"Visa hela banan"}).press("Enter");
        assert.equal(await dialog.getAttribute("data-zoom"), "false");
        await page.keyboard.press("Escape");
        await page.locator(".hel-karta:focus").waitFor();
        assert.equal(await page.evaluate(() => window.sent.length), 0);
      }
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
