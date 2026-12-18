import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: width <= 390 ? 844 : 1281 } });
    page.setDefaultTimeout(4500);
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
    await dialog.getByRole("button", { name: "Sjöhagen", exact: true }).press("Space");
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
    await page.locator("#unsure summary").click();
    assert.equal(await page.locator("#unsure li").count(), 3);
    await page.locator("#confirm-all").click();
    assert.deepEqual(await page.evaluate(() => window.sent[0]), {
      revision: 4, changes: [{confirm:"place:Eku"},{confirm:"section:D"},{confirm:"part:C.1"}],
    });
    await page.evaluate(() => window.reply(412));
    await page.waitForFunction(() => window.refreshed);
    assert.match(await page.locator("#unsure b").innerText(), /3 uppgifter/);
    assert.equal(await page.evaluate(() => window.sent.length), 1);
    await open("part");
    assert.match(await exits.innerText(), /Östby · vänster · utfart saknas/);
    assert.match(await page.locator("#unsure b").innerText(), /1 uppgift är osäker/);
    await page.locator("#confirm-choice").click();
    assert.deepEqual(await page.evaluate(() => window.sent[0].changes), [{confirm:"part:C.1"}]);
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
      const shown = mode === "picture";
      assert.equal(await page.locator("#picture-legend").count(), shown ? 1 : 0);
      await whole.click();
      assert.equal(await page.locator("#picture").count(), shown ? 1 : 0);
      assert.equal(await dialog.locator(".banbild line.dubbel").count(), shown ? 1 : 0);
      assert.equal(await dialog.locator(".plats").count(), 8);
      if (mode === "incomplete") assert.match(await dialog.innerText(), /Placeringen av Sjöhagen/);
      await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(() => window.sent.length), 0);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
