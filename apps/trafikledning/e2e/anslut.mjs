import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390, 320, 768]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width < 768 ? 844 : 1152 }, colorScheme: width === 768 ? "light" : "dark" });
    page.setDefaultTimeout(5000);
    page.on("pageerror", console.error);
    await page.route("**/connect.svg?*", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="20" y="90">QR · test</text></svg>' }));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/anslut.html");
    if (width === 768) await page.evaluate(() => document.body.classList.remove("kontrollrummet"));
    const open = () => page.locator("#connect").click();
    const panel = page.locator("#connect-panel");
    // The header stays with us while scrolling a long list (#704).
    await page.evaluate(() => window.scrollTo(0, 2000));
    const at = await page.evaluate(() => window.scrollY);
    assert.ok(at >= 1900);
    await page.locator("#connect").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.count() === 1);
    await page.evaluate(() => window.answer("482715"));
    await page.locator("#connect-qr").waitFor();
    const src = await page.locator("#connect-qr").getAttribute("src");
    assert.equal(new URL(src, page.url()).searchParams.get("run"), "a".repeat(64));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const bounds = await panel.boundingBox();
    const qr = await panel.locator("#connect-qr").boundingBox();
    const head = await page.locator(".hubbhuvud").boundingBox();
    assert.ok(qr.y >= head.y + head.height && qr.y + qr.height <= page.viewportSize().height, "QR outside the screen at " + width);
    assert.equal(await page.evaluate(() => window.scrollY), at);
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await panel.getByRole("button", { name: "Stäng" }).evaluate(el => el === document.activeElement), true);
    if (width === 1920) {
      // img/hub/anslut.jpg, 1 920 × 1 152. Two halves under one shared heading.
      assert.ok(Math.abs(bounds.width - 1386) < 4 && Math.abs(bounds.y - 112) < 5);
      assert.ok(Math.abs(qr.width - 228) < 4);
    }
    await page.keyboard.press("Shift+Tab");
    assert.ok(await panel.evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press("Tab");
    assert.equal(await panel.getByRole("button", { name: "Stäng" }).evaluate(el => el === document.activeElement), true);
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "anslut-" + width + ".png") });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (width === 768) assert.ok((await page.locator(".hubbhuvud").boundingBox()).height < 130);
    assert.ok((await page.locator("#connect-screen").boundingBox()).y < 740);
    assert.equal(await panel.locator("#connect-code").innerText(), "482715");
    assert.equal(await panel.locator("#connect-screen").innerText(), "https://example.invalid/skarm#kod=482715");
    assert.equal(await panel.locator("#connect-url").innerText(), "https://example.invalid/box#kod=482715");
    for (const text of ["Fysisk TMBox", "TKL", "TMBox iPhone", "Lokföraren", "Förare", "Webbläsarbox", "Skärm"]) {
      assert.ok((await panel.innerText()).includes(text), text);
    }
    assert.equal(await panel.getByRole("link",{name:"Förare"}).getAttribute("href"),"/drift/forare");
    assert.equal(await panel.getByRole("link",{name:"Klienter"}).getAttribute("href"),"/drift/klienter");
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
    assert.ok(await page.locator("#connect").evaluate(el=>el===document.activeElement));
    assert.equal(await page.evaluate(() => window.scrollY), at);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width === 390) {
      await open();
      await page.evaluate(() => window.answer("482715"));
      await panel.locator("#connect-qr").waitFor();
      // Rotating the phone or wrapping the header must not crop the code.
      for (const [w, h] of [[568, 320], [844, 390], [390, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const image = await panel.locator("#connect-qr").boundingBox();
        assert.ok(image.y >= 0 && image.y + image.height <= h, "QR outside the screen after rotation to " + w);
        assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth), true);
      }
      await page.keyboard.press("Escape");
      await panel.waitFor({state:"detached"});
    }
    await open();
    await page.keyboard.press("Tab");
    const clients = panel.getByRole("link", { name: "Klienter" });
    assert.ok(await clients.evaluate(el => el === document.activeElement));
    await page.evaluate(() => window.answer("482715"));
    await page.locator("#connect-qr").waitFor();
    assert.ok(await clients.evaluate(el => el === document.activeElement));
    await panel.getByRole("button",{name:"Stäng"}).click();
    assert.equal(await panel.count(),0);
    await open();
    await page.evaluate(() => window.answer("482715"));
    await page.locator("#connect-qr").waitFor();
    await page.evaluate(() => window.switchMeet("Ny träff"));
    await page.getByText(/Ny träff/).first().waitFor();
    await panel.waitFor({ state: "detached" });
    await open();
    await open(); // close before the first answer
    await open();
    await page.waitForFunction(() => window.count() === 2);
    assert.equal(await page.locator("#connect-qr").count(), 0);
    await page.evaluate(() => window.fail());
    await page.evaluate(() => window.answer("2222"));
    await page.locator("#connect-code").filter({ hasText: "2222" }).waitFor();
    assert.ok((await panel.innerText()).includes("Godkänn driftplatsen i Klienter"));
    assert.ok(!(await panel.innerText()).includes("4827"));
    await open();
    await open();
    await page.evaluate(() => window.access(false));
    await page.locator("#connect").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("3333"));
    await page.evaluate(() => window.access(true));
    await page.locator("#connect").waitFor();
    assert.equal(await panel.count(), 0);
    await open();
    assert.equal(await page.locator("#connect-qr").count(), 0);
    await page.evaluate(() => window.fail());
    await panel.waitFor({ state: "detached" });
    await open();
    await page.evaluate(() => window.logout());
    await page.locator("#connect").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("4444"));
    await page.evaluate(() => window.access(true));
    await page.locator("#connect").waitFor();
    assert.equal(await panel.count(), 0);
    await open();
    await page.evaluate(() => window.answer("5555", ""));
    await panel.waitFor({ state: "detached" });
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    await page.route("**/connect.svg?*", async (route) => {
      await delayed;
      await route.fulfill({ status: 409 }).catch(() => {});
    });
    await open();
    await page.evaluate(() => window.answer("5555"));
    await page.locator("#connect-qr").waitFor({state:"attached"});
    assert.ok(!(await panel.textContent()).includes("5555"));
    await page.evaluate(() => window.access(false));
    await panel.waitFor({state:"detached"});
    release();
    await page.evaluate(() => window.access(true));
    await page.route("**/connect.svg?*", (route) => route.fulfill({ status: 409 }));
    await open();
    await page.evaluate(() => window.answer("5555"));
    await panel.getByText(/Koden kunde inte bekräftas/).waitFor();
    assert.equal(await panel.locator("img").count(), 0);
    assert.ok(!(await panel.textContent()).includes("5555"));
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
