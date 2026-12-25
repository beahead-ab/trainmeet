// Run from the repository root with CHROME_PATH set to Chrome.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 390 ? 844 : 2711 } });
    const writes = [];
    page.on("request", (req) => { if (req.method() !== "GET") writes.push(req.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/paminnelser.html");
    const button = (train) => page.getByRole("button", { name: new RegExp("för tåg " + train + "$") });
    await button(41).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const box = await page.locator(".paminnelse").boundingBox();
    console.log(width, box);
    assert.ok(box.x >= 0 && box.x + box.width <= width);
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "nu-" + width + ".png"), fullPage: true });
    await page.evaluate(() => window.showRequests(2));
    await button(42).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "nu-section-s-asn-mla");
    const key = page.locator(".nu-bana .bantecken");
    assert.deepEqual(await key.locator(".teckning").allTextContents(), ["klart", "belagt", "begärt", "på väg hit", "slutar här"]);
    assert.ok(await key.evaluate(el => el.scrollWidth <= el.clientWidth));
    const pan = page.locator(".nu-bana .bana-svep");
    if (width === 1920) {
      const open = page.getByRole("button", { name: "Öppna som skärm" });
      await open.press("Enter");
      const all = page.locator("dialog[open]");
      await all.locator(".pratbubbla").nth(1).waitFor();
      assert.equal(await page.locator("#nu-section-s-asn-mla").count(), 1);
      await all.getByRole("button", { name: "Stäng" }).press("Enter");
      assert.ok(await open.evaluate(el => el === document.activeElement));
      await open.press("Enter");
      await page.evaluate(() => window.showRequests(2, false));
      await all.waitFor({ state: "detached" });
      assert.equal(await open.count(), 0);
      await page.evaluate(() => window.showRequests(2));
      await pan.waitFor();
    }
    if (width === 390) {
      assert.ok(await pan.evaluate(el => el.scrollWidth > el.clientWidth && el.scrollLeft > 0),
        "Visa sträcka ska rulla fram den andra sträckan i det läsbara utsnittet");
      const field = page.locator("#nu-section-s-asn-mla .pratbubbla");
      assert.ok(await field.evaluate(node => {
        const area = node.closest(".bana-svep").getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return box.width >= 210 && box.left >= area.left && box.right <= area.right;
      }));
      const left = page.locator(".nu-bana .bana-vanster button").first();
      await left.press("Enter");
      assert.ok(await pan.evaluate(el => el === document.activeElement));
    }
    await button(41).press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.id), "nu-section-s-nby-asn");
    await page.evaluate(() => window.showRequests(1, false));
    await button(42).waitFor({ state: "detached" });
    await button(41).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "nu-case-case-0");
    await page.evaluate(() => window.showRequests(0));
    await button(41).waitFor({ state: "detached" });
    if (width === 1920) {
      // A traffic controller should see the ends, branches and traffic before zooming in.
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => window.showLongLine(true));
      await page.locator("#leader-title").waitFor();
      const whole = page.locator(".nu-bana");
      const enlarge = whole.getByRole("button", { name: "Förstora spåren" });
      await enlarge.waitFor();
      const stations = whole.locator(".driftplats");
      await stations.nth(15).waitFor();
      const allVisible = () => stations.evaluateAll(nodes => nodes.length === 16 && nodes.every(n => {
        const b = n.getBoundingClientRect();
        return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.top >= 0;
      }));
      await page.evaluate(() => window.scrollTo(0, 0));
      assert.ok(await allVisible(), "Both ends of the line fit on a laptop");
      assert.equal(await whole.locator(".strecka .tagnummer").count(), 8);
      assert.equal(await page.locator("#clock-toggle").count(), 0);
      await enlarge.press("Enter");
      assert.ok(await pan.evaluate(el => el.scrollWidth > el.clientWidth));
      await button(41).click();
      assert.equal(await page.evaluate(() => document.activeElement.id), "nu-section-s11");
      assert.ok(await pan.evaluate(el => el.scrollLeft > 0));
      await whole.getByRole("button", { name: "Visa hela banan" }).press("Enter");
      await page.evaluate(() => window.showLongLine());
      await page.locator("#leader-title").waitFor({ state: "detached" });
      await enlarge.waitFor();
      await button(41).click();
      assert.equal(await page.evaluate(() => document.activeElement.id), "nu-section-s11");
      await page.setViewportSize({ width: 390, height: 844 });
      await enlarge.waitFor({ state: "detached" });
      assert.ok(await pan.evaluate(el => el.scrollWidth > el.clientWidth));
    }
    assert.deepEqual(writes, []);
    await page.close();
  }
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1080 : 844 } });
    page.setDefaultTimeout(5000);
    for (const screen of [false, true]) {
      await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/paminnelser.html?lang" + (screen ? "&skarm" : ""));
      const bubbles = page.locator(".pratbubbla");
      await bubbles.first().waitFor();
      await page.evaluate(() => window.showRequests(2));
      await bubbles.nth(1).waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      if (width <= 390) {
        const strip = page.locator(".bana-svep");
        await strip.waitFor();
        const inspect = async () => strip.evaluate(async el => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const area = el.getBoundingClientRect();
          const notes = Array.from(el.querySelectorAll(".pratbubbla"), n => n.getBoundingClientRect())
            .filter(r => r.right > area.left && r.left < area.right);
          const overlap = (a, b) => a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
          const stations = Array.from(el.querySelectorAll(".driftplats .ruta"), n => n.getBoundingClientRect());
          for (const r of notes) {
            if (r.left < area.left || r.right > area.right || r.top < area.top || r.bottom > area.bottom) return "cut";
            if (notes.some(t => t !== r && overlap(r, t)) || stations.some(s => overlap(r, s))) return "overlap";
          }
          return notes.length;
        });
        assert.equal(await inspect(), 1, "The first request should be readable at the left end");
        await page.locator(".bana-hoger button").first().click();
        assert.equal(await inspect(), 2, "Read both requests at the middle station");
        await page.locator(".bana-hoger button").first().click();
        assert.equal(await inspect(), 1, "Only the request beside Östby stays in view");
        await strip.evaluate(el => { el.scrollLeft = 0; });
        assert.equal(await inspect(), 1);
      }
      const list = page.locator(screen ? '[aria-label="Väntar på svar"] li' : ".paminnelse");
      if (!screen) {
        assert.ok(await bubbles.first().evaluate(item => item.getBoundingClientRect().width >= 210));
        assert.ok(await page.locator(".nu-bana").evaluate(el => el.scrollWidth <= el.clientWidth));
      }
      assert.equal(await page.locator(".driftplats title").first().textContent(), "Mellbygodsbangårdens södra infart");
      assert.ok(await page.locator(".driftplats").evaluateAll(places => places.every(place => {
        const name = place.querySelector(".plats-namn").getBoundingClientRect();
        const phone = place.querySelector(".plats-tel");
        return name.right < (phone ? phone.getBoundingClientRect().left : place.querySelector(".ruta").getBoundingClientRect().right);
      })));
      for (const [i, minutes] of [3,6].entries()) {
        assert.ok((await bubbles.nth(i).locator("text").last().textContent()).includes("≥" + minutes + " min i verklig tid"));
        assert.ok((await list.nth(i).innerText()).includes("minst " + minutes + " min"));
        assert.ok((await list.nth(i).innerText()).includes("Mellbygodsbangårdens södra infart"));
      }
      if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,(screen ? "tv-" : "lang-")+width+".png")});
      assert.ok(await list.evaluateAll(items => items.every(item => {
        const box = item.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && item.scrollWidth <= item.clientWidth;
      })), "Rad utanför skärmen " + width + " " + screen);
      if (screen) {
        assert.ok(await list.evaluateAll(items => items.every(item => {
          const number = item.querySelector(".bricka");
          return number.scrollWidth <= number.clientWidth && number.getBoundingClientRect().right <= item.querySelector("b").getBoundingClientRect().left;
        })));
        assert.ok(await page.locator("#tracks-view").evaluate(el => el.scrollWidth <= innerWidth));
      }
      assert.ok(await bubbles.evaluateAll(items => items.every(item => {
        const box = item.querySelector("rect").getBoundingClientRect();
        return Array.from(item.querySelectorAll("text")).every(text => {
          const label = text.getBoundingClientRect();
          return label.left >= box.left && label.right <= box.right && label.top >= box.top && label.bottom <= box.bottom;
        });
      })));
      // Both directions on the same track pair, then only the westbound request.
      await page.evaluate(() => window.showMeeting(false));
      const pending = bubbles.filter({ hasText: "43 begärt mot" });
      await pending.waitFor();
      assert.equal(await bubbles.count(), 1);
      assert.equal(await list.count(), 2);
      assert.match(await pending.locator("title").textContent(), /42 begärt mot Östby · ≥6 min i verklig tid\n43 begärt mot Mellbygodsbangårdens södra infart · ≥3 min i verklig tid/);
      if (!screen) {
        await page.getByRole("button", { name: /för tåg 43$/ }).press("Enter");
        assert.equal(await page.evaluate(() => document.activeElement.id), "nu-section-s-asn-mla");
      } else {
        await pending.evaluate(node => node.scrollIntoView({ block: "nearest", inline: "center" }));
      }
      assert.ok(await pending.evaluate(item => {
        const box = item.querySelector("rect").getBoundingClientRect();
        const drawing = item.ownerSVGElement.getBoundingClientRect();
        const labels = Array.from(item.querySelectorAll("text"), label => label.getBoundingClientRect());
        return box.top >= drawing.top && box.left >= 0 && box.right <= innerWidth && labels.length === 5 &&
          labels.every(r => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom) &&
          labels[1].right < labels[2].left && labels[3].right < labels[4].left &&
          labels[0].bottom <= labels[1].top && labels[1].bottom <= labels[3].top;
      }), "Båda destinationerna och väntetiderna ska få plats " + width + " " + screen);
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, (screen ? "dubbel-tv-" : "dubbel-nu-") + width + ".png") });
      await page.evaluate(() => window.showMeeting(false, 1000));
      await pending.locator("text").filter({ hasText: "≥3000 min" }).waitFor();
      assert.ok(await pending.evaluate(item => {
        const labels = Array.from(item.querySelectorAll("text"), label => label.getBoundingClientRect());
        return labels[3].right + 1 < labels[4].left;
      }), "Even a four-digit wait must stay clear of the destination");
      await page.evaluate(() => window.showMeeting(true));
      await list.nth(1).waitFor({ state: "detached" });
      assert.equal(await pending.locator("text").last().textContent(), "≥3 min i verklig tid");
      assert.ok(!(await pending.textContent()).includes("42"));
      await page.evaluate(() => window.showRequests(0));
      await bubbles.first().waitFor({state:"detached"});
      assert.equal(await list.filter({hasText:"minst"}).count(), 0);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
