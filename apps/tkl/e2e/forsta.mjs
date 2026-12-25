// TKLAPP, TKL18. Local fixtures only. Do not initialize the station that the
// interlocking tests will use later and do not follow the link to TrainMeet ID.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = process.env.PROV_TKL ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL(process.env.PROV_TKL ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const dir = process.env.PROV_BILDER;
if (dir) mkdirSync(dir, { recursive: true });

async function start({ showId = false, available = false, login = false, cloud = false } = {}) {
  const page = await browser.newPage({ locale: "sv-SE", colorScheme: "dark", viewport: { width: 1920, height: 1200 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const station = { name: "Exempelby", station_id: "Eby", level: 0, tried: false };
  const state = { set_up: false, unlocked: false, mode: cloud ? "cloud" : "local", login, software: "TKL" };
  const mock = {
    state, connection: { connected: false }, studio: { draft: { ...station, tracks: [], exits: [] }, versions: [] },
    program: { installation: "manual", version: "0.1.0", state: "idle", connected: false },
    id: { available, bound: false }, hubs: [],
  };
  let release, posted = 0, checkedId = 0;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/*", async route => {
    const req = route.request();
    const here = new URL(req.url());
    if (here.origin !== url.origin) {
      errors.push("Sidan lämnade den lokala adressen.");
      return route.abort();
    }
    if (!here.pathname.startsWith("/api/")) return route.continue();
    const key = here.pathname.slice("/api/tkl/1/".length);
    if (key === "setup" && req.method() === "POST") {
      posted++;
      const body = req.postDataJSON();
      if (Object.keys(body).sort().join() !== "name,pin,station_id" || body.name !== station.name ||
          body.station_id !== station.station_id || body.pin.length !== 12) errors.push("Fel underlag till Första start.");
      if (posted === 1) {
        await held;
        return route.fulfill({ status: 409, json: { detail: "Kontrollera stationens namn." } });
      }
      Object.assign(state, { set_up: true, unlocked: true, station });
      return route.fulfill({ status: 201, json: state });
    }
    if (key === "id") checkedId++;
    if (req.method() !== "GET" || !Object.hasOwn(mock, key)) errors.push(req.method() + " " + key);
    return route.fulfill({ json: mock[key] ?? {} });
  });

  const button = name => page.getByRole("button", { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const submit = button("Lås med PIN och starta");
  const screenshot = async name => {
    if (dir) await page.screenshot({ path: join(dir, "start-" + name + ".png"), fullPage: true, animations: "disabled" });
  };
  await page.goto(new URL("/?skarm=2", url).href);
  if (login) {
    await page.locator("#id-login").waitFor();
    assert.equal(await page.locator("form").count(), 0);
  } else {
    await submit.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await submit.isDisabled());
    const role = page.getByRole("radio", { name: "Stationens ställverk" });
    const remote = page.getByRole("radio", { name: "Fjärrställverk (ingen egen station)" });
    await role.press("ArrowRight");
    await page.getByText("Första start · fjärrställverk").waitFor();
    assert.equal(await remote.getAttribute("aria-checked"), "true");
    assert.ok(await remote.evaluate(el => el === document.activeElement));
    await remote.press("Home");
    await role.press("Tab");
    assert.ok(await field("Namn").evaluate(el => el === document.activeElement));
    await field("Namn").fill("Åsen");
    assert.equal(await field("Kort namn").inputValue(), "asen");
    await field("Kort namn").fill("E by");
    assert.equal(await field("Kort namn").getAttribute("aria-invalid"), "true");
    await page.getByText(/Börja med A–Z/).waitFor();
    await field("Kort namn").fill("Eby");
    await field("Namn").fill("Exempelby");
    assert.equal(await field("Kort namn").inputValue(), "Eby");
    const pin = field("Välj PIN");
    const again = field("Skriv den igen");
    for (const input of [pin, again]) {
      assert.equal(await input.getAttribute("type"), "password");
      await input.fill("a12b3");
      assert.equal((await input.inputValue()).length, 3);
    }
    assert.ok(await submit.isDisabled());
    await pin.fill("1234");
    await again.fill("4321");
    assert.ok(await submit.isDisabled());
    await page.getByText("Inte lika än.").waitFor();
    await again.fill("1234");
    assert.ok(await submit.isEnabled());
    if (!showId && !cloud) {
      const cards = page.locator("form fieldset");
      const positions = await cards.evaluateAll(items => items.map(el => {
        const { x, y, width, bottom } = el.getBoundingClientRect();
        return { x, y, width, bottom };
      }));
      assert.equal(positions.length, 3);
      positions.forEach(({ x, y, width, bottom }, index) => {
        assert.ok(Math.abs(x - [128, 690, 1252][index]) < 4 && Math.abs(width - 540) < 4);
        assert.ok(Math.abs(y - 438) < 36 && Math.abs(bottom - 846) < 36);
      });
      await screenshot("1920");
      for (const width of [1440, 1280, 1024, 961, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const first = await cards.first().boundingBox();
        const last = await cards.last().boundingBox();
        assert.ok(width > 960 ? first.y === last.y : first.y + first.height < last.y);
        assert.equal(await page.locator(".pinrutor span").count(), 12);
        if (width === 390) await screenshot("390");
      }
      // ST10. No navigation or setup request on a language change, even with both PINs filled.
      await button("EN · Change the language to English").press("Enter");
      await button("Set PIN and start").waitFor();
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      await page.getByRole("heading", { name: "Use this computer as the interlocking for Exempelby", exact: true }).waitFor();
      assert.equal(await field("Name").inputValue(), station.name);
      assert.equal(await field("Short name").inputValue(), station.station_id);
      assert.equal(await field("Choose PIN").inputValue(), "1234");
      assert.equal(await field("Repeat PIN").inputValue(), "1234");
      assert.ok(await button("Set PIN and start").isEnabled());
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await screenshot("en-" + width);
      }
      await button("SV · Byt språk till svenska").press("Space");
      assert.equal(await page.locator("html").getAttribute("lang"), "sv");
      assert.ok(await submit.isEnabled());
      assert.equal(posted, 0);
      await page.emulateMedia({ colorScheme: "light" });
      await field("Namn").fill("M".repeat(40));
      await field("Kort namn").fill("x".repeat(80));
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      for (const width of [320, 1024, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Texten ska gå att förstora vid " + width);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
      await field("Namn").fill("Exempelby");
      await field("Kort namn").fill("Eby");
    }
    for (const input of [pin, again]) {
      await input.fill("123456");
      assert.equal(await input.evaluate(el => el.scrollLeft), 0);
      await page.keyboard.insertText("789012");
      assert.equal((await input.inputValue()).length, 12);
    }
    assert.equal(await page.locator(".pinrutor").count(), 0);
    if (showId) await button("Visa ID efter start").press("Space");
    assert.equal(await button("Senare").getAttribute("aria-pressed"), String(!showId));
    const sent = page.waitForRequest(request => request.url().endsWith("/setup"));
    await submit.press("Enter");
    await sent;
    await page.locator("form").evaluate(form => form.requestSubmit());
    assert.ok(await button("Startar …").isDisabled() && await role.isDisabled());
    assert.equal(checkedId, 0);
    release();
    await page.getByRole("alert").filter({ hasText: "Kontrollera stationens namn." }).waitFor();
    assert.equal(posted, 1);
    assert.ok(await submit.isEnabled());
    await submit.press("Enter");
    await button("Lås").first().waitFor();
    assert.equal(posted, 2);
    if (showId) {
      const destination = "/installningar/molnet?skarm=2";
      await page.waitForURL(new URL(destination, url).href);
      if (available) await page.locator("#id-login").waitFor();
      else await page.getByText(/ingen inloggning med TrainMeet ID/).waitFor();
      assert.equal(checkedId, 1);
      await button("Anslutning").click();
      await page.waitForURL(new URL("/installningar?skarm=2", url).href);
      await page.goBack();
      await page.getByRole("heading", { name: "TrainMeet ID och molnet" }).waitFor();
      assert.equal(page.url(), new URL(destination, url).href);
    } else {
      assert.equal(page.url(), new URL("/?skarm=2", url).href);
      assert.equal(checkedId, 0);
    }
  }
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await start();
  await start({ showId: true, available: true });
  await start({ showId: true });
  await start({ cloud: true });
  await start({ cloud: true, login: true });
  console.log("Första start, 320–1 920 pixlar, tangentbord, PIN, fel, dubbla tryck, valfritt ID och molnet.");
} finally {
  await browser.close();
  await server?.httpServer.close();
}
