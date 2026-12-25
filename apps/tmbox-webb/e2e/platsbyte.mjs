// One real browser tab. A delayed key response, a new assignment, and an older picture.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { contactLoss, joinOnce, untilPlaced } from "./avbrott.mjs";

const server = await createServer({ configFile: false, root: "apps/tmbox-webb", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const [width, rows, cols] of [[320, 2, 16], [390, 4, 20]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.clock.install();
    // Cover both localhost and the phone on the meet's HTTP network.
    if (width === 320) await page.addInitScript(() => { delete Crypto.prototype.randomUUID; });
    await page.addInitScript(() => sessionStorage.setItem("trainmeet-tmbox", JSON.stringify({
      client_id: "box1", session_key: "test", name: "Webbox",
    })));
    const lines = (first, last) => [first, ...Array(rows - 2).fill(""), last].map(line => line.padEnd(cols));
    const frame = (place, station, code, rev) => ({
      device_id: "box1", station, station_code: code, revision: 3, view_revision: rev, view_token: "v" + rev,
      lines: lines(station, code + " C/D"), status: "Översikt", requests: { count: 0 },
      attention: { epoch: "e", seq: 1, kind: null }, keys: { D: { label: "Nästa driftplats", acts: false } },
      entry: { context: "e:box1:" + place + ":" + rev, lines: lines("TÅG: _____", code + " #Sök"), labels: {} },
    });
    const first = frame("nby", "Norrby", "Nby", 1);
    const second = frame("asn", "Åsen", "Ån", 2);
    let current = first;
    const sent = [];
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    await page.route("**/api/**", async route => {
      const req = route.request();
      if (req.url().endsWith("/frame")) return route.fulfill({ json: current });
      if (req.url().endsWith("/events")) return route.fulfill({
        contentType: "text/event-stream", body: "event: frame\ndata: " + JSON.stringify(current) + "\n\n",
      });
      if (req.url().endsWith("/keys")) {
        sent.push(req.postDataJSON());
        await wait;
        return route.fulfill({ json: { status: "rejected", command_id: req.postDataJSON().command_id, message: "Äldre bild", frame: first } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Webbox · Norrby").waitFor();
    const lcd = page.locator("#lcd");
    const outbound = page.waitForRequest(r => r.url().endsWith("/keys"));
    await page.keyboard.press("D");
    await outbound;
    await page.keyboard.type("101");
    assert.match(await lcd.getAttribute("aria-label"), /101__/);
    current = second;
    await page.getByText("Webbox · Åsen").waitFor();
    assert.doesNotMatch(await lcd.getAttribute("aria-label"), /101__/);
    await page.keyboard.press("Enter");
    const delayed = page.waitForResponse(r => r.url().endsWith("/keys"));
    release();
    await (await delayed).finished();
    await page.waitForTimeout(100);
    assert.deepEqual(sent.map(s => s.key), ["D"]);
    assert.equal(await page.locator("#box-name").innerText(), "Webbox · Åsen");
    await page.keyboard.type("701");
    await page.waitForResponse(r => r.url().endsWith("/events"));
    assert.match(await lcd.getAttribute("aria-label"), /701__/);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("#lcd").getAttribute("aria-label").includes("701__"));
    await page.waitForLoadState("networkidle");
    assert.equal(sent[1].entry_context, second.entry.context);
    assert.equal(sent[1].train_number, "701");
    console.log(width, "Ny plats, sökning, gammal bild, nytt tågnummer OK");
    // Same picture while two drivers exchange the duty. The stamp changes
    // with the meet's history even if nothing on this box has changed.
    // Keep the 500 ms guard independent of how fast the browser and the test runner
    // exchange messages. Advance the clock only when a new state should be reached.
    await page.clock.pauseAt(new Date(Date.now() + 2000));
    const show = async next => {
      // Hold the next event until the page clock has stopped. A response to an
      // earlier poll must not start the new train's guard while time is advancing.
      let deliver;
      const ready = new Promise(resolve => { deliver = resolve; });
      await page.route("**/api/terminal/events", async route => {
        await ready;
        await route.fulfill({
          contentType: "text/event-stream", body: "event: frame\ndata: " + JSON.stringify(next) + "\n\n",
        });
      }, { times: 1 });
      const received = page.waitForResponse(async response => {
        if (!response.url().endsWith("/events")) return false;
        return (await response.text()).includes(`"view_token":"${next.view_token}"`);
      });
      // The simulated event stream reconnects once a second.
      await page.clock.fastForward(1000);
      deliver();
      await received;
      current = next;
      await page.locator("#lcd").filter({ hasText: next.lines[0].trim() }).waitFor();
    };
    const incoming = {
      ...second, revision: 12, view_token: "12", lines: lines("Nby>101", "#In B:Sp"),
      keys: { "#": {label:"Rapportera ankomst", acts:true} },
    };
    const press = async () => {
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
    };
    await show(incoming);
    await press();
    assert.equal(sent.length, 2, "Ny bild ska vara låst");
    await show({...incoming, revision: 15, view_token: "15"});
    await press();
    assert.equal(sent.length, 3, "Byte av förare ska inte spärra en oförändrad bild");
    assert.equal(sent[2].view_token, "15");
    await show({...incoming, revision: 16, view_token:"16", lines:lines("Nby>201","#In B:Sp")});
    await page.clock.fastForward(499);
    await press();
    assert.equal(sent.length, 3, "Ett nytt tåg ska alltid ha spärr");
    await page.clock.fastForward(1);
    await press();
    assert.equal(sent.length, 4);
    assert.equal(sent[3].view_token, "16");
    console.log(width, "Oförändrad bild, nytt tåg och ny stämpel OK");
    // A held Enter must not send a new command once the 500 ms guard expires (#696).
    // Check native button activation as well as the box's keyboard shortcut.
    for (const focused of [false, true]) {
      if (focused) await page.locator('button[data-key="#"]').focus();
      const before = sent.length;
      const keySent = () => page.waitForResponse(r => r.url().endsWith("/keys"));
      const firstPress = keySent();
      await page.keyboard.down("Enter");
      await (await firstPress).finished();
      await page.clock.fastForward(600);
      await page.keyboard.down("Enter");  // The key is still down. The browser marks it repeat.
      await page.keyboard.up("Enter");
      const nextPress = keySent();
      await page.keyboard.press("Enter");
      await (await nextPress).finished();
      assert.deepEqual(sent.slice(before).map(s => s.key), ["#", "#"]);
    }
    await page.keyboard.down("1");
    await page.keyboard.down("1");
    await page.keyboard.up("1");
    await page.keyboard.type("02");
    assert.match(await lcd.getAttribute("aria-label"), /102__/);
    console.log(width, "Ett tryck per tangent även när Enter eller en siffra hålls nere");
    const ids = sent.map(s => s.command_id);
    assert.ok(ids.every(id => typeof id === "string" && id.length === 36));
    assert.equal(new Set(ids).size, ids.length, "Två tangenttryck fick samma id");

    await page.close();
  }
  // Bild 10. Simulated web session, including the terminal's own button assignments.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "dark", locale: "sv-SE" });
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-tmbox", JSON.stringify({
    client_id: "box1", session_key: "test", name: "TMBOX-W4P9",
  })));
  const waiting = {
    device_id: "box1", station: "Charlottendal", station_code: "Cda", revision: 3, view_revision: 3, view_token: "v3",
    lines: ["Klarering väntar", "#Ja B:Nej  05:33"], status: "Gårdsjö begär för 2238",
    attention: { epoch: "e", seq: 1, kind: null }, entry: { context: "e:box1:cda", lines: [], labels: {} },
    requests: { count: 1, label: "A · Förfrågningskö (1 väntar)" },
    keys: { "#": { label: "Ge klart", acts: true }, B: { label: "Neka", acts: true }, "*": { label: "Tillbaka", acts: false } },
    web_time: "05:33:20", web: { side: "both", running: true, speed: 4, upcoming: [
      { kind: "departure", time: "05:34", number: "2231", other: "Träkvista", track: "3" },
      { kind: "departure", time: "05:43", number: "4451", other: "Träkvista", track: "52" },
    ] },
  };
  await page.route("**/api/**", route => {
    if (route.request().url().endsWith("/frame")) return route.fulfill({ json: waiting });
    if (route.request().url().endsWith("/events")) return route.fulfill({
      contentType: "text/event-stream", body: "event: frame\ndata: " + JSON.stringify(waiting) + "\n\n",
    });
    return route.fulfill({ json: {} });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator("#queue").filter({ hasText: /1 väntar/ }).waitFor();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const layout = await page.evaluate(() => {
      const area = selector => document.querySelector(selector).getBoundingClientRect();
      return {
        fits: document.documentElement.scrollWidth <= innerWidth,
        ordered: area("#queue").bottom <= area("#lcd").top && area("#lcd").bottom <= area("#keypad").top &&
          area("#keypad").bottom <= area("#hints").top && area("#hints").bottom <= area(".boxtabell").top,
        timetableBottom: area(".boxtabell").bottom,
      };
    });
    console.log(width, layout);
    assert.ok(layout.fits && layout.ordered && layout.timetableBottom <= 844);
    assert.equal(await page.locator(".boxtid").innerText(), "05:33:20");
    assert.equal(await page.locator(".key").count(), 16);
    assert.deepEqual(await page.locator(".boxtabell b").allTextContents(), ["2231", "4451"]);
    assert.equal(await page.locator('button[data-key="#"]').getAttribute("aria-label"), "# · Ge klart");
    if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/box-" + width + ".png", fullPage: true});
  }
  // A five-digit number is a single train, also on a 320 px phone. Keep
  // leading zeroes and verify where the text was drawn, not just the HTML.
  waiting.web.upcoming[0].number = "10412";
  waiting.web.upcoming[1].number = "00451";
  waiting.view_revision = 4;
  waiting.view_token = "v4";
  await page.reload();
  const numbers = page.locator(".boxtabell b");
  await numbers.filter({ hasText: "10412" }).waitFor();
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.deepEqual(await numbers.allTextContents(), ["10412", "00451"]);
    assert.ok(await numbers.evaluateAll(nodes => nodes.every(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      const next = node.nextElementSibling.getBoundingClientRect();
      return range.getClientRects().length === 1 && box.right < next.left;
    })), "Complete train numbers before the destination at " + width);
    assert.ok(await page.locator(".boxtabell").evaluate(el =>
      el.getBoundingClientRect().bottom <= innerHeight && el.scrollWidth <= el.clientWidth));
  }
  // A stream update is not an acknowledgement. Do not resend a key after
  // losing its reply or switch stations on an unrelated acknowledgement.
  const errors = [];
  const pressed = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/terminal/keys", route => {
    const key = route.request().postDataJSON();
    pressed.push(key.key);
    if (pressed.length === 1) return route.abort("connectionreset");
    if (pressed.length === 2) return route.fulfill({ status: 200, body: '{"status":"accepted",' });
    return route.fulfill({ json: {
      command_id: "other", status: "accepted", message: "", frame: { ...waiting, revision: 99, station: "Fel station" },
    } });
  });
  // Let the 500 ms guard following the new display expire.
  await page.waitForResponse(r => r.url().endsWith("/events"));
  const alert = page.getByRole("alert");
  for (let n = 1; n <= 3; n++) {
    await page.locator('button[data-key="#"]').click();
    await alert.filter({ hasText: "Bekräftelse saknas" }).waitFor();
    const event = await page.waitForResponse(r => r.url().endsWith("/events"));
    await event.finished();
    assert.match(await alert.innerText(), /”Ge klart” i Charlottendal kan ha gått fram/);
    assert.match(await page.locator("#box-name").innerText(), /Charlottendal/);
    assert.ok(await alert.evaluate(el => el.getBoundingClientRect().bottom < innerHeight && el.scrollWidth <= el.clientWidth));
    await page.getByRole("button", { name: "Dölj beskedet" }).press("Enter");
    await alert.waitFor({ state: "hidden" });
    assert.deepEqual(pressed, Array(n).fill("#"));
  }
  assert.deepEqual(errors, []);
  console.log("Tappat, avklippt och felaktigt svar utan nytt knapptryck");
  await page.locator("#logout").press("Enter");
  await page.locator("#login").waitFor();
  assert.equal(await page.locator(".boxtabell").count(), 0);
  if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/box-anslut.png", fullPage: true});
  await page.close();
  await untilPlaced(browser, server.resolvedUrls.local[0], waiting);
  await contactLoss(browser, server.resolvedUrls.local[0], waiting);
  await joinOnce(browser, server.resolvedUrls.local[0], waiting);
} finally {
  await browser?.close();
  await server.close();
}
