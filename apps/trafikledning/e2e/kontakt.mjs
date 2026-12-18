// Real participant page and Hub header with a controlled Drift clock.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { contactNotice } from "./resa-fel.mjs";

const pkg = JSON.parse(await readFile("contracts/examples/provbanan.meet.json", "utf8"));
const server = await createServer({ configFile: false, root: "apps/trafikledning", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
let step = "Starta webbläsaren";
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const [width, locale, colorScheme] of [
    [320, "sv-SE", "dark"], [390, "en-GB", "light"],
    [1280, "sv-SE", "light"], [1440, "sv-SE", "light"], [1920, "sv-SE", "dark"],
  ]) {
    step = width + " px";
    const page = await browser.newPage({ viewport: { width, height: 844 }, locale, colorScheme });
    page.setDefaultTimeout(5000);
    const en = locale === "en-GB";
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const time = new Date("2026-12-13T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    let mode = "ok", minute = 32, release, sent = 0, pictureGate;
    const held = new Promise(resolve => { release = resolve; });
    const path = "/api/drift/1/now";
    await page.route("**/api/**", async route => {
      if (route.request().method() !== "GET") sent++;
      const url = new URL(route.request().url()).pathname;
      if (url === "/api/hub") return route.fulfill({ json: { set_up: true, name: "Hubben", logged_in: false, admin: false, id_login: true } });
      if (url === "/api/deltagare") return route.fulfill({ json: { full: false, logged_in: false, wifi: null, link: null } });
      if (url === "/api/drift/1/package") return route.fulfill({ json: pkg });
      if (url !== path) return route.fulfill({ status: 404, json: {} });
      if (pictureGate) await pictureGate;
      if (mode === "fail") return route.fulfill({ status: 503, json: {} });
      if (mode === "empty") return route.fulfill({ status: 404, json: {} });
      if (mode === "broken") return route.fulfill({ contentType: "application/json", body: "{" });
      const snapshot = {
        meet_id: pkg.meet.id, name: "Grimslöv", version: 1, traffic_day: "sat", game_day: 2,
        leader: mode === "quiet" ? { hub_name: "Pi:n hemma", heard: time.toISOString(), silent: 45 } : null,
        clock: { time: "14:" + minute, seconds: 14 * 3600 + minute * 60, speed: 4, running: mode !== "pause", game_day: 2 },
        places: [], changes: [], legs: [], clearances: [],
      };
      if (mode === "hold") await held;
      return route.fulfill({ json: snapshot });
    });
    const tick = async (ms = 2500) => {
      const response = page.waitForResponse(r => r.url().endsWith(path));
      await page.clock.fastForward(ms);
      await (await response).finished();
    };
    const show = text => page.locator(".deltagare-live").filter({ hasText: text }).waitFor();
    const clocks = () => page.locator("#clock b,.stor-klocka").allTextContents();
    const openLogin = async (field = "pin") => {
      const link = page.locator("header .loggain");
      await link.focus();
      await page.keyboard.press("Enter");
      const input = page.locator("#deltagare-" + field);
      await input.waitFor();
      assert.ok(await input.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el === document.activeElement && box.top >= 0 && box.bottom <= innerHeight;
      }), "Logga in ska ge det aktuella fältet fokus i bild");
      assert.equal(sent, 0);
    };
    // Both routes must mount the full participant page, including its outer
    // layout. The isolated participant fixture supplies <main> itself.
    for (const route of ["", "deltagare"]) {
      await page.goto(server.resolvedUrls.local[0] + route);
      const line = page.locator(".bana-svep");
      await line.waitFor();
      assert.equal(await page.locator("main.deltagare").count(), 1);
      const [visible, total] = await line.evaluate(el => [el.clientWidth, el.scrollWidth]);
      if (width >= 1280) {
        assert.equal(visible, total, "Hela Provbanan ska rymmas på datorn");
        assert.equal(await page.locator(".bana-tips").isVisible(), false);
        const events = await page.locator(".deltagare-handelser").boundingBox();
        const login = await page.locator(".deltagare-anslut").boundingBox();
        assert.ok(events.x < login.x && Math.abs(events.y - login.y) < 1,
          "Nästa händelser och Logga in ska stå bredvid varandra");
      } else {
        assert.ok(visible < total, "På telefonen ska banan gå att svepa");
        await page.locator(".bana-hoger button").first().waitFor();
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await page.locator("#dela-traffen, #anslut-box, #snabb-anslut").count(), 0);
      // #892. Same page and existing login choices, even on a second visit.
      const here = page.url();
      assert.equal(await page.locator("#deltagare-login").count(), 0);
      assert.equal(await page.locator("header .loggain").innerText(), en ? "Log in" : "Logga in");
      assert.equal(await page.locator("#gear").getAttribute("aria-label"), en ? "Settings" : "Inställningar");
      assert.equal(await page.locator("html").getAttribute("lang"), en ? "en" : "sv");
      await openLogin();
      const login = new URL(await page.locator("#id-login").getAttribute("href"), here);
      assert.equal(login.searchParams.get("lang"), en ? "en" : "sv");
      assert.equal(login.searchParams.get("next"), new URL(here).pathname);
      await page.locator("#deltagare-kodval").click();
      await openLogin("code");
      assert.equal(await page.locator("#deltagare-login").count(), 1);
      assert.equal(page.url(), here);
    }
    await show("Live");
    await page.locator(".stor-klocka").waitFor();
    assert.deepEqual(await clocks(), ["14:32", "14:32"]);
    // #900. The phone still gets answers, but the hub no longer hears the leader.
    mode = "quiet";
    await tick();
    const quiet = en ? "No traffic updates" : "Trafiken uppdateras inte";
    const stale = en ? "Reconnecting" : "Återansluter";
    await show(quiet);
    // A 31 s jump makes the last read older than the silence limit. Hold the
    // new picture until both clocks show that loss of contact. Finishing an
    // HTTP response alone does not mean React has shown its contents yet.
    let resume;
    pictureGate = new Promise(resolve => { resume = resolve; });
    try {
      await page.clock.fastForward(31000);
      await show(stale);
      assert.equal(await page.locator("#clock").getAttribute("title"), stale);
      assert.deepEqual(await clocks(), ["14:32", "14:32"]);
    } finally {
      resume();
      pictureGate = null;
    }
    await show(quiet);
    assert.equal(await page.locator("#clock").getAttribute("title"), en ? "Last known time" : "Senast kända tid");
    assert.equal(await page.locator(".deltagare-live .prick, #clock.gar").count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /Pi:n hemma|Live/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(await clocks(), ["14:32", "14:32"]);
    mode = "fail";
    await tick(31000);
    console.log(width, "Efter avbrott", await page.locator(".deltagare-live").innerText(), await clocks());
    await show(stale);
    assert.equal(await page.locator("#clock").getAttribute("title"), stale);
    await page.getByText(en ? /Last confirmed time/ : /Senast bekräftad tid/).waitFor();
    assert.deepEqual(await clocks(), ["14:32", "14:32"]);
    assert.equal(await page.locator("#clock.gar").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    mode = "ok";
    minute = 40;
    await tick();
    await show("Live");
    assert.deepEqual(await clocks(), ["14:40", "14:40"]);
    mode = "hold";
    await page.clock.fastForward(11000);
    await show(stale);
    assert.deepEqual(await clocks(), ["14:40", "14:40"]);
    mode = "broken";
    await tick();
    await show(stale);
    minute = 48;
    mode = "ok";
    await tick();
    await show("Live");
    release();
    await page.waitForLoadState("networkidle");
    assert.deepEqual(await clocks(), ["14:48", "14:48"]);
    mode = "pause";
    await tick();
    await page.locator(".deltagare-klocka").getByText(en ? /Stopped/ : /Står still/).waitFor();
    await show("Live");
    assert.equal(await page.locator("#clock.avbrott, #clock.gar").count(), 0);
    mode = "empty";
    await tick();
    await page.locator("#deltagare-ingen").waitFor();
    await openLogin();
    assert.equal(await page.locator(".deltagare-live .prick, .stor-klocka").count(), 0);
    mode = "fail";
    await tick();
    await show(stale);
    assert.equal(await page.locator("#deltagare-ingen").count(), 0);
    if (en) {
      await page.locator("#gear").click();
      await page.locator("main.installningssida").waitFor();
      assert.equal(await page.locator("html").getAttribute("lang"), "sv");
    }
    if (width === 320) {
      mode = "ok";
      for (const route of ["", "deltagare"]) {
        // The visitor may choose the field before Drift's first picture.
        // Only the choice survives the change of meet, never what was typed.
        let start;
        pictureGate = new Promise(resolve => { start = resolve; });
        const url = server.resolvedUrls.local[0] + route;
        await page.goto(url);
        await page.locator("#deltagare-logga-in").waitFor();
        await openLogin();
        await page.locator("#deltagare-kodval").click();
        const code = page.locator("#deltagare-code");
        await code.fill("test");
        assert.equal(await page.locator(".bana-svep").count(), 0);
        start();
        pictureGate = null;
        await page.locator(".bana-svep").waitFor();
        assert.equal(await code.inputValue(), "");
        assert.ok(await code.evaluate(el => el === document.activeElement));
        // Opening a direct link on the same page used to need a reload.
        await page.goto(url + "#deltagare-login");
        await page.locator("#deltagare-code:focus").waitFor();
        await page.goto(url);
        await page.locator(".bana-svep").waitFor();
        await page.goto(url + "#deltagare-login");
        await page.locator("#deltagare-pin:focus").waitFor();
        assert.equal(sent, 0);
      }
      for (const from of ["klienter", "logg", "forare", ""]) {
        await page.goto(server.resolvedUrls.local[0] + "drift/" + from);
        const login = page.locator(from ? 'main a[href="/#deltagare-login"]' : "header .loggain");
        await login.click();
        await page.locator(".bana-svep").waitFor();
        assert.equal(new URL(page.url()).hash, "#deltagare-login");
        assert.ok(await page.locator("#deltagare-pin").evaluate(el => {
          const box = el.getBoundingClientRect();
          return el === document.activeElement && box.top >= 0 && box.bottom <= innerHeight;
        }), "Från " + from + " ska det gå att skriva direkt");
        assert.equal(sent, 0);
      }
    }
    assert.deepEqual(errors, []);
    console.log(width, "Avbrott, återkomst, tystnad, trasigt svar, sen bild och tomt läge OK");
    await page.close();
  }
  step = "Två fönster";
  await participantWindows();
} catch (error) {
  if (process.env.GITHUB_ACTIONS === "true") console.error(contactNotice(step, error));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

// DELT-05 and DELT-20. Same browser, two windows. A changed login must
// close an open sheet before the new access arrives, even when the response takes time.
async function participantWindows() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "sv-SE" });
  context.setDefaultTimeout(5500);
  const page = await context.newPage();
  const other = await context.newPage();
  const errors = [];
  for (const tab of [page, other]) tab.on("pageerror", e => errors.push(e.message));
  let loggedIn = true, hold, changes = 0;
  let logout, finishLogout, earlyReads = 0;
  const url = server.resolvedUrls.local[0] + "deltagare";
  await context.route("**/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST") {
      if (path === "/api/hub/logout") {
        await logout;
        loggedIn = false;
      }
      else if (path === "/api/hub/login") loggedIn = true;
      else return route.fulfill({ status: 404, json: {} });
      changes++;
      return route.fulfill({ json: {} });
    }
    const here = req.frame().page() === page;
    if (path === "/api/hub" || path === "/api/deltagare") {
      if (!here && logout) earlyReads++;
      const json = path === "/api/hub"
        ? { set_up: true, name: "Hubben", logged_in: loggedIn, admin: false }
        : { full: loggedIn, logged_in: loggedIn, wifi: null, link: null };
      if (here && hold) await hold;
      return route.fulfill({ json });
    }
    if (path === "/api/drift/1/now") return route.fulfill({ json: {
      meet_id: pkg.meet.id, name: "Provbanan", version: 1, traffic_day: "mon", game_day: 1,
      clock: { time: "06:05", seconds: 6 * 3600 + 300, speed: 4, running: false, game_day: 1 },
      places: [], changes: [], legs: [], clearances: [],
    } });
    if (path === "/api/drift/1/package") {
      if (here && hold) await hold;
      return route.fulfill({ json: pkg });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await Promise.all([page.goto(url), other.goto(url)]);
  await page.locator(".bana-svep").waitFor();
  const sheet = page.locator("dialog.blad[open]");
  const share = page.locator("#dela-traffen");
  await share.click();
  await sheet.waitFor();
  let release;
  hold = new Promise(resolve => { release = resolve; });
  logout = new Promise(resolve => { finishLogout = resolve; });
  const leaving = other.waitForRequest("**/api/hub/logout");
  await other.locator("#logout").click();
  await leaving;
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await other.locator(".deltagare-anslut [role=status]").waitFor();
  assert.equal(await other.locator("#logout, #dela-traffen, #anslut-box").count(), 0);
  assert.equal(earlyReads, 0);
  logout = null;
  finishLogout();
  await other.locator("header .loggain").waitFor();
  try {
    await sheet.waitFor({ state: "detached" });
    assert.equal(await page.locator("#dela-traffen, #anslut-box, #logout").count(), 0);
    assert.ok(await page.locator(".bana-svep").isVisible(), "Den publika banan ska ligga kvar.");
  } finally {
    hold = null;
    release();
  }
  await page.locator("#bara-trafiken").waitFor();
  await other.locator("#bara-trafiken").waitFor();
  await other.locator("header .loggain").click();
  await other.locator("#deltagare-pin").fill(String(randomInt(100000, 1000000)));
  await other.locator("#deltagare-pin").press("Enter");
  await other.locator("#logout").waitFor();
  await share.waitFor();
  await page.locator("#logout").waitFor();
  assert.equal(await sheet.count(), 0);
  // A restored tab also rechecks its session without a login broadcast.
  await share.click();
  await sheet.waitFor();
  loggedIn = false;
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await sheet.waitFor({ state: "detached" });
  await page.locator("header .loggain").waitFor();
  await page.locator("#bara-trafiken").waitFor();
  assert.equal(await share.count(), 0);
  loggedIn = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator("#logout").waitFor();
  await share.waitFor();
  assert.equal(await sheet.count(), 0);
  assert.equal(changes, 2);
  assert.deepEqual(errors, []);
  console.log("Deltagarna i två fönster följer utloggning och nästa inloggning.");
  await context.close();
}
