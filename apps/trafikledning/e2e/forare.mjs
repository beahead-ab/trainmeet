// Drive the real Förare component against delayed, synthetic answers.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390, 320, 1024]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 1920 ? 1245 : 844 } });
    page.setDefaultTimeout(5500);
    await page.clock.install();
    const svg = (number) => ({ contentType: "image/svg+xml", body:
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="410"><rect width="300" height="410" fill="#faf7ec"/><path d="M22 40h160M22 88h238M22 130h219M22 172h190" stroke="#ada99c" stroke-width="15"/><text x="220" y="370" font-size="54">${number}</text></svg>` });
    // Give the QR placeholder a square, like the real image, not a paper page.
    await page.route("**/api/drift/1/drivers/connect.svg", (r) => r.fulfill({
      contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"/>',
    }));
    await page.route("**/fixture/**", (r) => r.request().url().endsWith("/Mia/4") ? r.fulfill({ status: 404 }) : r.fulfill(svg(r.request().url().slice(-1))));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/forare.html?sidhuvud");
    async function pending() {
      if (!(await page.evaluate(() => window.pendingReads()))) await page.clock.fastForward(3100);
      await page.waitForFunction(() => window.pendingReads() === 1);
    }
    const painted = () => page.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    async function read(...args) {
      await pending();
      await page.evaluate((params) => window.board(...params), args);
      await painted();
    }
    async function changeMeet(id, language) {
      // The old poll can already be in flight on a slower screen. Exercise both answers every time.
      await pending();
      await page.evaluate(([key, lang]) => window.meet(key, true, lang, "02:52"), [id, language]);
      await page.waitForFunction(() => window.pendingReads() === 2);
      await page.waitForFunction(() => !document.getElementById("forare"));
      await page.evaluate(() => window.answer("Tidigare"));
      await painted();
      assert.equal(await page.locator("#forare").count(), 0, "Föregående träffs förare får inte visas");
    }
    const screenshot = async (label) => {
      await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), label + " " + width);
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, label + "-" + width + ".png"), fullPage: true });
    };
    await read();
    await page.getByText("04:20–05:42 · 4 av 6 har förare").waitFor();
    const list = page.locator("#tjanster > li");
    assert.deepEqual(await list.locator(".nummer").allTextContents(), ["19", "20", "24", "25", "32", "33"]);
    assert.match(await list.nth(1).innerText(), /Kim[\s\S]*2 min sent[\s\S]*05:26 · Försenad/);
    assert.match(await list.nth(2).innerText(), /Skulle ha börjat 05:00/);
    await screenshot("tjanster");
    if (width === 1920) {
      // #865. On a full HD screen the code and the entire image fit below the header.
      const invite = await page.locator("#forar-qr").boundingBox();
      const qr = await page.locator("#forar-qr img").boundingBox();
      const code = await page.locator("#forar-qr .koden").boundingBox();
      assert.ok(invite.y + invite.height <= 1080, "Inbjudan ska rymmas under sidhuvudet");
      assert.ok(qr.x + qr.width < code.x && code.y < qr.y + qr.height);
    }
    const kim = list.nth(1);
    await kim.locator(".nummer").press("Enter");
    await kim.getByRole("button", { name: "Ta tillbaka" }).click();
    assert.deepEqual(await page.evaluate(() => window.commands.pop()), ["takeBack", "20", { kind: "duty", id: "20" }, undefined]);
    await kim.locator(".nummer").press("Enter");
    assert.equal(await kim.locator(".nummer").getAttribute("aria-expanded"), "false");
    await list.nth(2).locator(".dela summary").click();
    await list.nth(2).getByRole("button", { name: "Dela ut · Sara · 24" }).click();
    assert.deepEqual(await page.evaluate(() => window.commands.pop()), ["handOut", "free", { kind: "duty", id: "24" }, null]);
    await changeMeet("papper", "sv");
    await read("paper");
    await page.evaluate(() => window.scrollTo(0, 0));
    const panel = page.locator("#efter-pappret");
    const approve = panel.getByRole("button", { name: "Godkänn tjänsten" });
    const deny = panel.getByRole("button", { name: "Avslå" });
    await approve.waitFor();
    await page.getByText(/1 väntar på godkännande/).waitFor();
    await screenshot("papper");
    const top = await panel.boundingBox();
    const board = await page.locator(".forarlista").boundingBox();
    const header = await page.locator(".hubbhuvud").boundingBox();
    assert.equal(await page.locator("#clock b").innerText(), "02:52");
    if (width > 930) assert.ok(Math.abs(top.y - board.y) < 3 && top.x > board.x + board.width);
    else assert.ok(top.y < board.y && top.y >= header.height && top.y < header.height + 32);
    const button = await approve.boundingBox();
    console.log("Förare", width, "Beslut", top.x, top.y, "Godkänn", button.y + button.height, "Lista", board.x, board.y);
    if (width === 390) {
      const navigation = await page.locator(".tm-bottenmeny").boundingBox();
      assert.ok(button.y + button.height < navigation.y);
    }
    assert.equal(await panel.locator(".foton img").count(), 4);
    assert.equal(await panel.locator(".avlast li:visible").count(), 2);
    if (width === 1920) {
      assert.ok(await panel.locator(".pappershuvud b").evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 44));
      const times = panel.locator(".avlast li:visible time");
      assert.deepEqual(await times.allTextContents(), ["03:21", "03:32", "03:34"]);
      const right = await times.evaluateAll(items => items.map(item => Math.round(item.getBoundingClientRect().right)));
      assert.equal(new Set(right).size, 1);
    }
    await panel.getByText(/Visa hela tidtabellen/).click();
    assert.equal(await panel.locator(".avlast li:visible").count(), 62);
    await panel.getByText(/Visa hela tidtabellen/).click();
    await panel.getByText("Foto 1").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Förstora").click();
    assert.ok(await dialog.locator(".bildyta").evaluate((e) => e.scrollWidth > e.clientWidth));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await deny.isDisabled());
    await panel.getByLabel("Skäl till föraren").fill("   ");
    assert.ok(await deny.isDisabled());
    await panel.getByLabel("Skäl till föraren").fill("Kontrollera avgången");
    await panel.getByLabel("Tågnummer hos tågklarerarna").fill("G 882");
    await read("two");
    await page.getByText(/2 väntar på godkännande/).waitFor();
    assert.equal(await panel.getByLabel("Tågnummer hos tågklarerarna").inputValue(), "G 882");
    await approve.click();
    assert.deepEqual(await page.evaluate(() => window.commands.pop()), ["approvePaper", "Sara", "G 882"]);
    await list.filter({ hasText: "Mia" }).getByRole("button", { name: /Efter pappret/ }).click();
    assert.ok(await panel.evaluate((e) => e === document.activeElement));
    await panel.getByText(/Bild saknas/).waitFor();
    assert.ok((await panel.boundingBox()).y >= header.height, "Pappersvalet får inte döljas av sidhuvudet");
    await screenshot("tva-papper");
    assert.equal(await panel.getByLabel("Tågnummer hos tågklarerarna").inputValue(), "G 4632");
    assert.ok(await deny.isDisabled());
    await panel.getByLabel("Skäl till föraren").fill("Fel tåg");
    await deny.click();
    assert.deepEqual(await page.evaluate(() => window.commands.pop()), ["rejectPaper", "Mia", "Fel tåg"]);
    await panel.locator("select").selectOption("Sara");
    await read("two", false, "approved");
    await page.getByText(/1 väntar på godkännande/).waitFor();
    assert.equal(await panel.getByLabel("Välj papper (2)").locator("option").count(), 2);
    await panel.getByText(/Godkänd som tåg G 4521/).waitFor();
    assert.equal(await approve.count(), 0);
    await panel.locator("select").selectOption("Mia");
    await panel.getByText("Foto 2").click();
    await dialog.waitFor();
    await read("two", true);
    assert.equal(await dialog.count(), 0);
    assert.equal(await panel.locator("select").inputValue(), "Mia");
    assert.equal(await approve.count(), 0);
    assert.equal(await deny.count(), 0);
    await panel.getByRole("button", { name: "Dela ut den i stället" }).click();
    assert.deepEqual(await page.evaluate(() => window.commands.pop()), ["handOut", "Mia", { kind: "duty", id: "14" }, { kind: "paper", id: "Mia" }, "waiting"]);
    if (width === 320 || width === 390) {
      // Tab through the decision with the Hub's sticky header and bottom navigation.
      if (width === 320) await page.setViewportSize({ width, height: 640 });
      await changeMeet("english", "en");
      await panel.waitFor({ state: "detached" });
      await read("two");
      const confirm = panel.getByRole("button", { name: "Approve the service" });
      await confirm.waitFor();
      if (width === 390) await panel.evaluate((root) => {
        const sizes = Array.from(root.querySelectorAll("*"), (el) => [el, parseFloat(getComputedStyle(el).fontSize)]);
        for (const [el, size] of sizes) el.style.fontSize = size * 2 + "px";
      });
      await page.evaluate(() => window.scrollTo(0, 0));
      await panel.locator("select").focus();
      for (let step = 0; step < 20; step++) {
        const focused = page.locator(":focus");
        const box = await focused.boundingBox();
        const nav = await page.locator(".tm-bottenmeny").boundingBox();
        assert.ok(box.y >= header.height && box.y + box.height <= nav.y, width + " " + await focused.innerText());
        if (await confirm.evaluate((button) => document.activeElement === button)) break;
        await page.keyboard.press("Tab");
      }
      assert.ok(await confirm.evaluate((button) => document.activeElement === button));
      assert.equal(await page.evaluate(() => window.commands.length), 0);
    }
    await page.evaluate(() => window.meet("papper", false));
    await panel.waitFor({ state: "detached" });
    assert.equal(await page.locator("#forare img").count(), 0);
    await page.close();
  }
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ locale: "sv-SE", hasTouch: width === 390, viewport: { width, height: width === 390 ? 844 : 1245 } });
    await page.route("**/api/drift/1/drivers/connect.svg", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/forare.html");
    const pending = () => page.waitForFunction(() => window.pendingReads() === 1);
    const sara = page.locator("#forarna li").filter({ hasText: "Sara" });
    await pending();
    await page.evaluate(() => window.answer("Sara"));
    await sara.waitFor();
    await page.locator("#forare img").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "forare-" + width + ".png"), fullPage: true });
    const pick = sara.locator("select");
    assert.equal(await pick.inputValue(), "duty:24");
    await pending();
    await page.evaluate(() => window.answer("Sara", true));
    await sara.locator("button:disabled").waitFor();
    assert.equal(await pick.inputValue(), "");
    await pick.selectOption("duty:33");
    assert.ok(await sara.locator("button").isEnabled());
    await pending();
    await page.evaluate(() => window.meet("B"));
    await page.waitForFunction(() => window.pendingReads() === 2);
    assert.equal(await page.locator("#forare").count(), 0);
    await page.evaluate(() => window.answer("Tidigare"));
    await page.evaluate(() => window.answer("Nuvarande"));
    await page.getByText("Nuvarande", { exact: true }).waitFor();
    await pending();
    await page.locator("input[name=reality]").click();
    await page.locator("#forare").waitFor({ state: "detached" });
    await page.evaluate(() => window.answer("Gammalt svar"));
    await pending();
    assert.equal(await page.locator("#forare").count(), 0);
    await page.evaluate(() => window.meet("B", false));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    await page.evaluate(() => window.meet("B", true));
    await page.waitForFunction(() => window.pendingReads() === 2);
    await page.evaluate(() => { window.answer("Tidigare"); window.answer("Lokledare", false, true); });
    await page.getByText("Lokledare", { exact: true }).first().waitFor();
    assert.ok(await page.locator("input[name=reality]").isDisabled());
    assert.equal(await page.locator("#slapp-in-lokledare").count(), 0);
    // Only mock codes. Screenshots use six bullet characters, never a code.
    await page.clock.setFixedTime(new Date("2026-01-01T10:00:00Z"));
    for (const role of ["dispatcher", "sv", "en"]) {
      const open = async (id) => {
        if (role === "dispatcher") await page.evaluate((id) => window.dispatcher(id), id);
        else {
          // A late read on the old meet can still be in the queue. Wait for
          // the new meet's list of drivers before releasing both sets of replies.
          const old = await page.evaluate(([id, language]) => {
            const count = window.pendingReads();
            window.meet(id, true, language);
            return count;
          }, [id, role]);
          await page.waitForFunction(count => window.pendingReads() > count, old);
          await page.evaluate(() => { while (window.pendingReads()) window.answer("Prov"); });
        }
      };
      const section = page.locator(role === "dispatcher" ? "#slapp-in" : "#slapp-in-lokledare");
      const button = section.locator("button[type=submit]");
      const code = section.locator(".koden");
      const help = section.getByText("Vilken behörighet får personen?");
      const complete = (seconds) => page.evaluate((s) => window.complete(s), seconds);
      await open(role);
      await button.waitFor();
      if (role === "dispatcher") {
        await help.press("Enter");
        assert.match(await section.innerText(), /högst sju dygn/);
        assert.match(await section.innerText(), /enda driftplats/);
        assert.match(await section.innerText(), /TrainMeet ID/);
        const times = section.locator("#inslappta time");
        assert.equal(await times.count(), 2);
        assert.equal(await times.first().getAttribute("datetime"), "2026-01-08T04:58:00Z");
        assert.doesNotMatch(await section.innerText(), /Invalid Date/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        if (process.env.PROV_BILDER) {
          await section.screenshot({path:join(process.env.PROV_BILDER, "hjalp-" + width + ".png")});
        }
        await help.press("Enter");
      } else {
        assert.match(await section.innerText(), role === "en" ? /seven days/ : /sju dygn/);
      }
      await section.locator("input").fill("Sara Holm");
      await section.locator("input").press("Enter");
      await section.locator("form").evaluate((form) => form.requestSubmit());
      assert.equal(await page.evaluate(() => window.issued()), 1);
      assert.ok(await button.isDisabled());
      await page.evaluate(() => { window.notice = ""; });
      await complete(null);
      await page.waitForFunction(() => !!window.notice);
      assert.ok(!((await page.evaluate(() => window.notice)).includes("Private detail")));
      await button.waitFor({ state: "detached" });
      assert.equal(await section.locator("#inslappta").count(), 0);
      await open(role + "-again");
      await button.waitFor();
      assert.equal(await section.locator("input").inputValue(), "");
      await section.locator("input").fill("Sara Holm");
      if (width === 390) await button.tap();
      else await button.click();
      await complete(-1);
      await section.locator("button[type=submit]:enabled").waitFor();
      assert.equal(await code.count(), 0);
      await button.click();
      await complete(840);
      await code.waitFor();
      if (role === "dispatcher") assert.ok(!(await section.locator("#inslappta").innerText()).includes(await code.innerText()));
      assert.equal(await section.locator("bdi").innerText(), "Sara Holm");
      if (role === "dispatcher" && process.env.PROV_BILDER) {
        await page.screenshot({ path: join(process.env.PROV_BILDER, "slapp-in-" + width + ".png"), fullPage: true });
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const done = section.getByRole("button", { name: role === "en" ? "Done" : "Klar", exact: true });
      if (role === "dispatcher") {
        assert.equal(await section.locator("button.primar").count(), 1);
        assert.ok(await done.evaluate((button) => button.classList.contains("primar")));
        await done.focus();
        await page.keyboard.press("Enter");
        await button.waitFor();
        assert.equal(await page.evaluate(() => window.issued()), 0);
      } else {
        await done.click();
      }
      assert.equal(await section.locator("input").inputValue(), "");
      await section.locator("input").fill("L".repeat(40));
      await button.click();
      await complete(900);
      await code.waitFor();
      assert.equal(await section.locator("bdi").innerText(), "L".repeat(40));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const start = await page.evaluate(() => Date.now());
      await page.clock.setFixedTime(new Date(start + 899000));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      assert.ok(await code.isVisible());
      await page.clock.setFixedTime(new Date(start + 900000));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await button.waitFor();
      assert.equal(await code.count(), 0);
      await button.click();
      if (role === "sv" && width === 390) await pending(); // The old list and the code are both in flight.
      await open(role + "-next");
      await section.locator("button[type=submit]:enabled").waitFor();
      await complete(900);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
      assert.equal(await code.count(), 0);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
