import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  if (process.env.PROV_BILDER) await mkdir(process.env.PROV_BILDER, { recursive: true });
  for (const [width, height] of [[1920, 1631], [390, 844], [320, 844], [844, 390]]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const qr = [];
    await page.route("**/api/deltagare/wifi.svg*", route => {
      const expected = (qr.length ? "b2" : "a1").repeat(12);
      const query = new URL(route.request().url()).search;
      qr.push(query);
      if (query !== "?v=" + expected) return route.fulfill({ status: 409 });
      return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140"/>' });
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/installningar.html#automatik");
    const seconds = page.locator("#set-answer");
    const phone = page.locator("#phone-mly");
    const save = page.locator("#settings-save");
    const time = page.locator("#set-day-time");
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const visit = async (name, v = 4) => {
      await page.evaluate(([name, v]) => window.visit(name, v), [name, v]);
      await settle();
    };
    const hold = name => page.evaluate(name => window.hold(name), name);
    const release = async (name, status) => {
      await page.waitForFunction(name => window.waiting(name), name);
      await page.evaluate(([name, status]) => window.release(name, status ?? undefined), [name, status]);
      await settle();
    };
    const clean = async (answer, number) => {
      assert.equal(await seconds.inputValue(), answer);
      assert.equal(await phone.inputValue(), number);
      assert.equal(await time.inputValue(), "");
      for (const id of ["settings-save", "phone-save", "day-save"]) assert.ok(await page.locator("#" + id).isDisabled(), id);
    };
    await phone.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await clean("3", "201");

    // Nu links to Automatik and Planering links to AI. The sections appear after the first read.
    const current = page.locator('.hogar a[aria-current="location"]');
    const selected = async id => {
      await settle();
      const top = await page.locator("#" + id + " h2").boundingBox();
      const header = await page.locator(".hubbhuvud").boundingBox();
      assert.ok(top.y >= header.height && top.y + top.height <= height, width + " #" + id + " at " + top.y);
      assert.equal(await current.count(), 1);
      assert.equal(await current.getAttribute("href"), "#" + id);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await selected("automatik");
    if (width === 1920) {
      const menu = await page.locator(".hogar").boundingBox();
      const card = await page.locator("#automatik").boundingBox();
      assert.ok(menu.width >= 320 && menu.x + menu.width < card.x && card.width >= 1440);
    }
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "direkt-" + width + ".png") });
    await page.locator('.hogar a[href="#ai"]').press("Enter");
    await selected("ai");
    await page.goBack();
    await selected("automatik");
    // The Pi has one meet at home and follows another. All three actions must
    // be readable even when the name and address need several lines (#917).
    const actions = page.locator("#clouds button");
    assert.deepEqual(await actions.allTextContents(), ["Lämna tillbaka", "Ta hem träffen hit", "Koppla bort"]);
    assert.deepEqual(await actions.evaluateAll(buttons => buttons.flatMap(button => {
      const broken = [];
      for (const word of button.textContent.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(button.firstChild, word.index);
        range.setEnd(button.firstChild, word.index + word[0].length);
        if (range.getClientRects().length > 1) broken.push(word[0]);
      }
      return broken;
    })), [], width + " px, ord som bryts mitt i knapparna för träffens hem");
    assert.ok(await page.locator("#clouds").evaluate(list => list.scrollWidth <= list.clientWidth));
    // A previous poll must not replace the answer to Lämna tillbaka.
    const north = page.locator("#clouds li").first();
    const northernActions = north.locator("button");
    const names = async expected => {
      await settle();
      assert.deepEqual(await northernActions.allTextContents(), expected);
    };
    await hold("cloud");
    await page.evaluate(() => window.tick(5000));
    await page.waitForFunction(() => window.waiting("cloud"));
    await northernActions.first().click();
    await names(["Ta hem träffen hit", "Koppla bort"]);
    await release("cloud");
    await names(["Ta hem träffen hit", "Koppla bort"]);
    await northernActions.first().click();
    await names(["Ta hem träffen hit"]);
    assert.match(await north.innerText(), /Flytten är inte bekräftad/);
    assert.doesNotMatch(await north.innerText(), /Träffens hem är/);
    const changed = async (here, pending) => {
      await page.evaluate(values => window.cloudUpdate(...values), [here, pending]);
      await settle();
    };
    await changed(true, false);
    await names(["Lämna tillbaka"]);
    assert.doesNotMatch(await page.locator("#molnet").innerText(), /Molnhubben svarar inte|Flytten är inte bekräftad/);
    await changed(true, true);
    assert.match(await north.innerText(), /Flytten är inte bekräftad/);
    assert.doesNotMatch(await north.innerText(), /planera och publicera här/);
    assert.ok(await page.locator("#clouds").evaluate(list => list.scrollWidth <= list.clientWidth));
    await changed(true, false);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle();
    assert.equal(await current.getAttribute("href"), "#traffen");
    assert.deepEqual(await page.evaluate(() => window.sent), []);

    // Keyboard anchors after account controls wrap and with a short viewport.
    for (const id of ["dygnsskifte", "hubben", "automatik"]) {
      await page.locator('.hogar a[href="#' + id + '"]').press("Enter");
      await selected(id);
      const bounds = await page.locator("#" + id).evaluate(section => ({
        header: document.querySelector(".hubbhuvud").getBoundingClientRect().bottom,
        top: section.querySelector("h2").getBoundingClientRect().top,
        control: section.querySelector("input,button").getBoundingClientRect().bottom,
      }));
      assert.ok(bounds.top >= bounds.header && bounds.control <= height, JSON.stringify({ width, ...bounds }));
    }
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "installningar-" + width + ".png") });

    // Back into the time editor. Its native subfields can end up behind the sticky header.
    await phone.focus();
    await time.evaluate(input => window.scrollBy(0, input.getBoundingClientRect().top - 8));
    await page.keyboard.press("Shift+Tab");
    assert.ok(await time.evaluate(input => input === document.activeElement));
    const bar = await page.locator(".hubbhuvud").boundingBox();
    assert.ok((await time.boundingBox()).y >= bar.height, "Tiden döljs av sidhuvudet");

    await seconds.fill("7");
    await phone.fill("208");
    await page.locator("#dygnsskifte").getByText("Automatiskt", { exact: true }).click();
    await time.fill("04:30");
    await visit("Grimslöv");
    assert.equal(await time.inputValue(), "04:30");
    assert.equal(await seconds.inputValue(), "7");
    await visit("Värnamo");
    await clean("9", "302");
    await visit("Grimslöv");
    await clean("3", "201");
    assert.deepEqual(await page.evaluate(() => window.sent), []);

    // A previous visit may return after A → B → A. Both reads and writes expire.
    await hold("save");
    await seconds.fill("7");
    await save.click();
    await hold("phones");
    await hold("automation");
    await visit("Värnamo");
    assert.equal(await seconds.count(), 0);
    assert.equal(await phone.count(), 0);
    await visit("Grimslöv", 5);
    await release("phones");
    await release("automation");
    await release("save");
    await clean("6", "201");

    // A late poll cannot undo a save, or a save undo a newer edit.
    await hold("automation");
    await page.evaluate(() => window.tick(3000));
    await hold("save");
    await seconds.fill("8");
    await save.click();
    await seconds.fill("12");
    await release("save");
    await release("automation");
    assert.equal(await seconds.inputValue(), "12");
    assert.ok(await save.isEnabled());
    await page.locator("#automatik").getByText("Avbryt", { exact: true }).click();
    await clean("8", "201");
    await hold("save");
    await seconds.fill("13");
    await save.click();
    await release("save", 0);
    assert.equal(await seconds.inputValue(), "13");
    assert.ok(await save.isEnabled());

    // Switching during the first POST must prevent a second POST.
    await hold("phone");
    await phone.fill("208");
    await page.locator("#phone-nby").fill("209");
    await page.locator("#phone-save").click();
    await visit("Värnamo");
    await release("phone");
    await clean("9", "302");
    assert.deepEqual(await page.evaluate(() => window.sent.filter(row => row.length === 3)), [["Grimslöv", "mly", "208"]]);

    // Same meet, version and day, but a new run. Only the first number
    // belonged to a request when the old run ended. Do not send the second.
    await hold("phone");
    await phone.fill("305");
    await page.locator("#phone-nby").fill("306");
    await time.fill("04:15");
    await seconds.fill("11");
    await page.locator("#phone-save").click();
    await page.waitForFunction(() => window.waiting("phone"));
    await page.evaluate(() => window.restart());
    await settle();
    await release("phone");
    assert.deepEqual(await page.evaluate(() => window.sent.filter(row => row.length === 3 && row[0] === "Värnamo")), [["Värnamo", "mly", "305"]]);
    await clean("9", "302");

    // The preview uses the same server revision as Dela träffen, including a password-only change.
    const picture = page.locator("#traffens-wifi img");
    const saveNetwork = page.locator("#traffens-wifi button[type=submit]");
    const preview = async ref => {
      assert.equal(await picture.getAttribute("src"), "/api/deltagare/wifi.svg?v=" + ref.repeat(12));
      await picture.evaluate(el => el.decode());
    };
    await preview("a1");
    await page.locator("#traffens-wifi").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const code = await picture.boundingBox();
    const header = await page.locator(".hubbhuvud").boundingBox();
    assert.ok(code.y >= header.y + header.height && code.y + code.height <= height);
    await page.locator("#traffens-wifi-losen").fill("test-only:changed");
    await hold("meet-wifi");
    await saveNetwork.click();
    assert.ok(await saveNetwork.isDisabled());
    assert.equal(await picture.count(), 0);
    await saveNetwork.evaluate(el => el.form.requestSubmit());
    const lost = width === 390;
    await release("meet-wifi", lost ? 0 : undefined);
    if (lost) {
      assert.equal(await page.locator("#traffens-wifi-losen").count(), 0);
      assert.equal(await picture.count(), 0);
      await page.locator("#traffens-wifi").getByRole("button", { name: "Läs in igen" }).click();
    }
    assert.equal(await page.evaluate(() => window.networkSaves), 1);
    await preview("b2");
    assert.equal(await page.locator("#traffens-wifi-losen").inputValue(), "");
    assert.deepEqual(qr, ["?v=" + "a1".repeat(12), "?v=" + "b2".repeat(12)]);
    await page.locator("#traffens-wifi-namn").fill("");
    await saveNetwork.click();
    await picture.waitFor({ state: "detached" });

    // Permission loss clears all three forms, even after an unrelated late answer.
    await hold("save");
    await seconds.fill("17");
    await save.click();
    await time.fill("03:45");
    await hold("phone");
    await phone.fill("309");
    await page.locator("#phone-save").click();
    await release("phone", width === 390 ? 401 : 403);
    await release("save");
    for (const input of [seconds, phone, time]) assert.equal(await input.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Inställningar: träff, version, sena svar, behörighet och ankarlänkar godkända.");
} finally {
  await browser?.close();
  await server.close();
}
