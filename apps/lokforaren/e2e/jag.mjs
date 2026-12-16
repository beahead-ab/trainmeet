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
    page.on("request", request => { if (request.method() !== "GET") errors.push(request.method()); });
    await page.goto(origin + "apps/lokforaren/e2e/banbyte.html");
    const shot = async label => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, `kim-${label}-${width}.png`) });
    };
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("kim", "20");
      me.driver.name = "Kim";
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
        reminder: rect(".lok-vaxel").bottom,
        account: rect(".lok-jag").left,
        display: rect(".lok-installningar").left,
        menu: document.querySelector(".tm-bottenmeny")?.getBoundingClientRect().top ?? innerHeight,
      };
    });
    if (width === 320 || width === 390) assert.ok(layout.end < layout.menu, JSON.stringify(layout));
    if (width === 390) assert.ok(layout.reminder < layout.menu);
    if (width >= 900) assert.ok(layout.display > layout.account);
    const file = profile.locator('input[type="file"]');
    await file.focus();
    assert.equal(await file.evaluate(el => getComputedStyle(el.parentElement).outlineStyle), "solid");
    await shot("fokus");

    // When another driver arrives on this same screen, discard the edit.
    await rename.press("Enter");
    assert.ok(await field.evaluate(el => document.activeElement === el));
    await field.fill("Kims utkast");
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("jon", "21");
      me.driver.name = "Jon";
      me.driver.initials = "J";
      lok.set({ me });
    });
    await profile.getByText("Jon", { exact: true }).waitFor();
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
        assert.deepEqual(outside, [], [width, language, scale, ...outside].join(" "));
      }
    }
    console.log(width, "Kims tjänst i Jag, namnbyte, fokus och fem språk vid normal och dubbel text OK");
    assert.deepEqual(errors, []);
    await page.close();
  }
}
