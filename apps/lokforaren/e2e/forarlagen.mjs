// LF14, LOK-27. The five drivers and the clock from lok/forare.jpg.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
    await page.evaluate(() => {
      const { lok } = window;
      const me = window.answer("a", "20");
      me.driver.name = "Kim";
      const clock = { ...me.clock, time: "05:26", seconds: 19600 };
      const rows = ["Särö", "Gårdsjö", "Charlottendal", "Träkvista"].map((place_name, i) => ({
        place_name, place: "p" + i, call: "c" + i, train: "r", train_number: "2231", stops: true,
      }));
      const driver = (id, name, service_number, state = null, stop = null) => ({
        driver: { id, name, initials: name.slice(0, 2), level: "medium", state },
        service_number, me: id === "a",
        checkin: stop === null ? null : { ...rows[stop], model_time: "05:02", fading: false },
      });
      const presence = [
        driver("a", "Kim", "20", null, 1),
        driver("b", "Olle", "19", null, 2),
        driver("c", "Sara", null, "pause"),
        driver("d", "Jon", "32", "waiting_start"),
        driver("e", "Anna", "21"),
      ];
      const services = { kind: "duty", services: ["05:00","05:32","05:36","05:51","05:42"].map((time, i) => ({
        ...me.service, number: String(i + 30), taken: i === 2, done: i === 1, start: { time },
      })) };
      document.documentElement.dataset.tema = "morkt";
      lok.clock.accept(clock);
      lok.clock.seconds = () => clock.seconds;
      lok.state = { ...lok.state, phase:"app", meetName:"Höstträffen", me, services, presence, presenceServices:services,
        korplan: { service: me.service.service, number:"20", clock, settings:{}, rows } };
      lok.navigate("forare", true);
    });
    await page.locator(".lok-langs").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const shot = async name => {
      if (!process.env.PROV_BILDER) return;
      mkdirSync(process.env.PROV_BILDER, {recursive:true});
      await page.screenshot({path:join(process.env.PROV_BILDER, name + "-" + width + ".png"), fullPage:true});
    };
    const section = name => page.locator("section").filter({has:page.getByRole("heading", {name,exact:true})});
    const away = section("Inte på banan");
    const online = section("På banan");
    await shot("fem");
    console.log(width, await online.innerText(), await away.innerText(), await page.locator(".lok-lankar").innerText());
    assert.match(await away.innerText(), /Jon/);
    assert.match(await away.innerText(), /Inväntar start · tjänst 32/);
    assert.match(await away.innerText(), /Paus/);
    assert.match(await online.innerText(), /Anna/);
    assert.doesNotMatch(await online.innerText(), /Jon/);
    const freeLink = page.locator(".lok-lankar");
    assert.match(await freeLink.innerText(), /nästa börjar 05:42/);
    const checkIn = page.locator(".lok-knapp.incheckning");
    const bottom = await page.locator(".tm-bottenmeny").evaluate(el => el.getBoundingClientRect().top);
    assert.ok(await checkIn.evaluate((el, top) => el.getBoundingClientRect().bottom <= top, bottom),
      "I provet med fem förare ska hela incheckningen synas ovanför menyn.");
    const marker = page.locator(".lok-forartag");
    const onLine = () => page.evaluate(() => {
      const { lok } = window;
      lok.state.me.settings.reality = true;
      lok.state.korplan.settings.reality = true;
      lok.state.korplan.position = { state: "on_the_way", train: "r", train_number: "2231", from_place: "p1", to_place: "p2" };
      lok.state.presence[0].checkin.model_time = "05:23";
      lok.setLanguage("sv");
    });
    await onLine();
    await marker.waitFor();
    assert.equal(await marker.locator(".lok-tagmarke").count(), 1);
    assert.match(await marker.innerText(), /Tåg 2231 på linjen mot Charlottendal/);
    const where = page.locator(".lok-langs li");
    assert.match(await where.nth(1).innerText(), /Gårdsjö.*05:23/s);
    assert.doesNotMatch(await where.nth(2).innerText(), /05:23/);
    await shot("linjen");
    assert.ok(await checkIn.evaluate((el, top) => el.getBoundingClientRect().bottom <= top, bottom),
      "Även med tågets läge ska incheckningen synas ovanför menyn.");
    await page.evaluate(() => { window.lok.state.planUnavailable = true; window.lok.setLanguage("sv"); });
    await marker.waitFor({ state:"detached" });
    assert.match(await where.nth(1).innerText(), /05:23/);
    await page.evaluate(() => {
      const { lok } = window;
      lok.state.planUnavailable = false;
      lok.state.korplan.position = { state: "at", train: "r", train_number: "2231", place: "p2" };
      lok.setLanguage("en");
    });
    await where.nth(2).getByText("Train 2231 stands at Charlottendal").waitFor();
    assert.equal(await marker.locator(".lok-tagmarke").count(), 0);
    assert.equal(await where.nth(2).locator(":scope > .lok-tagmarke").count(), 1);
    assert.match(await where.nth(1).innerText(), /05:23/);
    await shot("arrival");
    await page.evaluate(() => {
      const { lok } = window;
      lok.state.me.settings.reality = false;
      lok.setLanguage("sv");
    });
    await marker.waitFor({ state: "detached" });
    await freeLink.getByRole("button").focus();
    await page.keyboard.press("Tab");
    assert.ok(await checkIn.evaluate(el => el === document.activeElement));
    const move = seconds => page.evaluate(seconds => {
      window.lok.clock.seconds = () => seconds;
      window.lok.setLanguage("sv");
    }, seconds);
    await move(5 * 3600 + 42 * 60 + 1);
    await freeLink.getByText(/nästa börjar 05:51/).waitFor();
    await move(6 * 3600);
    await freeLink.getByText("Lediga tjänster", { exact:true }).waitFor();
    await move(19600);
    await freeLink.getByText(/nästa börjar 05:42/).waitFor();
    assert.equal(await page.locator(".lok-forare-pill").count(), 2);
    const changeMode = async state => page.evaluate(state => {
      const { lok } = window;
      const jon = lok.state.presence[3];
      jon.checkin = { ...lok.state.presence[1].checkin, model_time: "05:09" };
      jon.driver.state = state;
      lok.setLanguage("sv");
    }, state);
    for (const [mode, label] of [["pause", "Paus"], ["waiting_start", "Inväntar start"]]) {
      await changeMode(mode);
      await away.getByText(label + " · tjänst 32", {exact:true}).waitFor();
      assert.doesNotMatch(await away.innerText(), /05:09/);
      assert.equal(await page.locator(".lok-forare-pill").count(), 2);
      assert.equal(await page.getByText("Jon", {exact:true}).count(), 1);
    }
    await changeMode(null);
    await page.locator(".lok-forare-pill").getByText("Jon", {exact:true}).waitFor();
    assert.equal(await page.locator(".lok-forare-pill").count(), 3);
    assert.doesNotMatch(await away.innerText(), /Jon/);
    await page.evaluate(() => {
      const { lok } = window;
      lok.state.presence[1].driver.name = "HellsingJohanssonAndersson";
      lok.state.presence[2].driver.name = "ÅkerbergSvenssonJohanssonLarsson";
      lok.state.korplan.rows[2].place_name = "Charlottendals godsbangård";
      lok.setLanguage("sv");
    });
    await page.getByText("HellsingJohanssonAndersson").waitFor();
    await shot("lang");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await page.locator(".lok-forare-pill, .lok-forare-rad, .lok-langs li").evaluateAll(
      items => items.every(node => node.scrollWidth <= node.clientWidth + 1)), true);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
