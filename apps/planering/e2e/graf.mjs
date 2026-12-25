// PLAN-35 A/C and PLAN-39. Real check from graf.py, isolated HTTP and print dialog.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { printedGraph } from "./utskrift.mjs";

const trial = JSON.parse(await readFile(process.argv[2], "utf8"));
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 1101, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1004 : 844 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript((data) => {
      window.graphTrial = data;
      window.print = () => { window.printed = document.querySelector("#print").innerHTML; };
    }, trial);
    // The first navigation includes Vite's dependency scan.
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html", { timeout: 30000 });
    const graph = page.locator("#graph");
    const finding = page.locator("#graph-findings li").first();
    const sheet = page.locator(".graf-rulla");
    const period = page.locator(".graf-tid");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const ready = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const numbers = () => graph.locator(".intervall .nummer").allTextContents();
    async function captions() {
      const cut = await sheet.evaluate(scroll => {
        const area = scroll.getBoundingClientRect();
        return Array.from(scroll.querySelectorAll(".rutnat text.tid, .tagg .nr")).filter(el => {
          const box = el.getBoundingClientRect();
          return getComputedStyle(el).visibility === "visible" && box.right > area.left && box.left < area.right &&
            (box.left < area.left - 0.5 || box.right > area.right + 0.5);
        }).map(el => el.textContent);
      });
      assert.deepEqual(cut, []);
    }
    async function stations(selector) {
      await ready();
      const labels = await page.locator(selector).evaluate(box => {
        const bounds = box.getBoundingClientRect();
        return Array.from(box.querySelectorAll("text.plats"), label => {
          const { left, top, bottom } = label.getBoundingClientRect();
          return { name: label.getAttribute("aria-label"), left: left - bounds.left, top, bottom };
        });
      });
      assert.deepEqual(labels.map(item => item.name), [
        "Fy Syd", "Östby", "Hammarbyterminalen", "Mellby", "Ekudden", "Västby industriområde", "Fy Norr",
      ]);
      for (const [i, label] of labels.entries()) {
        assert.ok(label.left >= 0, JSON.stringify(label));
        if (i) assert.ok(label.top >= labels[i - 1].bottom, JSON.stringify(labels.slice(i - 1, i + 1)));
      }
    }
    async function axis(parent, halves) {
      const rows = await parent.locator("svg.graf-blad").evaluate(svg => {
        const bounds = svg.getBoundingClientRect();
        const labels = Array.from(svg.querySelectorAll(".rutnat text.tid"));
        return [0, 1].map(row => labels.filter((_, i) => i % 2 === row).map(label => {
          const box = label.getBoundingClientRect();
          return { text: label.textContent, left: box.left - bounds.left, right: box.right - bounds.left, width: bounds.width };
        }));
      });
      for (const row of rows) {
        assert.equal(row[0].text, "00:00");
        assert.ok(row[0].left >= -0.5, JSON.stringify(row[0]));
        assert.equal(row.at(-1).text, "24:00");
        assert.ok(row.at(-1).right <= row.at(-1).width + 0.5, JSON.stringify(row.at(-1)));
        assert.equal(row.some(t => t.text === "14:30"), halves);
        for (let i = 1; i < row.length; i++) assert.ok(row[i - 1].right < row[i].left, JSON.stringify(row.slice(i - 1, i + 1)));
      }
    }
    async function labels() {
      const overlaps = await graph.locator(".tagg .nr").evaluateAll((els) => {
        const labels = els.map(el => ({ text: el.textContent, r: el.getBoundingClientRect() }));
        return labels.flatMap(({text, r}, i) => labels.slice(i+1)
          .filter(({r: b}) => b.left < r.right && r.left < b.right && b.top < r.bottom && r.top < b.bottom)
          .map(({text: other}) => [text, other]));
      });
      assert.deepEqual(overlaps, []);
    }
    await finding.waitFor();
    await period.filter({ hasText: /\d\d:\d\d/ }).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await ready();
    assert.match(await finding.innerText(), /Inte den här dagen/);
    assert.deepEqual(await numbers(), ["3"]);
    await button("Lördag").click();
    assert.match(await page.locator("#graph-count").innerText(), /64 tåg/);
    assert.equal(await graph.locator(".graf-dubbel title").textContent(), "Dubbelspår Mellby–Östby");
    assert.ok(await page.locator(".graf-fot .teckning.dubbel").isVisible());
    assert.deepEqual(await numbers(), ["1", "2"]);
    assert.doesNotMatch(await finding.innerText(), /Inte på den här linjen/);
    assert.match(await finding.innerText(), /6123.*8042.*14:52–15:00/s);
    assert.equal(await finding.locator(".fyndnummer").textContent(), "1");
    assert.equal(await finding.locator("strong").textContent(), "Möte på enkelspår");
    assert.equal(await finding.locator(".pill").textContent(), "Konflikt");
    assert.equal(await graph.locator(".tagg .nr").count(), 64);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const fixed = await page.locator(".graf-vanster").boundingBox();
    assert.match(await period.innerText(), /^13:30–/);
    await axis(graph, true);
    await captions();
    const shown = () => graph.locator(".tagg .nr").evaluateAll(labels =>
      labels.filter(label => getComputedStyle(label).visibility === "visible").map(label => label.textContent));
    if (width === 1920) {
      assert.ok((await shown()).includes("8042"));
      assert.ok((await shown()).includes("6123"));
      const train = graph.locator(".tagg").filter({ hasText: /8042/ });
      await train.locator(".nr").hover();
      assert.equal(await train.locator("use").evaluate(el => getComputedStyle(el).opacity), "1");
      await page.mouse.move(1, 1);
      assert.equal(await train.locator("use").evaluate(el => getComputedStyle(el).opacity), "0");
    }
    await sheet.evaluate(el => { el.scrollLeft += 15; });
    await ready();
    await captions();
    await sheet.evaluate(el => { el.scrollLeft -= 15; });
    await ready();
    const viewport = await sheet.boundingBox();
    if (width === 1920) assert.ok(viewport.width > 1100);
    if (width === 1920) {
      assert.match(await period.innerText(), /^13:30–16:[23]\d$/);
      assert.ok(await graph.locator(".tagg .nr").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 14));
    }
    if (process.env.PROV_BILDER) {
      await mkdir(process.env.PROV_BILDER, { recursive: true });
      await page.screenshot({path:join(process.env.PROV_BILDER, "graf-start-" + width + ".png"), fullPage:true});
    }
    await button("Visa 14:52–15:00").click();
    await ready();
    await captions();
    const visibleTrains = await shown();
    assert.ok(visibleTrains.includes("8042") && visibleTrains.includes("6123"), JSON.stringify(visibleTrains));
    const box = await graph.locator(".intervall .band.conflict").evaluate(el => el.getBoundingClientRect().toJSON());
    const badge = await graph.locator(".intervall .ring.conflict").boundingBox();
    const header = await page.locator(".tm-sidhuvud").boundingBox();
    assert.ok(badge.y >= header.height && badge.y + badge.height <= page.viewportSize().height);
    assert.ok((await period.boundingBox()).y >= header.height);
    const scale = await graph.locator("svg.graf-blad").evaluate(svg => (svg.width.baseVal.value - 16) / 1440);
    assert.ok(Math.abs(box.width - scale * 8) < 1, JSON.stringify({box, scale, viewport}));
    assert.ok(Math.abs(box.x + box.width / 2 - viewport.x - viewport.width / 2) <= 1);
    const rows = await graph.locator(".rutnat .rad").evaluateAll(lines => lines.map(line => line.getBoundingClientRect().top));
    assert.ok(Math.abs(box.y - rows[1]) < 1 && Math.abs(box.y + box.height - rows[3]) < 1);
    await labels();
    if (process.env.PROV_BILDER) {
      await mkdir(process.env.PROV_BILDER, { recursive: true });
      await page.screenshot({path:join(process.env.PROV_BILDER, "graf-" + width + ".png"), fullPage:true});
    }
    for (const name of ["Visa mindre av dygnet", "Visa mer av dygnet", "Visa mer av dygnet"]) {
      await button(name).click();
      await ready();
      await labels();
      await captions();
      const bounds = (await period.innerText()).split("–").map(text => text.split(":").reduce((n, d) => n * 60 + Number(d), 0));
      assert.ok(Math.abs((bounds[0] + bounds[1])/2 - 896) <= 1);
    }
    await sheet.press("Home");
    await ready();
    assert.match(await period.innerText(), /^00:00–/);
    await captions();
    await sheet.press("End");
    await ready();
    assert.match(await period.innerText(), /–24:00$/);
    await captions();
    assert.ok(await sheet.evaluate(el => document.activeElement === el));
    assert.equal((await page.locator(".graf-vanster").boundingBox()).x, fixed.x);
    // With a full hour in just 60 pixels, moving a caption by half its
    // width could make two adjacent hours read as a single string.
    const smaller = page.locator("#zoom-out");
    for (let i = 0; i < 7 && await smaller.isEnabled(); i++) await smaller.press("Enter");
    for (const left of [0, 277, 300, 301, 1440]) {
      await sheet.evaluate((el, x) => { el.scrollLeft = x; }, left);
      await ready();
      await captions();
      const rows = await sheet.evaluate(el => {
        const hours = Array.from(el.querySelectorAll(".rutnat text.tid"));
        return [0, 1].map(row => hours.filter((label, i) =>
          i % 2 === row && getComputedStyle(label).visibility === "visible",
        ).map(label => {
          const { left, right } = label.getBoundingClientRect();
          return { text: label.textContent, left, right };
        }));
      });
      for (const row of rows) {
        if (left === 277 && width === 320) assert.deepEqual(row.slice(0, 2).map(h => h.text), ["05:00", "06:00"]);
        if (left === 0) assert.equal(row[0].text, "00:00");
        if (left === 1440) assert.equal(row.at(-1).text, "24:00");
        for (let i = 1; i < row.length; i++) {
          assert.ok(row[i].left - row[i - 1].right >= 6, JSON.stringify(row.slice(i - 1, i + 1)));
        }
      }
    }
    await page.selectOption("#line", "branch");
    assert.match(await finding.innerText(), /Inte på den här linjen/);
    assert.equal(await graph.locator(".graf-dubbel").count(), 0);
    assert.equal(await page.locator(".graf-fot .teckning.dubbel").count(), 0);
    assert.deepEqual(await numbers(), []);
    await page.selectOption("#line", "back");
    assert.deepEqual(await numbers(), ["1", "2"]);
    await stations(".graf-vanster");
    await button("Söndag").click();
    assert.deepEqual(await numbers(), []);
    await button("Lördag").click();
    await button("Den här linjen").click();
    const print = await printedGraph(page);
    assert.equal(await print.locator("section").count(), 1);
    assert.match(await print.locator("h2").textContent(), /Omvänd linje · Lördag/);
    assert.deepEqual(await print.locator(".intervall .nummer").allTextContents(), ["1","2"]);
    await page.emulateMedia({ media: "print" });
    // @page sets the same margin on every sheet. The screen padding would
    // otherwise move the first graph down by an extra 28 px (21 pt).
    assert.deepEqual(await print.evaluate(el => {
      const style = getComputedStyle(el.closest("main"));
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft];
    }), ["0px", "0px", "0px", "0px"]);
    await axis(print, false);
    await stations("#print .graf-blad");
    assert.equal(await print.locator(".graf-dubbel title").textContent(), "Dubbelspår Östby–Mellby");
    assert.ok(await print.locator(".teckning.dubbel").isVisible());
    const bytes = await page.pdf({preferCSSPageSize:true, printBackground:true});
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
    const size = pdf.getPage(0).getSize();
    assert.ok(Math.abs(size.width - 1191) < 2 && Math.abs(size.height - 842) < 2);
    assert.deepEqual(errors, []);
    console.log(width, viewport.width, "px tidsyta, 64 tåg, fynd på rätt dag och linje, A3 liggande.");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
