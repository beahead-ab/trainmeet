import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const plan = JSON.parse(readFileSync("contracts/examples/provbanan.meet.json", "utf8"));
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
const inside = { full: true, logged_in: true, wifi: { name: "Provnät", open: false, password: "provkod-fiktiv" }, link: null };
const outside = { full: false, logged_in: false, wifi: null, link: null };
const shots = process.env.PROV_BILDER;
if (shots) mkdirSync(shots, { recursive: true });
await server.listen();
let browser, screenWidth;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 320, 1440]) {
    screenWidth = width;
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: 844 }, colorScheme: width === 320 ? "dark" : "light" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", e => { if (e.text().includes("ResizeObserver loop")) errors.push(e.text()); });
    const shot = async (name) => {
      if (shots) await page.screenshot({ path: join(shots, name + "-" + width + ".png"), fullPage: true });
    };
    let participant = inside, current = "grimslov";
    let revision;
    let block, delay, missing = false, firstPlace = "Slättby";
    const writes = [];
    await page.route("**/api/**", async route => {
      const req = route.request();
      if (req.method() !== "GET") writes.push(req.method());
      const path = new URL(req.url()).pathname;
      if (path === "/api/deltagare") {
        const answer = participant;
        if (block) await block.promise;
        return answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 503, json: { detail: "Offline" } });
      }
      if (path === "/api/drift/1/drivers/map") {
        if (!participant?.full) return route.fulfill({ status: 403, json: { detail: "No access" } });
        const icons = [
          { place: "nby", initials: "IA", fading: false, photo: null },
          ...["BP", "EK", "LS"].map(initials => ({ place: "lvh", initials, fading: false, photo: null })),
        ];
        return route.fulfill({ json: { revision: "revision-1", icons } });
      }
      if (path === "/api/drift/1/package") {
        const meet = current;
        const names = meet === "grimslov" ? ["Östby", "Fy Syd", "Torp", "Mellby"] : [firstPlace, "Smalspårsjärnvägens Västra", "Furö", "Mellanå", "Sjövik"];
        if (missing) return route.fulfill({ status: 503, json: { detail: "Offline" } });
        if (delay) await delay.promise;
        const places = plan.places.filter(p => meet !== "grimslov" || p.id !== "sjv").map((p, i) => ({ ...p, name: names[i] ?? p.name }));
        const sections = plan.sections.filter(s => meet !== "grimslov" || s.place_b !== "sjv");
        const trains = meet === "grimslov" ? [] : meet === "natt" ? [{
          ...plan.trains[0],
          calls: plan.trains[0].calls.map((c, i) => i === 0 ? { ...c, departure: "23:45" } :
            { ...c, day_offset: 1, arrival: "00:" + (10 * i), departure: i === 4 ? null : "00:" + (10 * i + 2) }),
        }] : plan.trains;
        const headers = revision ? { "X-TrainMeet-Revision": revision } : {};
        return route.fulfill({ headers, json: { ...plan, meet: { ...plan.meet, id: meet }, places, sections, trains } });
      }
      if (path.endsWith(".svg")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><text x="30" y="90">PROV</text></svg>' });
      errors.push(path);
      return route.abort();
    });
    const text = () => page.locator("body").innerText();
    const sheet = page.locator("dialog[open]");
    const connect = page.locator("#anslut-box");
    const share = page.locator("#dela-traffen");
    const publicOnly = page.locator("#bara-trafiken");
    const accessNotice = page.locator(".deltagare-anslut");
    const checkAccessFocus = async () => {
      assert.ok(await accessNotice.evaluate(el => el === document.activeElement),
        "Fokus ska följa beskedet när knappen som öppnade rutan försvinner");
      assert.equal(await accessNotice.getAttribute("aria-labelledby"), "bara-trafiken");
      assert.ok(await publicOnly.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      }), "Beskedet ska gå att läsa utan att leta på sidan");
    };
    await page.clock.install();
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/deltagare.html");
    // The initial Vite transform is separate from the page responding to a user.
    page.setDefaultTimeout(5000);
    await page.locator(".deltagare-bana").waitFor();
    await connect.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const checkin = page.locator('.bana-svep [data-station="nby"] .forarikoner');
    await checkin.waitFor();
    assert.equal(await checkin.locator("text").textContent(), "IA");
    const halt = page.locator(".bana-svep .hallplats .forarikoner");
    assert.deepEqual(await halt.locator("text").allTextContents(), ["BP", "+2"]);
    assert.ok(await halt.evaluate(group => {
      const area = group.getBoundingClientRect();
      return [...group.ownerSVGElement.querySelectorAll(".falt, .hallplats > text, .plats-namn")].every(el => {
        const r = el.getBoundingClientRect();
        return r.right <= area.left || r.left >= area.right || r.bottom <= area.top || r.top >= area.bottom;
      });
    }), "Ikonerna vid Furö ska lämna namn och tågfält fria");
    await shot("deltagare");
    const shortcut = page.locator("#snabb-anslut");
    const events = page.locator("#visa-handelser");
    const extra = page.locator("#fler-handelser");
    const rows = page.locator(".handelser li:visible");
    if (width === 390) {
      // S8. The phone can leave the meet network without any browser event.
      // None of the three entry points may briefly reuse the previous answer.
      const logOut = { ...inside, logged_in: false };
      participant = logOut;
      const firstCheck = page.waitForResponse("**/api/deltagare");
      await page.clock.fastForward(31000);
      await firstCheck;
      for (const control of [shortcut, share, connect]) {
        // Offline can arrive after Tab but before Enter. Only move focus if
        // the control that had it disappeared.
        await control.focus();
        await page.evaluate(() => window.dispatchEvent(new Event("offline")));
        await publicOnly.waitFor();
        await checkAccessFocus();
        assert.equal(await sheet.count(), 0);
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await checkin.waitFor();
        participant = outside;
        block = Promise.withResolvers();
        await control.press("Enter");
        await sheet.waitFor();
        assert.equal(await sheet.locator(".qr-par, #anslut-wifi, img, a").count(), 0, "Inga gamla koder medan Hubben svarar");
        assert.doesNotMatch(await text(), /provkod-fiktiv/);
        await sheet.getByRole("status").waitFor();
        assert.equal(await checkin.count(), 0);
        block.resolve();
        block = null;
        await publicOnly.waitFor();
        assert.equal(await sheet.count(), 0);
        await checkAccessFocus();
        await page.keyboard.press("Tab");
        assert.ok(await page.locator("#deltagare-logga-in").evaluate(el => el === document.activeElement));
        participant = logOut;
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await checkin.waitFor();
        assert.ok(await page.locator("#deltagare-logga-in").evaluate(el => el === document.activeElement),
          "Ett nytt nätbesked får inte flytta fokus från Logga in");
      }

      // The sticky header can cover a focused card in landscape at 200%.
      await page.setViewportSize({ width: 568, height: 320 });
      await page.evaluate(() => {
        const header = document.createElement("header");
        header.className = "tm-sidhuvud hubbhuvud";
        header.style.height = "80px";
        document.body.prepend(header);
        document.documentElement.style.fontSize = "200%";
        document.body.style.fontSize = "30px";
      });
      await share.focus();
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await publicOnly.waitFor();
      assert.ok(await accessNotice.evaluate(el => {
        const header = document.querySelector(".tm-sidhuvud").getBoundingClientRect();
        return el === document.activeElement && el.getBoundingClientRect().top > header.bottom;
      }), "Sidhuvudet får inte täcka början på avbrottsbeskedet");
      const logIn = page.locator("#deltagare-logga-in");
      const checkLoginVisible = () => logIn.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const header = document.querySelector(".tm-sidhuvud").getBoundingClientRect();
        return el === document.activeElement && rect.top >= header.bottom + 5 && rect.bottom <= window.innerHeight - 5;
      });
      const stale = async lost => {
        await page.evaluate(bad => window.visa("grimslov", true, "sv", 1, undefined, "a", bad ? "stale" : "ready"), lost);
        await page.locator(`.deltagare-live[data-waiting="${lost}"]`).waitFor();
      };
      await page.keyboard.press("Tab");
      assert.ok(await checkLoginVisible(), "Tab ska fortsätta till en synlig inloggning");
      await stale(true);
      assert.ok(await checkLoginVisible(), "Knappen får inte döljas när klockan förlorar kontakten");
      await stale(false);
      assert.ok(await checkLoginVisible(), "Knappen ska vara kvar i bild när trafiken blir aktuell igen");
      await page.evaluate(() => window.scrollTo(0, 0));
      await stale(true);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "Låt den som rullat tillbaka till början stanna där");
      await stale(false);

      // Rotate after losing access, with the line still in flight. The login
      // keeps keyboard focus even when a late map pushes it below the screen.
      await page.setViewportSize({ width, height: 844 });
      delay = Promise.withResolvers();
      const requested = page.waitForRequest("**/api/drift/1/package");
      await page.evaluate(() => window.visa("grimslov", true, "sv", 1, undefined, "b"));
      await requested;
      const line = page.locator(".deltagare-bana");
      await line.waitFor({ state: "detached" });
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await share.focus();
      participant = outside;
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await publicOnly.waitFor();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(() => {
        const top = document.getElementById("bara-trafiken")?.getBoundingClientRect().top;
        const header = document.querySelector(".tm-sidhuvud").getBoundingClientRect();
        return document.activeElement.matches(".deltagare-anslut") && top >= header.bottom && top < innerHeight;
      });
      await page.keyboard.press("Tab");
      assert.ok(await checkLoginVisible(), "Logga in ska synas efter vridningen");
      participant = logOut;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await share.waitFor();
      delay.resolve();
      delay = null;
      await line.waitFor();
      await checkin.waitFor();
      assert.ok(await checkLoginVisible(), "Kartan får inte skjuta Logga in utanför skärmen");
      await page.evaluate(() => window.visa());
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await publicOnly.waitFor();
      await page.setViewportSize({ width: 568, height: 320 });

      // Some engines leave a partly visible button where it is on Tab.
      // Reproduce that without relying on the browser's own focus scrolling.
      const showTopEdge = async () => {
        await accessNotice.evaluate(el => el.focus({ preventScroll: true }));
        return logIn.evaluate(el => {
          window.scrollBy(0, el.getBoundingClientRect().top + 12 - window.innerHeight);
          const rect = el.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + 6, cut: rect.bottom > window.innerHeight };
        });
      };
      assert.ok((await showTopEdge()).cut, "Provet börjar med bara överkanten av Logga in i bild");
      await logIn.evaluate(el => el.focus({ preventScroll: true }));
      assert.ok(await checkLoginVisible(), "Hela knappen ska synas även när webbläsaren inte rullar själv");
      // A pointer press on the same visible edge must stay over the button.
      const point = await showTopEdge();
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      assert.ok(await logIn.evaluate((el, p) => el === document.elementFromPoint(p.x, p.y), point),
        "Logga in får inte flytta sig mitt i ett tryck");
      await page.mouse.move(0, 0);
      await page.mouse.up();
      await page.evaluate(() => {
        document.querySelector(".tm-sidhuvud").remove();
        document.documentElement.style.removeProperty("font-size");
        document.body.style.removeProperty("font-size");
        window.dispatchEvent(new Event("online"));
      });
      await page.setViewportSize({ width, height: 844 });
      await checkin.waitFor();

      await events.focus();
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await publicOnly.waitFor();
      assert.ok(await events.evaluate(el => el === document.activeElement));
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      // Escape during a pending check must not open the sheet on a late answer.
      await checkin.waitFor();
      block = Promise.withResolvers();
      await share.press("Enter");
      await sheet.getByRole("status").waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      block.resolve();
      block = null;
      await checkin.waitFor();
      assert.equal(await sheet.count(), 0);

      participant = { ...logOut, wifi: { ...inside.wifi, password: "bytt-provkod" } };
      await connect.press("Enter");
      await sheet.getByText(/bytt-provkod/).waitFor();
      assert.doesNotMatch(await text(), /provkod-fiktiv/);
      await page.keyboard.press("Escape");
      participant = inside;
      await checkin.waitFor();

      // LF29. The check-in still arrives even if its first photo response is lost.
      const photo = "/api/drift/1/drivers/map/photo/" + "ab".repeat(32);
      const path = "**/api/drift/1/drivers/map";
      const repl = "**" + photo;
      const reads = [];
      await page.route(path, route => {
        reads.push("map");
        return route.fulfill({ json: { revision: "revision-1", icons: [{ place: "nby", initials: "IA", fading: false, photo }] } });
      });
      await page.route(repl, route => {
        const failed = !reads.includes("photo");
        reads.push("photo");
        return failed ? route.fulfill({ status: 503 }) : route.fulfill({ path: "apps/trafikledning/public/favicon.svg" });
      });
      const advance = async url => {
        const reply = page.waitForResponse(url);
        await page.clock.fastForward(5100);
        return (await reply).status();
      };
      assert.equal(await advance(repl), 503);
      await checkin.locator("image").waitFor({ state: "detached" });
      assert.equal(await checkin.locator("text").textContent(), "IA");
      assert.equal(await advance(repl), 200);
      await checkin.locator("image").waitFor({ state: "attached" });
      assert.equal(await advance(path), 200);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(reads, ["map", "photo", "map", "photo", "map"]);
      // A stalled image must not consume every future attempt. Authorise a
      // new photo through the next map, never from a cached list.
      const other = photo.replace(/(ab)+$/, "cd".repeat(32));
      let pictures = 0;
      const image = "**" + other + "*";
      await page.unroute(repl);
      await page.unroute(path);
      await page.route(path, route => route.fulfill({ json: { revision: "revision-1",
        icons: [{ place: "nby", initials: "IA", fading: false, photo: other }] } }));
      await page.route(image, route => {
        if (++pictures === 1) return;
        return route.fulfill({ path: "apps/trafikledning/public/favicon.svg" });
      });
      const first = page.waitForRequest(image);
      await advance(path);
      await first;
      await page.clock.fastForward(4100);
      await checkin.locator("image").waitFor({ state: "detached" });
      assert.equal(await checkin.locator("text").textContent(), "IA");
      assert.equal(pictures, 1);
      assert.equal(await advance(image), 200);
      assert.equal(pictures, 2);
      await advance(path);
      assert.equal(pictures, 2);
      await page.unroute(image);
      await page.unroute(path);
    }
    await page.evaluate(() => window.events(8, "sv"));
    await page.locator(".handelser").getByText("123", { exact: true }).waitFor({ state: "attached" });
    if (width <= 390) {
      assert.ok(await shortcut.isVisible() && await events.isVisible(), "Genvägar saknas i telefonen");
      for (const action of [shortcut, events, share]) {
        assert.ok(await action.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
      }
      await shortcut.press("Enter");
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await shortcut.evaluate(el => el === document.activeElement));
      await events.click();
      assert.ok(await page.locator("#deltagare-handelser").evaluate(el =>
        el === document.activeElement && el.getBoundingClientRect().top > 0 && el.getBoundingClientRect().bottom < innerHeight));
      assert.equal(await rows.count(), 2);
      await extra.click();
      assert.equal(await rows.count(), 8);
      await extra.press("Enter");
      assert.equal(await rows.count(), 2);
      await page.evaluate(() => window.events(8, "en"));
      await page.getByText("Show all 8", { exact: true }).waitFor();
      if (width === 320) {
        await page.setViewportSize({ width, height: 568 });
        // Reproduce a browser leaving the bottom edge outside the viewport.
        const clip = async () => {
          await events.press("Tab");
          return connect.evaluate(el => {
            window.scrollBy(0, el.getBoundingClientRect().top + 20 - innerHeight);
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + 10, cut: r.top < innerHeight && r.bottom > innerHeight };
          });
        };
        assert.ok((await clip()).cut);
        await connect.evaluate(el => el.focus({ preventScroll: true }));
        assert.ok(await connect.evaluate(el => el === document.activeElement && el.getBoundingClientRect().bottom <= innerHeight - 5),
          "Hela Anslut och markeringen ska synas efter tangentbordsfokus");
        const point = await clip();
        assert.ok(point.cut);
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        assert.ok(await connect.evaluate((el, p) => el === document.elementFromPoint(p.x, p.y), point),
          "Anslut ska ligga still under ett pågående tryck");
        await page.mouse.move(0, 0);
        await page.mouse.up();
        await page.setViewportSize({ width, height: 844 });
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    } else {
      assert.equal(await rows.count(), 8);
      assert.ok(!await extra.isVisible() && !await shortcut.isVisible());
    }
    await page.evaluate(() => window.visa());
    await extra.waitFor({ state: "detached" });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await fits());
    const pan = page.locator(".bana-svep");
    const spokenMap = async () => {
      // The arrows and the station names alone don't identify a train's direction.
      const label = await pan.locator(".banoversikt").getAttribute("aria-label");
      const session = await page.context().newCDPSession(page);
      try {
        const { nodes } = await session.send("Accessibility.getFullAXTree");
        const image = nodes.find(n => !n.ignored && n.role?.value === "image" && n.name?.value === label);
        assert.ok(image?.description?.value, "Banöversikten saknar textbeskrivning");
        return { label, text: image.description.value };
      } finally {
        await session.detach();
      }
    };
    // Two fields in each direction. No field may run under a station or the halt mark.
    const divided = pan.locator(".strecka").filter({ has: page.locator(".hallplats") });
    const tracks = divided.locator("polyline.spar.dubbel");
    await tracks.first().waitFor({ state: "attached" });
    assert.equal(await tracks.count(), 2);
    const clearance = await divided.evaluate(section => {
      const mark = section.querySelector(".hallplats line").getBoundingClientRect();
      return Math.min(...Array.from(section.querySelectorAll("polyline.spar"), track => {
        const line = track.getBoundingClientRect();
        const [a, b] = Array.from(track.parentElement.querySelectorAll("rect.falt"), rect => rect.getBoundingClientRect());
        return Math.min(a.left - line.left, mark.left - a.right, b.left - mark.right, line.right - b.right);
      }));
    });
    assert.ok(clearance >= 4, `För lite plats vid hållplatsen, marginal ${clearance} px`);
    for (const [minute, index] of [[32, 1], [37, 0]]) {
      await page.evaluate(m => window.visa("grimslov", true, "sv", 1, m), minute);
      const number = divided.locator("polyline.spar.belagd").locator("..").locator("rect.falt").nth(index).locator("..").locator("text.tagnummer");
      await number.waitFor();
      assert.equal(await number.textContent(), "◀ 8042");
      assert.ok(await number.evaluate(text => {
        const field = text.parentElement.querySelector("rect").getBoundingClientRect();
        const label = text.getBoundingClientRect();
        return field.left <= label.left && label.right <= field.right;
      }));
    }
    // #835. Keep the line live, but never the previous run or version.
    const whole = page.getByRole("button", { name: "Hela banan", exact: true });
    if (width > 1000) {
      await whole.press("Enter");
      const line = sheet.locator(".strecka text.tagnummer").filter({ hasText: "8042" });
      const position = () => line.evaluate(el => el.getBoundingClientRect().x);
      await line.waitFor();
      await sheet.getByText("14:37", { exact: true }).waitFor();
      const before = await position();
      await page.evaluate(() => window.visa("grimslov", true, "sv", 1, 32));
      await sheet.getByText("14:32", { exact: true }).waitFor();
      assert.notEqual(await position(), before);
      await sheet.getByRole("button", { name: /Visa tåg 8042/ }).press("Enter");
      const area = sheet.locator(".stor-karta");
      assert.ok(await area.evaluate(el => el === document.activeElement));
      const fit = sheet.getByRole("button", { name: "Visa hela banan" });
      const panned = await area.evaluate(el => {
        el.scrollLeft = el.scrollLeft > 160 ? el.scrollLeft - 140 : el.scrollLeft + 140;
        return [el.scrollLeft, el.clientHeight];
      });
      await fit.focus();
      // The new row for 116 and 8042 takes up space, but must not pull the
      // map back, nor steal keyboard focus from the next button.
      await page.evaluate(() => window.visa("grimslov", true, "sv", 1, 33));
      await sheet.locator(".delade-spar").getByText("116").waitFor();
      await area.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.ok(await area.evaluate(el => el.clientHeight) < panned[1]);
      assert.equal(await area.evaluate(el => el.scrollLeft), panned[0]);
      assert.ok(await fit.evaluate(el => document.activeElement === el));
      await fit.press("Enter");
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      assert.ok(await whole.evaluate(el => el === document.activeElement));
      await whole.click();
      await page.evaluate(() => window.visa("grimslov", true, "sv", 1, 32, "a", "stale"));
      await sheet.getByText(/senast bekräftad/i).waitFor();
      await page.evaluate(() => window.visa("grimslov", true, "sv", 1, 32, "b"));
      await sheet.waitFor({ state: "detached" });
      await whole.press("Enter");
      await page.evaluate(() => window.visa("grimslov", false, "en", 1, 32, "b"));
      await sheet.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Whole layout" }).click();
      await sheet.getByRole("button", { name: /Show train 8042/ }).waitFor();
      assert.equal(await sheet.locator("img, a").count(), 0);
      await page.evaluate(() => window.visa("grimslov", false, "en", 2, 32, "b"));
      await sheet.waitFor({ state: "detached" });
    } else assert.equal(await whole.count(), 0);
    await page.evaluate(() => window.visa());
    await divided.locator("text.tagnummer").waitFor({ state: "detached" });
    const left = page.locator(".bana-vanster button");
    const right = page.locator(".bana-hoger button");
    if (width <= 390) {
      assert.equal(await right.count(), 1, "Namnet på grannen till höger saknas.");
      assert.equal(await left.count(), 0);
      assert.match(await right.innerText(), /Fy Syd/);
      await right.press("Enter");
      await left.waitFor();
      assert.ok(await pan.evaluate(el => document.activeElement === el));
      assert.match(await left.innerText(), /Östby/);
      assert.match(await right.innerText(), /Mellby/);
      await shot("mitt");
      await right.click();
      await right.waitFor({ state: "detached" });
      assert.match(await left.innerText(), /Fy Syd/);
      await pan.evaluate(el => el.scrollLeft = 0);
      await left.waitFor({ state: "detached" });
      await page.setViewportSize({ width: 1040, height: 844 });
      await right.waitFor({ state: "detached" });
      assert.equal(await left.count(), 0);
      assert.equal(await page.locator(".bana-tips").isVisible(), false);
      await page.setViewportSize({ width, height: 844 });
      await right.waitFor();
    }
    const qr = "**/api/deltagare/*.svg*";
    const failed = [];
    if (width === 390) {
      await page.route(qr, route => {
        failed.push(new URL(route.request().url()).pathname);
        return route.fulfill({ status: 503 });
      });
    }
    await share.focus();
    await page.keyboard.press("Enter");
    await sheet.locator(".qr-par").waitFor();
    if (width === 390) {
      await sheet.getByText("Väntar på kod").nth(1).waitFor();
      assert.deepEqual(failed.sort(), ["/api/deltagare/traffen.svg", "/api/deltagare/wifi.svg"]);
      await page.unroute(qr);
      // The next successful access read should restore both codes.
      await page.clock.fastForward(6100);
      await page.waitForFunction(() => {
        const codes = [...document.querySelectorAll(".qr-par img")];
        return codes.length === 2 && codes.every(i => i.naturalWidth > 0);
      });
    }
    assert.equal(await sheet.locator("img").count(), 2);
    const close = sheet.getByRole("button", { name: "Stäng" });
    assert.ok(await close.evaluate(el => el === document.activeElement && el.getBoundingClientRect().top >= 0));
    assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await sheet.locator("img").evaluateAll(images => images.every(img => img.clientWidth >= 180)));
    await shot("dela");
    // A phone on the Pi's HTTP address may have no Clipboard API. Never write to the
    // test machine's clipboard. Only the address can be selected for manual copying.
    const copy = sheet.locator(".lank-rad button");
    const link = sheet.locator("#traff-lank");
    const local = await link.textContent();
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
    await copy.click();
    assert.equal(await page.evaluate(() => getSelection().toString()), local);
    await sheet.getByText(/Länken är markerad/).waitFor();
    assert.equal(await copy.innerText(), "Kopiera");
    assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth));

    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText(value) { window.lank = value; return Promise.resolve(); },
      } });
    });
    await copy.click();
    await sheet.getByRole("button", { name: "Kopierad", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.lank), local);
    // Changing the meet's address must also clear a previous success and any late answer.
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => new Promise(resolve => { window.skrivet = resolve; });
    });
    await copy.click();
    participant = { ...inside, link: "https://annan.invalid/" };
    await page.clock.fastForward(31000);
    await link.filter({ hasText: "annan.invalid" }).waitFor();
    await page.evaluate(() => window.skrivet());
    assert.equal(await copy.innerText(), "Kopiera");
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("Nekad")); });
    await copy.click();
    await sheet.getByText(/Länken är markerad/).waitFor();
    assert.equal(await page.evaluate(() => getSelection().toString()), participant.link);
    participant = inside;
    await page.clock.fastForward(31000);
    await link.filter({ hasText: local }).waitFor();
    await page.evaluate(() => { delete navigator.clipboard; });
    // Close and reopen before the browser delivers its asynchronous close event.
    await page.evaluate(async () => {
      document.querySelector("dialog header button").click();
      await Promise.resolve();
      document.querySelector("#dela-traffen").click();
    });
    await sheet.waitFor();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    assert.ok(await share.evaluate(b => b === document.activeElement));
    await connect.press("Enter");
    await sheet.locator("#anslut-wifi").waitFor();
    assert.match(await text(), /provkod-fiktiv/);
    assert.equal(await sheet.locator("ol > li").count(), 3);
    assert.ok(await close.evaluate(el => el === document.activeElement));
    assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await sheet.locator("a").getAttribute("href"), "/box");
    await sheet.getByRole("button", { name: "Stäng" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.ok(await connect.evaluate(b => b === document.activeElement));
    await connect.click();
    await sheet.locator("#anslut-wifi").waitFor();
    await shot("anslut");
    // A changed login must hide the previous network even if the answer is delayed.
    block = Promise.withResolvers();
    participant = outside;
    const started = page.waitForRequest("**/api/deltagare");
    await page.evaluate(() => window.visa("grimslov", false));
    await started;
    // A public map must not keep even the spoken check-in while the
    // participant request is still in flight (LF28, S8).
    assert.equal(await checkin.count(), 0);
    assert.equal(await halt.count(), 0);
    assert.doesNotMatch(await pan.locator(".banoversikt").getAttribute("aria-label"), /Incheckade förare|Östby · IA/);
    await shot("utloggad");
    assert.ok(!(await text()).includes("provkod-fiktiv"), "Förra nätets uppgifter visas efter utloggning.");
    block.resolve();
    block = null;
    await publicOnly.waitFor();
    assert.equal(await sheet.count(), 0, "Anslut ligger kvar över den publika vyn.");
    assert.equal(await share.count(), 0);
    assert.equal(await shortcut.count(), 0);
    assert.match(await text(), /Östby/);
    // Both permission loss and timeout must close the open sheet, without
    // reopening it after the next successful poll on the meet network.
    participant = { ...inside, logged_in: false };
    await page.clock.fastForward(31000);
    await checkin.waitFor();
    await share.click();
    await sheet.locator(".qr-par").waitFor();
    if (width === 390) {
      // S8. No offline event is required when the phone moves to mobile data.
      // During a delayed recheck neither codes nor the check-in may remain.
      const hidden = async () => {
        await publicOnly.waitFor();
        assert.equal(await page.locator("dialog, .qr-par img, .forarikoner").count(), 0);
        assert.doesNotMatch(await text(), /provkod-fiktiv/);
        assert.ok(await pan.isVisible());
      };
      block = Promise.withResolvers();
      const recheck = page.waitForRequest("**/api/deltagare");
      await page.evaluate(() => navigator.connection.dispatchEvent(new Event("change")));
      await recheck;
      await hidden();
      block.resolve();
      block = null;
      await checkin.waitFor();
      assert.equal(await sheet.count(), 0);

      await connect.click();
      await sheet.locator("#anslut-wifi").waitFor();
      block = Promise.withResolvers();
      const delayed = page.waitForRequest("**/api/deltagare");
      await page.clock.fastForward(6100);
      await delayed;
      // A late interval tick must not supersede the deadline for a hung response.
      await page.clock.fastForward(6500);
      await hidden();
      block.resolve();
      block = null;
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await share.click();
      await sheet.waitFor();
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
      await hidden();
      participant = outside;
      const restored = page.waitForResponse("**/api/deltagare");
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await restored;
      await hidden();
      participant = { ...inside, logged_in: false };
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await share.click();
      await sheet.locator(".qr-par").waitFor();
    }
    // With no network-change event the open sheet still gets a short recheck.
    participant = outside;
    await page.clock.fastForward(6100);
    await publicOnly.waitFor();
    await checkAccessFocus();
    assert.equal(await page.locator("dialog, .qr-par img, .forarikoner").count(), 0);
    participant = { ...inside, logged_in: false };
    await page.clock.fastForward(31000);
    await connect.click();
    await sheet.locator("#anslut-wifi").waitFor();
    participant = null;
    await page.clock.fastForward(31000);
    await publicOnly.waitFor();
    assert.equal(await sheet.count(), 0);
    participant = inside;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await share.click();
    await sheet.waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
      window.dispatchEvent(new Event("offline"));
    });
    await publicOnly.waitFor();
    await checkAccessFocus();
    assert.equal(await sheet.count(), 0);
    assert.equal(await checkin.count(), 0);
    // No online event. Only new answers from the local Pi may restore a marker.
    const rejoined = page.waitForResponse("**/api/drift/1/drivers/map");
    await page.clock.fastForward(6100);
    assert.equal((await rejoined).status(), 200);
    await checkin.waitFor();
    assert.equal(await sheet.count(), 0);
    await page.evaluate(() => { delete navigator.onLine; });
    await share.click();
    await sheet.waitFor();

    // Same station identifiers in another meet, followed by two revisions.
    current = "var";
    participant = outside;
    delay = Promise.withResolvers();
    const fetching = page.waitForRequest("**/api/drift/1/package");
    await page.evaluate(() => window.visa("var", false));
    const oldPackage = await fetching;
    assert.ok(!(await text()).includes("Östby"), "Gamla orter under nya träffen.");
    assert.equal(await sheet.count(), 0);
    assert.equal(await page.locator(".deltagare-bana").count(), 0);
    const previous = delay;
    delay = null;
    firstPlace = "Gårdsjö";
    await page.evaluate(() => window.visa("var", false, "en", 2));
    await page.locator(".handelser").getByText(/Gårdsjö/).waitFor();
    previous.resolve();
    assert.equal(await oldPackage.response(), null, "Hämtningen av den gamla banan ska vara avbruten");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.doesNotMatch(await text(), /Slättby|Östby/);
    assert.match(await page.locator(".deltagare-bana").innerText(), /Gårdsjö/);
    assert.match(await text(), /You see the traffic/);
    assert.match(await text(), /1 train at a station/);
    assert.match(await text(), /0 trains on the line/);
    assert.match(await page.locator(".banoversikt").getAttribute("aria-label"), /stations and 3 sections/);
    assert.match(await page.locator(".plats-sort").first().textContent(), /staffed/);
    if (width <= 390) {
      await right.waitFor();
      assert.match(await right.innerText(), /To the right/);
      assert.match(await right.innerText(), /Smalspårsjärnvägens Västra/);
      assert.equal(await left.count(), 0);
      assert.ok(await right.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    assert.ok(await fits());
    await shot("internet");
    missing = true;
    await page.evaluate(() => window.visa("var", false, "sv", 3));
    await page.getByText(/gick inte att hämta banan/).waitFor();
    assert.doesNotMatch(await text(), /Gårdsjö/);
    assert.match(await text(), /14:32/);
    missing = false;
    firstPlace = "Särö";
    await page.clock.fastForward(11000);
    await page.locator(".handelser").getByText(/Särö/).waitFor();
    // Same meet, but the Hub has already moved on when it reads the package.
    revision = "revision-5";
    firstPlace = "Förtidig";
    await page.evaluate(() => window.visa("var", false, "sv", 4));
    await page.locator(".handelser, [role=status]").filter({ hasText: /gick inte att hämta banan|Förtidig/ }).first().waitFor();
    assert.doesNotMatch(await text(), /Särö|Förtidig/);
    assert.equal(await pan.count(), 0);
    await page.getByText(/gick inte att hämta banan/).waitFor();
    firstPlace = "Alvik";
    await page.evaluate(() => window.visa("var", false, "sv", 5));
    await page.locator(".handelser").getByText(/Alvik/).waitFor();
    if (width === 390) {
      // The clock keeps running while the request for the track layout hangs.
      // Retry the GET without a reload. A late old answer cannot replace it.
      const path = "**/api/drift/1/package";
      firstPlace = "Före avbrottet";
      revision = "revision-6";
      delay = Promise.withResolvers();
      const blocked = delay;
      const sent = page.waitForRequest(path);
      await page.evaluate(() => window.visa("var", false, "sv", 6));
      await sent;
      await page.clock.fastForward(8100);
      await page.getByText(/gick inte att hämta banan/).waitFor();
      assert.equal(await pan.count(), 0);
      assert.match(await text(), /14:32/);
      firstPlace = "Lekby";
      delay = null;
      await page.clock.fastForward(11000);
      await page.locator(".handelser").getByText(/Lekby/).waitFor();
      blocked.resolve();
      await page.clock.fastForward(11000);
      await pan.waitFor();
      assert.doesNotMatch(await text(), /Före avbrottet|Alvik/);
      firstPlace = "Alvik";
      revision = "revision-5";
    }
    await page.evaluate(() => window.visa(null, false));
    await page.locator("#deltagare-ingen").waitFor();
    assert.equal(await page.locator(".deltagare-bana, .handelser").count(), 0);
    assert.ok(await fits());
    await page.evaluate(participant => window.bildprov(participant), inside);
    await pan.locator("text.tagnummer").filter({ hasText: "8042" }).first().waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    const counts = page.locator("#deltagare-tal");
    assert.deepEqual(await counts.locator("b").allTextContents(), ["1", "9", "1"]);
    assert.ok(await counts.evaluate(el => el.getBoundingClientRect().top >= document.querySelector(".bana-svep").getBoundingClientRect().bottom));
    if (width <= 390) {
      assert.equal(await rows.count(), 2);
      assert.match(await rows.last().innerText(), /41.*väntar på svar/s);
      assert.ok(await counts.evaluate(el => new Set(Array.from(el.children, li => li.offsetTop)).size === 1));
    }
    const findTrain = page.getByRole("button", { name: /Visa tåg 8042/ });
    const visibleHeight = () => page.waitForFunction(() => {
      const area = document.querySelector(".bana-svep");
      const b = area.getBoundingClientRect();
      return Array.from(area.querySelector("svg").children).every(node => {
        const r = node.getBoundingClientRect();
        return r.right <= b.left || r.left >= b.right || (r.top >= b.top && r.bottom <= b.bottom);
      });
    });
    const onScreen = number => pan.locator("rect[data-leg='t" + number + "-from']").evaluate(field => {
      const area = field.closest(".bana-svep");
      const r = field.getBoundingClientRect(), b = area.getBoundingClientRect();
      return document.activeElement === area && r.left >= b.left && r.right <= b.right && r.top >= 0 && r.bottom <= innerHeight;
    });
    if (width <= 390) {
      await shot("hitta");
      assert.ok(await rows.first().evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
        "Visa första händelsen under Fy Norr utan att avsätta plats för grenen långt åt höger");
      await findTrain.press("Enter");
      await visibleHeight();
      assert.ok(await onScreen("8042"), "Tåg 8042 vid Torp ska synas efter ett tryck");
      // H49. Either edge can cut 8042 into a different, plausible number.
      // Keep the occupied field and the text alternative through the swipe.
      const moving = pan.locator(".strecka .tagnummer").filter({ hasText: "8042" });
      await moving.waitFor();
      const position = await pan.evaluate(el => el.scrollLeft);
      for (const right of [false, true]) {
        await moving.evaluate((el, right) => {
          const area = el.closest(".bana-svep");
          const b = area.getBoundingClientRect(), r = el.getBoundingClientRect();
          area.scrollLeft += (r.left + r.right) / 2 - (right ? b.right : b.left);
        }, right);
        await moving.waitFor({ state: "hidden" });
        assert.ok(await moving.evaluate((el, right) => {
          const area = el.closest(".bana-svep");
          const b = area.getBoundingClientRect(), r = el.getBoundingClientRect();
          const edge = right ? b.right : b.left;
          return r.left < edge && r.right > edge && el.previousElementSibling.matches("rect.belagt") &&
            area.querySelector("desc").textContent.includes("Tåg 8042");
        }, right), "8042 should never show just a few digits");
        await pan.evaluate((el, left) => { el.scrollLeft = left; }, position);
        await moving.waitFor();
      }
      if (width === 390) {
        const east = pan.locator(".driftplats").filter({ hasText: "Östby" }).locator(".ruta");
        assert.ok(await east.evaluate(el => el.getBoundingClientRect().right <= el.closest(".bana-svep").getBoundingClientRect().right),
          "Både tågnummer och Östby får plats intill Torp");
      }
    } else assert.equal(await findTrain.count(), 0);
    assert.ok(await fits());
    await shot("grimslov");
    if (width === 1440) {
      await whole.press("Enter");
      const torp = sheet.locator(".strecka").filter({ hasText: "Torp" });
      await page.setViewportSize({ width: 800, height: 920 });
      // Grimslöv fits best in two rows here. Both directions must fit
      // between the rows, clear of the branch from Mellby to Sjöhagen.
      await page.waitForFunction(() => {
        const stops = document.querySelectorAll("dialog .driftplats .ruta");
        return stops.length && new Set([...stops].map(s => s.getAttribute("y"))).size >= 3;
      });
      const fields = await torp.locator("rect.falt").evaluateAll(items => items.map(r => Number(r.getAttribute("y"))));
      assert.equal(fields.length, 4);
      assert.equal(fields[0], fields[1]);
      assert.equal(fields[2], fields[3]);
      assert.ok(Math.abs(fields[0] - fields[2]) > 22, "Ett tågnummerfält per riktning och del vid Torp");
      assert.ok(await torp.evaluate(section => {
        const width = section.ownerSVGElement.viewBox.baseVal.width;
        return Array.from(section.querySelectorAll("polyline.spar")).every(track =>
          Array.from(track.points).every(p => p.x > 2.5 && p.x < width - 2.5));
      }), "Båda spåren ska runda hörnen innanför ritningen");
      // Three trains in the compact row. The route must still be announced
      // on the button and shown in the heading, only until arrival.
      const more = arrived => page.evaluate(([user, arrived]) =>
        window.bildprov(user, { double: true, branch: true, arrived }), [inside, arrived]);
      await more(false);
      const choices = sheet.locator(".stor-val ul");
      await choices.getByRole("button", { name: /Visa tåg 5502/ }).waitFor();
      assert.equal(await choices.getByRole("button").count(), 3);
      assert.ok(await choices.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight));
      const pick = choices.getByRole("button", { name: "Visa tåg 8042 Östby – Mellby", exact: true });
      await pick.press("Enter");
      await sheet.locator(".stor-rubrik").getByText(/8042 · Östby – Mellby/).waitFor();
      assert.equal(await pick.getAttribute("aria-current"), "true");
      await more(true);
      await pick.waitFor({ state: "detached" });
      assert.equal(await choices.locator("[aria-current]").count(), 0);
      assert.doesNotMatch(await sheet.locator(".stor-rubrik").innerText(), /8042/);
      await sheet.getByRole("button", { name: "Visa hela banan" }).click();
      await page.setViewportSize({ width: 320, height: 760 });
      assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Skärmen efter byte till stående");
      await sheet.getByRole("button", { name: "Stäng" }).click();
    }
    if (width <= 390) {
      const publicMap = options => page.evaluate(([visitor, options]) => window.bildprov(visitor, options), [outside, options]);
      // A time to the right of track 3 must not widen the target or leave
      // part of Östby outside the phone when the user asks for 6131.
      await publicMap({ language: "en", stabling: "14:35" });
      await page.locator("#deltagare-tal button").press("Enter");
      await page.getByRole("button", { name: /Östby.*6131/ }).press("Space");
      assert.ok(await pan.locator('[data-station="o"] .ruta').evaluate(node => {
        const area = node.closest(".bana-svep");
        const view = area.getBoundingClientRect(), box = node.getBoundingClientRect();
        return document.activeElement === area && box.left >= view.left && box.right <= view.right;
      }), "Östby should fit in the viewport");
      assert.match(await pan.locator("desc").textContent(), /Stabling 14:35/);
      const two = { language: "en", branch: true };
      await publicMap(two);
      const choose = page.getByRole("button", { name: /Choose train/ });
      await choose.press("Enter");
      const branch = page.getByRole("button", { name: /Show train 5502.*Mellby.*Sjöhagen/ });
      await branch.waitFor();
      assert.equal(await page.locator("#dela-traffen, #snabb-anslut, #anslut-box, img").count(), 0);
      await page.locator("#bara-trafiken").waitFor();
      await shot("val");
      await page.evaluate(() => document.documentElement.style.fontSize = "32px");
      assert.ok(await fits());
      await shot("val-stor");
      await branch.click();
      await visibleHeight();
      assert.ok(await onScreen("5502"), "5502 ska synas på grenen vid 200 %");
      await page.evaluate(() => document.documentElement.style.fontSize = "");
      await shot("grenen");
      await page.setViewportSize({ width: 844, height: width });
      await visibleHeight();
      assert.ok(await pan.evaluate(el => el.clientHeight === el.querySelector("svg").clientHeight));
      await page.setViewportSize({ width, height: 844 });
      await visibleHeight();
      await pan.evaluate(el => el.scrollLeft = 0);
      await publicMap({ ...two, time: "14:37" });
      await page.locator(".stor-klocka").filter({ hasText: "14:37" }).waitFor();
      assert.equal(await pan.evaluate(el => el.scrollLeft), 0, "Klockan får inte flytta tillbaka kartan");
      await page.getByRole("button", { name: /Show train 8042.*Östby.*Mellby/ }).press("Enter");
      await visibleHeight();
      assert.ok(await onScreen("8042"), "Samma tåg i nästa fält efter Torp");
      assert.match((await spokenMap()).text, /Train 8042 from Östby to Mellby, between Torp and Mellby/);
      await shot("andra-faltet");
      await publicMap({ ...two, nowStatus: "stale" });
      await choose.waitFor({ state: "detached" });
      await branch.waitFor({ state: "detached" });
      const last = await spokenMap();
      assert.match(last.label, /Layout at 14:32/);
      assert.match(last.text, /Train 8042 from Östby to Mellby, between Östby and Torp/);
      for (const update of [two, { ...two, run_key: "ny" }, { ...two, run_key: "ny", version: 2 }]) {
        await publicMap(update);
        await branch.waitFor({ state: "detached" });
        await choose.press("Enter");
        await branch.waitFor();
      }
      await publicMap({ arrived: true, time: "14:40" });
      await branch.waitFor({ state: "detached" });
      assert.equal(await findTrain.count(), 0);
      assert.equal(await choose.count(), 0);
      // 177 and 8042 meet between Torp and Östby. Select either one.
      await publicMap({ double: true });
      await page.getByRole("button", { name: "Välj tåg (2)" }).click();
      await page.getByRole("button", { name: /Visa tåg 177/ }).press("Enter");
      await visibleHeight();
      assert.ok(await onScreen("177"));
      assert.equal(await page.locator(".hitta-saknas").count(), 0);
      await findTrain.click();
      assert.ok(await onScreen("8042"));
      const labels = await pan.locator(".strecka rect[data-leg]").evaluateAll(items =>
        items.map(rect => [rect.getAttribute("x"), rect.getAttribute("y"), rect.nextElementSibling.textContent]));
      assert.deepEqual(labels.map(row => row[2]).sort(), ["177 ▶", "◀ 8042"]);
      assert.equal(labels[0][0], labels[1][0]);
      assert.notEqual(labels[0][1], labels[1][1]);
      const meeting = await spokenMap();
      assert.match(meeting.text, /Tåg 177 från Mellby mot Östby, mellan Torp och Östby/);
      assert.match(meeting.text, /Tåg 8042 från Östby mot Mellby, mellan Östby och Torp/);
      await shot("motet");
      // Keep the fallback for an unknown section. Don't point at another train.
      await publicMap({ double: true, missingSection: true });
      await pan.locator('rect[data-leg="t177-from"]').waitFor({ state: "detached" });
      const position = await pan.evaluate(el => el.scrollLeft);
      await page.getByRole("button", { name: /Visa tåg 177/ }).click();
      await page.getByRole("status").filter({ hasText: "Tågnumret" }).waitFor();
      assert.equal(await pan.evaluate(el => el.scrollLeft), position);
      await findTrain.click();
      assert.ok(await onScreen("8042"));
    }
    // The count and the map describe the same trains. The fourth track in
    // Mellby is reserved for 8042, which is still on the line.
    const picture = options => page.evaluate(([visitor, options]) => window.bildprov(visitor, options), [outside, options]);
    await picture({});
    // The previous view has a button in the very same position. Wait for
    // the public map with 8042 alone on the line before pressing Enter.
    await publicOnly.waitFor();
    await counts.locator("li").first().getByText("1", { exact: true }).waitFor();
    await pan.locator('rect[data-leg="t8042-from"]').waitFor();
    const atStations = counts.getByRole("button");
    const stationList = page.locator("#deltagare-inne");
    await atStations.press("Enter");
    await stationList.waitFor();
    assert.equal(await atStations.getAttribute("aria-expanded"), "true");
    assert.doesNotMatch(await stationList.innerText(), /8042/);
    const branchStation = stationList.getByRole("button", { name: /Sjöhagen.*7120.*spår 1/ });
    await branchStation.press("Space");
    await stationList.waitFor({ state: "hidden" });
    await visibleHeight();
    assert.ok(await pan.locator('[data-station="j"] .ruta').evaluate(box => {
      const strip = box.closest(".bana-svep");
      const b = strip.getBoundingClientRect(), r = box.getBoundingClientRect();
      return document.activeElement === strip && r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
    }), "Hitta 7120 på grenen med tangentbord");
    await picture({ language: "en", arrived: true, time: "14:40" });
    await counts.getByRole("button", { name: /trains at stations/ }).click();
    await stationList.getByRole("button", { name: /Mellby.*8042.*track 4/ }).waitFor();
    assert.ok(await fits());
    await picture({ run_key: "next" });
    await stationList.waitFor({ state: "hidden" });
    await atStations.click();
    await stationList.waitFor();
    await picture({ nowStatus: "stale" });
    await atStations.waitFor({ state: "detached" });
    assert.equal(await stationList.count(), 0);
    // The last scheduled train has passed. Participants can still find a
    // departure outside the three-hour window or a halt between two boxes.
    await page.setViewportSize({ width, height: 844 });
    participant = outside;
    const timetable = page.locator(".tidtabell");
    const find = timetable.getByRole("searchbox");
    const details = timetable.locator(".tidtabell-tag");
    const show = async (language, version, run, day = "mon") => {
      const oldList = await timetable.elementHandle();
      await page.evaluate(args => window.visa(...args),
        [current, false, language, version, undefined, run, "ready", day]);
      await oldList.waitForElementState("hidden");
      await timetable.waitFor();
      if (!await timetable.evaluate(el => el.open)) await timetable.locator(":scope > summary").press("Enter");
    };
    await show("sv", 5, "a");
    await publicOnly.waitFor();
    await find.waitFor();
    if (width === 320) {
      // ST13. The public view has no Connect button between the closed
      // timetable and Log in. At double text size the header wraps.
      const title = timetable.locator(":scope > summary");
      await title.press("Enter");
      await find.waitFor({ state: "hidden" });
      await page.setViewportSize({ width, height: 568 });
      await page.evaluate(() => {
        const header = document.createElement("header");
        header.className = "tm-sidhuvud hubbhuvud";
        header.style.height = "175px";
        document.body.prepend(header);
        document.documentElement.style.fontSize = "200%";
        document.body.style.fontSize = "30px";
      });
      const login = page.locator("#deltagare-logga-in");
      const visibleFocus = async (control, name) => {
        assert.ok(await control.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const top = document.querySelector(".tm-sidhuvud").getBoundingClientRect().bottom;
          const style = getComputedStyle(el);
          const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          return el === document.activeElement && el.matches(":focus-visible") && ring > 0 &&
            rect.top >= top + ring && rect.bottom <= innerHeight - ring;
        }), name + " ska synas med hela fokusramen");
      };
      const tabTo = async (control, name, key = "Tab") => {
        await page.keyboard.press(key);
        await visibleFocus(control, name + " efter " + key);
      };
      await login.focus();
      await tabTo(title, "Stängd tidtabell", "Shift+Tab");
      await page.keyboard.press("Enter");
      await tabTo(find, "Sökfältet");
      await page.keyboard.type("4501");
      const number = details.getByText("4501", { exact: true });
      await number.waitFor();
      assert.equal(await number.evaluate(el => el.getClientRects().length), 1, "Hela 4501 ska stå på samma rad");
      await tabTo(details.first().locator("summary"), "Tåg 4501");
      await page.keyboard.press("Enter");
      await details.locator("table").waitFor();
      await tabTo(find, "Sökfältet", "Shift+Tab");
      const status = async state => {
        await page.evaluate(([meet, s]) => window.visa(meet, false, "sv", 5, undefined, "a", s, "mon"), [current, state]);
        await page.locator('.deltagare-live[data-waiting="' + (state === "stale") + '"]').waitFor();
      };
      await status("stale");
      assert.equal(await find.inputValue(), "4501");
      await visibleFocus(find, "Sökfältet vid avbrott");
      await page.evaluate(() => window.scrollTo(0, 0));
      await status("ready");
      assert.equal(await page.evaluate(() => window.scrollY), 0, "Låt läsaren stanna vid kartan");
      await find.fill("");
      await tabTo(title, "Öppen tidtabell", "Shift+Tab");
      await page.keyboard.press("Enter");
      await tabTo(login, "Logga in");
      await page.evaluate(() => {
        document.querySelector(".tm-sidhuvud").remove();
        document.documentElement.style.removeProperty("font-size");
        document.body.style.removeProperty("font-size");
      });
      await page.setViewportSize({ width, height: 844 });
      await title.press("Enter");
      await find.waitFor();
    }
    assert.equal(await details.count(), 4);
    await timetable.getByRole("button", { name: "Hela tidtabellen" }).press("Enter");
    assert.equal(await details.count(), 10);
    await find.fill("  FURÖ ");
    assert.equal(await details.count(), 10);
    const match = details.first().locator("summary");
    assert.match(await match.innerText(), /Furö.*06:14.*06:15/s);
    assert.equal(await match.locator("mark").innerText(), "Furö");
    await find.press("Tab");
    assert.ok(await details.first().locator("summary").evaluate(el => document.activeElement === el));
    await page.keyboard.press("Enter");
    const visit = timetable.getByRole("row").filter({ hasText: "Furö" });
    await visit.waitFor();
    assert.match(await visit.innerText(), /06:15/);
    assert.ok(await fits());
    await page.evaluate(() => document.documentElement.style.fontSize = "32px");
    assert.ok(await fits(), "Tidtabellen vid dubbel textstorlek");
    assert.ok(await timetable.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.evaluate(() => document.documentElement.style.fontSize = "");
    await shot("tidtabell");
    await find.fill("4501");
    assert.equal(await details.count(), 1);
    assert.match(await details.first().innerText(), /06:35.*Alvik.*07:03/s);
    await find.fill("45017");
    await timetable.getByText(/Inget tåg matchar/).waitFor();
    await show("en", 5, "a", "tue");
    await timetable.getByText("No timetable for this day.").waitFor();
    assert.equal(await details.count(), 0);
    await show("en", 5, "a");
    await find.fill("4502");
    await show("en", 5, "b");
    assert.equal(await find.inputValue(), "");
    await find.fill("Alvik");
    firstPlace = "Bromma";
    revision = "revision-6";
    await show("en", 6, "b");
    await timetable.getByRole("searchbox", { name: "Train number or station" }).waitFor();
    assert.equal(await find.inputValue(), "");
    await find.fill("4501");
    assert.match(await details.first().innerText(), /Bromma/);
    assert.doesNotMatch(await text(), /Alvik|Provnät|provkod-fiktiv/);
    assert.ok(await fits());
    current = "natt";
    await show("sv", 6, "c");
    await page.evaluate(() => document.documentElement.style.fontSize = "32px");
    await details.first().locator("summary").press("Enter");
    const night = timetable.getByRole("row").filter({ hasText: "Furö" });
    await night.waitFor();
    assert.deepEqual(await night.locator("sup").allTextContents(), ["+1", "+1"]);
    assert.ok(await timetable.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Plats för två tider efter midnatt");
    assert.ok(await night.locator("th").evaluate(el => el.clientWidth > 90), "Läsbart stationsnamn");
    assert.ok(await fits());
    await page.evaluate(() => document.documentElement.style.fontSize = "");
    if (width === 1440) {
      // S8 and H49. The whole layout should fit on a desk outside the meet too.
      await page.setViewportSize({ width, height: 920 });
      await page.evaluate(person => window.longLine(person), outside);
      const board = page.locator(".deltagare-bana");
      await board.locator('[data-station="p15"]').waitFor();
      const wholeLine = () => board.locator(".driftplats").evaluateAll(nodes =>
        nodes.length === 16 && nodes.every(n => {
          const box = n.getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth;
        }));
      assert.ok(await wholeLine(), "All 16 places on the public landing page");
      await page.evaluate(() => window.scrollTo(0, 0));
      assert.match(await board.locator(":scope > .delade-spar").innerText(), /6131[\s\S]*6132/);
      assert.ok(await board.locator("#deltagare-tal").evaluate(el =>
        el.getBoundingClientRect().bottom + scrollY <= innerHeight), "Shared track and train counts in view");
      assert.equal(await board.locator(".strecka .tagnummer").count(), 8);
      assert.equal(await board.locator(".forarikoner").count(), 0);
      assert.doesNotMatch(await text(), /Provnät|provkod-fiktiv/);
      await board.locator("#deltagare-tal button").press("Enter");
      await board.getByRole("button", { name: /Station 16.*6131/ }).press("Space");
      const siding = board.locator('[data-station="p15"] .ruta');
      assert.ok(await siding.evaluate(el => {
        const area = el.closest(".bana-svep"), view = area.getBoundingClientRect(), box = el.getBoundingClientRect();
        return document.activeElement === area && area.scrollWidth > area.clientWidth && area.scrollLeft > 0
          && box.left >= view.left && box.right <= view.right;
      }), "Train 6131 opens its station at full size");
      await board.getByRole("button", { name: "Avsluta närbild" }).press("Enter");
      await board.getByRole("button", { name: "Förstora spåren" }).waitFor();
      assert.ok(await wholeLine());
      await page.evaluate(person => window.longLine(person, "en"), outside);
      await board.getByRole("button", { name: "Enlarge tracks" }).press("Enter");
      await board.getByRole("button", { name: "Exit close-up" }).press("Enter");
      assert.ok(await wholeLine());
      await page.setViewportSize({ width: 390, height: 844 });
      await board.getByRole("button", { name: "Enlarge tracks" }).waitFor({ state: "detached" });
      await board.locator(".bana-hoger button").first().waitFor();
      assert.ok(await fits());
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log(width, "Dela, Anslut, utloggning, 503, återanslutning, banbyte, sen version, tom vy, tåg på banan och tidtabell OK");
    await page.close();
  }
} catch (error) {
  // Report only the fixed test width and the source line, never the page contents.
  const frame = error?.stack?.match(/^\s*at [^\n]*?\/deltagare\.mjs:(\d+):\d+\)?$/m);
  const line = frame ? ",line=" + frame[1] : "";
  console.log("::error file=apps/trafikledning/e2e/deltagare.mjs" + line + "::Deltagarna · " + (screenWidth ? screenWidth + " px" : "start"));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
