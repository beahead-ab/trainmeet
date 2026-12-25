// lok/jag.jpg and the previous driver's unsaved edits. The entry page at
// 04:48 (lok/main.jpg) is exercised with the same name in tva-forare.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function testJag(browser, origin) {
  for (const width of [390, 320, 844, 1440]) {
    const size = { width, height: { 390: 844, 320: 640, 844: 390, 1440: 970 }[width] };
    const page = await browser.newPage({ viewport: size, deviceScaleFactor: width === 390 ? 2 : 1, locale: "sv-SE" });
    const errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.name));
    const changes = [];
    const saved = Promise.withResolvers();
    let reads = 0;
    let confirmed = null;
    let offline = false;
    page.on("request", request => {
      if (request.method() === "GET") return;
      if (request.method() !== "POST" || !request.url().endsWith("/drivers/me")) errors.push(request.method());
    });
    await page.route("**/api/drift/1/drivers/me", async route => {
      const req = route.request();
      const me = await page.evaluate(() => window.lok.state.me);
      if (req.method() === "GET") {
        reads++;
        return offline
          ? route.fulfill({ status: 200, body: '{"driver":' })
          : route.fulfill({ json: confirmed ?? me });
      }
      changes.push([req.headers()["x-trainmeet-assignment"], req.postDataJSON()]);
      if (changes.length === 1) return route.fulfill({ status: 503, json: { detail: "Avbrott" } });
      if (changes.length === 4) {
        confirmed = { ...me, ...req.postDataJSON() };
        await saved.promise;
        offline = true;
        return route.fulfill({ status: 200, headers: { "X-TrainMeet-Assignment": "kim-20" }, body: '{"driver":' });
      }
      await route.fulfill({ json: { ...me, ...req.postDataJSON() }, headers: { "X-TrainMeet-Assignment": "kim-20" } });
    });
    await page.goto(origin + "apps/lokforaren/e2e/banbyte.html");
    const shot = async label => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, `kim-${label}-${width}.png`) });
    };
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("kim", "20");
      me.driver.name = "Kim";
      me.assignment = "kim-20";
      me.show_on_map = false;
      me.driver.initials = "K";
      me.service.trains = ["2231"];
      me.service.start = { time: "05:00", place: "s", place_name: "Särö" };
      me.service.end = { time: "05:58", place: "t", place_name: "Träkvista" };
      const clock = { time: "05:27", seconds: 19640, running: true, speed: 4, game_day: 1 };
      me.clock = clock;
      lok.clock.accept(clock);
      lok.clock.seconds = () => clock.seconds;
      document.documentElement.dataset.tema = "morkt";
      lok.set({
        phase: "app", me, remindersOn: true, papers: { "duty:d1": "34" },
        hub: { id_login: true }, meetName: "Höstträffen",
      });
      lok.navigate("jag");
    });
    await page.locator(".lok-jag").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await shot("jag");
    const profile = page.locator(".lok-jag");
    const rename = page.locator(".lok-byt-namn");
    const field = page.getByRole("textbox", { name: "Namn" });
    assert.match(await page.locator("main").innerText(), /Tjänst 20 · tåg 2231 · 34 på ditt papper/);
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return {
        end: rect(".lok-min-sida .lok-kort:has(.lok-knappar)").bottom,
        reminder: rect(".lok-vaxel:not(:has([aria-describedby=lok-kartval]))").bottom,
        map: rect("#lok-kartval").bottom,
        account: rect(".lok-jag").left,
        display: rect(".lok-installningar").left,
        menu: document.querySelector(".tm-bottenmeny")?.getBoundingClientRect().top ?? innerHeight,
      };
    });
    if (width === 320 || width === 390) assert.ok(layout.end < layout.menu, JSON.stringify(layout));
    if (width === 390) assert.ok(layout.map < layout.reminder && layout.reminder < layout.menu, JSON.stringify(layout));
    if (width >= 900) assert.ok(layout.display > layout.account);
    const file = profile.locator('input[type="file"]');
    await file.focus();
    assert.equal(await file.evaluate(el => getComputedStyle(el.parentElement).outlineStyle), "solid");
    await shot("fokus");

    const show = page.getByRole("switch", { name: "Visa mig på kartorna" });
    const inView = async control => assert.ok(await control.evaluate(el => {
      const box = el.getBoundingClientRect();
      const top = document.querySelector(".tm-sidhuvud").getBoundingClientRect().bottom;
      const menu = document.querySelector(".tm-bottenmeny")?.getBoundingClientRect();
      return document.activeElement === el && box.top >= top + 2 && box.bottom + 2 <= (menu?.height ? menu.top : innerHeight);
    }), "Kartvalet ska ha synligt tangentbordsfokus");
    assert.equal(await show.isChecked(), false);
    await show.evaluate(el => el.scrollIntoView({ block: "center" }));
    await show.press("Space");
    await page.getByText("Nu visas kartvalet som Hubben senast bekräftade.").waitFor();
    await inView(show);
    assert.equal(await show.isChecked(), false);
    await show.press("Space");
    await page.waitForFunction(() => window.lok.state.me.show_on_map);
    assert.equal(await show.isChecked(), true);
    await inView(show);
    await shot("kartval");
    await show.press("Space");
    await page.waitForFunction(() => !window.lok.state.me.show_on_map);
    assert.deepEqual(changes, [true, true, false].map(show_on_map => ["kim-20", { show_on_map }]));

    // A broken success and an unreadable GET must not report a false "off".
    await show.press("Space");
    try {
      await page.waitForFunction(() => window.lok.state.busy);
      await inView(show);
      assert.equal(await show.isDisabled(), true);
      await page.keyboard.press("Space");
      assert.equal(await show.isChecked(), false);
    } finally {
      saved.resolve();
    }
    const check = page.getByRole("button", { name: "Hämta kartvalet" });
    await check.waitFor();
    await page.waitForFunction(() => !window.lok.state.busy);
    await inView(check);
    assert.equal(await show.count(), 0);
    await page.getByRole("alert").filter({ hasText: "Din ikon kan synas" }).waitFor();
    await shot("okant-kartval");
    // A second broken read must leave the same button ready for Enter.
    const before = reads;
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !window.lok.state.busy);
    assert.equal(reads, before + 1);
    await inView(check);
    offline = false;
    await page.keyboard.press("Enter");
    await show.waitFor();
    await inView(show);
    assert.equal(await show.isChecked(), true);
    assert.equal(reads, before + 2);
    assert.equal(changes.length, 4);
    assert.deepEqual(changes[3], ["kim-20", { show_on_map: true }]);
    await page.getByText("Nu visas kartvalet som Hubben senast bekräftade.").waitFor();

    // A reply after Tab should leave the next switch visible and focused.
    await page.keyboard.press("Tab");
    const reminder = page.locator(".lok-vaxel input:not([aria-describedby])").first();
    await reminder.evaluate(el => el.scrollIntoView({ block: "center" }));
    await inView(reminder);
    for (const mapFeedback of ["unknown", "reread"]) {
      await page.evaluate(mapFeedback => window.lok.set({ mapFeedback }), mapFeedback);
      await (mapFeedback === "unknown" ? check : show).waitFor();
      await inView(reminder);
    }

    // When another driver arrives on this same screen, discard the edit.
    await rename.press("Enter");
    assert.ok(await field.evaluate(el => document.activeElement === el));
    await field.fill("Kims utkast");
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("jon", "21");
      me.driver.name = "Jon";
      me.assignment = "jon-21";
      me.show_on_map = false;
      me.driver.initials = "J";
      lok.set({ me });
    });
    await profile.getByText("Jon", { exact: true }).waitFor();
    assert.equal(await page.getByText("Nu visas kartvalet som Hubben senast bekräftade.").count(), 0);
    assert.equal(await field.count(), 0);
    await rename.press("Enter");
    assert.equal(await field.inputValue(), "Jon");
    await field.press("Escape");
    await page.locator(".lok-byt-namn:focus").waitFor();

    for (const language of ["sv", "nb", "da", "en", "de"]) {
      await page.evaluate(language => {
        document.documentElement.dataset.tema = language === "sv" ? "morkt" : "ljust";
        document.documentElement.lang = language;
        window.lok.setLanguage(language);
      }, language);
      await page.locator(".lok-installning select").first().waitFor();
      for (const feedback of [null, "unknown", "reread"]) {
        await page.evaluate(mapFeedback => window.lok.set({ mapFeedback }), feedback);
        await page.locator(feedback === "unknown" ? ".lok-varning" : "[aria-describedby=lok-kartval]").first().waitFor();
        for (const scale of [1, 2]) {
          const outside = await page.evaluate(scale => {
            const elements = [...document.querySelectorAll("main, main *")].filter(el => !el.closest("svg") && !el.classList.contains("lok-dold"));
            if (scale > 1) {
              const sizes = elements.slice(1).map(el => [el, parseFloat(getComputedStyle(el).fontSize)]);
              for (const [el, size] of sizes) el.style.fontSize = size * scale + "px";
            }
            const wrong = elements.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className);
            const avatar = document.querySelector(".lok-jag span.lok-ikon");
            const text = document.createRange();
            text.selectNodeContents(avatar);
            const glyphs = text.getBoundingClientRect();
            const circle = avatar.getBoundingClientRect();
            if (glyphs.top < circle.top || glyphs.bottom > circle.bottom) wrong.push("initials outside circle");
            if (scale > 1) for (const el of elements) el.style.removeProperty("font-size");
            return wrong;
          }, scale);
          assert.deepEqual(outside, [], [width, language, feedback, scale, ...outside].join(" "));
        }
      }
    }
    console.log(width, "Kims tjänst i Jag, namnbyte, fokus och fem språk vid normal och dubbel text OK");
    assert.deepEqual(errors, []);
    await page.close();
  }
}
