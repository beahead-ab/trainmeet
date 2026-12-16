// lok/papper.jpg, tjänst 24 på Höstträffen. No private photos or upload.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function testPapper(browser, origin) {
  for (const width of [390, 320, 844, 1440]) {
    const height = { 390: 844, 320: 640, 844: 390, 1440: 970 }[width];
    const size = { width, height };
    const page = await browser.newPage({
      viewport: size, deviceScaleFactor: width === 390 ? 2 : 1, locale: "sv-SE", reducedMotion: "reduce",
    });
    const errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", e => errors.push(e.name));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.route("**/api/drift/1/drivers/paper/**", r => r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150"><rect fill="white" width="120" height="150"/>' +
        '<text x="14" y="32">Prov ' + r.request().url().split("/").pop() + '</text></svg>',
    }));
    await page.goto(origin + "apps/lokforaren/e2e/banbyte.html");
    const shot = async label => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, `pappret-${label}-${width}.png`) });
    };
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("kim", "24");
      const service = { kind: "paper", id: "test" };
      const rows = [
        ["c", "Charlottendal", null, "03:21", "52", "Koppla Rd2 1043 till tåget på godsspåret."],
        ["v", "Väster", "03:27", "03:27", null, null],
        ["g", "Gårdsjö", "03:32", "03:34", "3", null],
        ["s", "Särö", "03:47", null, "2", null],
      ].map(([place, place_name, arrival, departure, track, note], i) => ({
        train: "test", train_number: "G 4521", call: "test-" + i, place, place_name, arrival, departure, track, note,
        stops: place !== "v", first_of_train: !i, last: place === "s", unreadable: false, day_offset: 0,
      }));
      const status = "waiting";
      const clock = { time: "03:10", seconds: 11430, running: true, speed: 4, game_day: 1 };
      const start = { place: "c", place_name: "Charlottendal", time: "03:01" };
      const end = { place: "s", place_name: "Särö", time: "03:57" };
      me.clock = clock;
      me.start = { time: start.time, seconds: 10860, in_game_seconds: -570, in_real_seconds: -143, reminders: [20, 10] };
      me.service = { ...me.service, service, paper: status, trains: ["G 4521"], start, end };
      me.paper = {
        paper: "test", service, status, rows, number: "24", train_number: "G 4521", start, end, pages: 2,
        photos: [1, 2].map(n => "/api/drift/1/drivers/paper/test/pages/" + n),
      };
      const settings = { reality: false, clearances: false, arrival: false };
      const korplan = { service, paper: status, number: "24", clock, rows, settings };
      document.documentElement.dataset.tema = "morkt";
      document.documentElement.lang = "sv";
      lok.clock.accept(clock);
      lok.clock.seconds = () => clock.seconds;
      lok.set({ phase: "app", me, meetName: "Höstträffen", korplan });
      lok.navigate("korplan");
    });
    await page.locator(".lok-papper-banner").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));

    const summary = page.locator(".lok-fotoval summary");
    const dialog = page.getByRole("dialog");
    const banner = page.locator(".lok-papper-banner");
    const panel = page.locator(".lok-nasta");
    const line = page.locator(".lok-nu");
    const checkTop = async () => {
      const layout = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return {
          header: rect(".tm-sidhuvud").bottom, top: rect(".lok-papper-banner").top,
          line: rect(".lok-nu").bottom, panel: rect(".lok-nasta").top,
          wide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert.ok(layout.top >= layout.header - 1, JSON.stringify(layout));
      assert.ok(layout.line < Math.min(layout.panel, size.height), JSON.stringify(layout));
      assert.equal(layout.wide, 0);
    };
    await checkTop();
    assert.match(await panel.innerText(), /03:21/);
    assert.match(await page.locator(".lok-forbered").innerText(), /03:01/);
    assert.match(await line.innerText(), /03:10:30/);
    assert.match(await banner.innerText(), /Väntar på trafikledningen/);
    assert.equal(await summary.getAttribute("aria-label"), "Dina foton (2)");
    assert.ok(!await banner.locator("img").first().isVisible());
    await shot("vantar");

    if (width === 320) {
      // Double the text independently of the viewport. The hour must not
      // disappear off the page, nor NÄSTA cover the whole running order.
      await page.evaluate(() => {
        const sizes = [...document.querySelectorAll("main *")].filter(el => !el.closest("svg"))
          .map(el => [el, parseFloat(getComputedStyle(el).fontSize)]);
        for (const [el, size] of sizes) el.style.fontSize = size * 2 + "px";
      });
      const jump = page.locator(".lok-till-nasta");
      await jump.waitFor();
      await line.evaluate(el => el.scrollIntoView({ block: "center" }));
      assert.ok(await page.locator(".lok-forbered .lok-tid").evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().left >= 0 && document.documentElement.scrollWidth === innerWidth;
      }));
      await shot("stor");
      await jump.press("Enter");
      await page.locator(".lok-nasta:focus").waitFor();
      await shot("nasta");
      await page.locator(".lok-till-nu").press("Enter");
      await page.locator(".lok-nu:focus").waitFor();
      await page.evaluate(() => {
        for (const el of document.querySelectorAll("main *")) el.style.removeProperty("font-size");
        window.scrollTo(0, 0);
      });
      await jump.waitFor({ state: "hidden" });
    }

    await summary.press("Enter");
    const second = page.getByRole("button", { name: "Sida 2 av 2" });
    await second.press("Enter");
    await dialog.waitFor();
    assert.match(await dialog.locator("img").getAttribute("src"), /test\/pages\/2$/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await second.evaluate(el => el === document.activeElement));

    // Replacing a page closes the sheet, even for the same paper.
    await second.press("Enter");
    await dialog.waitFor();
    await page.evaluate(() => {
      const { lok } = window;
      const { me } = lok.state;
      const photos = [1, 2, 3, 4].map(n => "/api/drift/1/drivers/paper/test/pages/" + n);
      lok.set({ me: { ...me, paper: { ...me.paper, pages: 4, photos } } });
    });
    await dialog.waitFor({ state: "detached" });
    assert.equal(await summary.getAttribute("aria-label"), "Dina foton (4)");
    await page.evaluate(() => window.scrollTo(0, 0));
    await checkTop();
    await summary.press("Enter");
    await shot("fyra");
    await page.getByRole("button", { name: "Sida 4 av 4" }).press("Enter");
    await dialog.waitFor();

    // A new duty, or losing it, must not leave a photo open.
    await page.evaluate(() => {
      const { lok } = window;
      const { me } = lok.state;
      const service = { kind: "paper", id: "nytt" };
      const photos = [1, 2].map(n => "/api/drift/1/drivers/paper/nytt/pages/" + n);
      const paper = { ...me.paper, paper: service.id, service, photos, pages: 2 };
      lok.set({ me: { ...me, service: { ...me.service, service }, paper } });
    });
    await dialog.waitFor({ state: "detached" });
    assert.equal(await banner.locator("img[src*=test]").count(), 0);
    await summary.press("Enter");
    await second.press("Enter");
    await dialog.waitFor();
    assert.match(await dialog.locator("img").getAttribute("src"), /nytt\/pages\/2$/);
    await page.evaluate(() => {
      const { lok } = window;
      lok.set({ me: { ...lok.state.me, service: null } });
    });
    await dialog.waitFor({ state: "detached" });
    await banner.waitFor({ state: "detached" });
    console.log(width, "körplan efter pappret, väntan, foton och byte OK");
    assert.deepEqual(errors, []);
    await page.close();
  }
}
