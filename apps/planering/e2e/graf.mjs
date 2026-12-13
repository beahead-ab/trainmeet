// PLAN-35 A/C and PLAN-39. Real check from graf.py, isolated HTTP and print dialog.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const trial = JSON.parse(await readFile(process.argv[2], "utf8"));
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1920 ? 1004 : 844 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript((data) => {
      window.graphTrial = data;
      window.print = () => { window.printed = document.querySelector("#print").innerHTML; };
    }, trial);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/data.html");
    const graph = page.locator("#graph");
    const finding = page.locator("#graph-findings li").first();
    const sheet = page.locator(".graf-rulla");
    const period = page.locator(".graf-tid");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const ready = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const numbers = () => graph.locator(".intervall .nummer").allTextContents();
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
    assert.deepEqual(await numbers(), ["1", "2"]);
    assert.doesNotMatch(await finding.innerText(), /Inte på den här linjen/);
    assert.match(await finding.innerText(), /6123.*8042.*14:52–15:00/s);
    assert.equal(await graph.locator(".tagg .nr").count(), 64);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const fixed = await page.locator(".graf-vanster").boundingBox();
    assert.match(await period.innerText(), /^13:30–/);
    const viewport = await sheet.boundingBox();
    if (width === 1920) assert.ok(viewport.width > 1100);
    await button("Visa 14:52–15:00").click();
    await ready();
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
      const bounds = (await period.innerText()).split("–").map(text => text.split(":").reduce((n, d) => n * 60 + Number(d), 0));
      assert.ok(Math.abs((bounds[0] + bounds[1])/2 - 896) <= 1);
    }
    await sheet.evaluate(el => { el.scrollLeft = 0; });
    await ready();
    assert.match(await period.innerText(), /^00:00–/);
    await sheet.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await ready();
    assert.match(await period.innerText(), /–24:00$/);
    assert.equal((await page.locator(".graf-vanster").boundingBox()).x, fixed.x);
    await page.selectOption("#line", "branch");
    assert.match(await finding.innerText(), /Inte på den här linjen/);
    assert.deepEqual(await numbers(), []);
    await page.selectOption("#line", "back");
    assert.deepEqual(await numbers(), ["1", "2"]);
    await button("Söndag").click();
    assert.deepEqual(await numbers(), []);
    await button("Lördag").click();
    await button("Den här linjen").click();
    await page.waitForFunction(() => window.printed);
    await page.locator("#print").evaluate(el => { el.innerHTML = window.printed; });
    assert.equal(await page.locator("#print section").count(), 1);
    assert.match(await page.locator("#print h2").textContent(), /Omvänd linje · Lördag/);
    assert.deepEqual(await page.locator("#print .intervall .nummer").allTextContents(), ["1","2"]);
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
