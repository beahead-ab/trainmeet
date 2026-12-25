// Give request handlers and timers separate clocks. A phone can wake at any
// point in a silent interval, even before the first timer gets to run.
import assert from "node:assert/strict";

// BOXWEB-01/02: the invite fills in the code, the visitor chooses when to join.
// Hold the server's reply across a repeated Enter and a second submit event.
export async function joinOnce(browser, url, picture) {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, locale: "sv-SE" });
  page.setDefaultTimeout(7000);
  const errors = [], posts = [];
  page.on("pageerror", error => errors.push(error.message));
  const clock = Date.UTC(2026, 11, 18, 9);
  await page.clock.install({ time: clock });
  await page.clock.pauseAt(clock + 2000);
  let release;
  const slow = new Promise(go => { release = go; });
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.url().endsWith("/session")) {
      posts.push(request.postDataJSON());
      if (posts.length === 1) {
        await slow;
        return route.fulfill({ status: 201, json: {client_id: "old", session_key: "late"} }).catch(() => {});
      }
      if (posts.length === 2) return route.fulfill({ status: 404, json: { detail: "Koden finns inte." } });
      return route.fulfill({ status: 201, json: { client_id: "box1", session_key: "chosen" } });
    }
    if (request.url().endsWith("/frame")) return route.fulfill({ json: picture });
    if (request.url().endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: "" });
    return route.fulfill({ json: {} });
  });
  await page.goto(url + "#kod=000042");
  const form = page.locator("#login-form");
  const code = page.locator("#code");
  const name = page.locator("#name");
  const box = page.locator("#display");
  const button = form.getByRole("button");
  await form.waitFor();
  assert.equal(await code.inputValue(), "000042");
  assert.equal(posts.length, 0);
  await name.fill("Åsen");
  await box.selectOption("4x20");
  const first = page.waitForRequest(request => request.url().endsWith("/session"));
  await code.press("Enter");
  await first;
  await page.keyboard.press("Enter");
  await form.evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await page.clock.fastForward(14999);
  for (const field of [code, name, box, button]) assert.ok(await field.isDisabled());
  assert.match(await button.innerText(), /Ansluter/);
  assert.equal(posts.length, 1);
  await page.clock.fastForward(1);
  const error = page.locator("#login-error:focus");
  await error.filter({ hasText: "Väntar i Klienter" }).waitFor();
  assert.ok(await error.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  }));
  await page.keyboard.press("Enter");
  release();
  assert.equal(await name.inputValue(), "Åsen");
  assert.equal(await box.inputValue(), "4x20");
  assert.ok(await code.isEnabled());
  assert.equal(posts.length, 1);
  await code.press("Enter");
  await page.getByText("Koden finns inte.", { exact: true }).waitFor();
  await code.fill("123456");
  await code.press("Enter");
  await page.locator("#logout").waitFor();
  assert.equal(posts.length, 3);
  assert.deepEqual(posts.map(req => req.code), ["000042", "000042", "123456"]);
  assert.deepEqual(posts[2].display, { rows: 4, cols: 20 });
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("trainmeet-tmbox")).client_id), "box1");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Anslut, ett försök per val även vid avbrott, sen bekräftelse och ny kod OK");
}

export async function contactLoss(browser, url, picture) {
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, colorScheme: "dark" });
  page.setDefaultTimeout(5000);
  const now = Date.UTC(2026, 11, 18, 9);
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-tmbox", JSON.stringify({
    client_id: "box1", session_key: "test", name: "Webbox",
  })));
  const first = { ...picture, entry: {
    context: "e:box1:cda", lines: ["TÅG: _____      ", "#Sök            "], labels: {},
  } };
  const errors = [], sent = [];
  page.on("pageerror", e => errors.push(e.message));
  let state = "start";
  const bad = { ...first, revision: 91, station: "Gammal bild" };
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  let confirm;
  const holdReply = new Promise(done => { confirm = done; });
  let requests = 0;
  await page.route("**/api/**", async route => {
    const req = route.request();
    if (req.url().endsWith("/keys")) {
      const key = req.postDataJSON();
      sent.push(key.key);
      if (state === "back") await holdReply;
      if (state === "missing") return route.abort("connectionreset");
      return route.fulfill({ json: { status: "accepted", message: "", command_id: key.command_id, frame: first } });
    }
    if (req.url().endsWith("/events")) return route.abort();
    if (!req.url().endsWith("/frame")) return route.fulfill({ json: {} });
    requests++;
    if (state === "late") {
      await delayed;
      return route.fulfill({ json: bad });
    }
    if (state === "silent") return route.abort();
    return route.fulfill({ json: first });
  });
  await page.goto(url);
  const lcd = page.locator("#lcd");
  await page.locator("#box-name").filter({ hasText: first.station }).waitFor();
  await page.keyboard.type("2238");
  assert.match(await lcd.getAttribute("aria-label"), /2238_/);
  const initial = requests; // Strict Mode also starts and cancels a first read.
  state = "late";
  const outbound = page.waitForRequest(r => r.url().endsWith("/frame"));
  await page.clock.setFixedTime(now + 14_999);
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
  await refresh();
  await outbound;
  await refresh();
  assert.equal(requests, initial + 1, "Only one read at a time");
  assert.equal(await page.locator(".key:disabled").count(), 0);
  state = "silent";
  await page.clock.setFixedTime(now + 15_000);
  await page.keyboard.press("Enter");
  await page.getByText("Hubben svarar inte").waitFor();
  await page.keyboard.type("111");
  await page.keyboard.press("Enter");
  assert.doesNotMatch(await lcd.getAttribute("aria-label"), /2238_|111__/);
  assert.equal(await page.locator(".key:disabled").count(), 16);
  assert.equal(await page.locator(".boxfart").innerText(), "Ingen kontakt");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  resolve();
  await page.waitForTimeout(60);
  assert.match(await page.locator("#box-name").innerText(), /Charlottendal/);
  if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/box-avbrott.png"});
  state = "back";
  await refresh();
  await page.locator('button[data-key="#"]:enabled').waitFor();
  await page.keyboard.press("Enter");
  assert.ok(!sent.length, "Wait for the operator to see the picture after reconnect");
  await page.waitForTimeout(550);
  assert.deepEqual(sent, []);
  const done = page.waitForResponse(r => r.url().endsWith("/keys"));
  await page.keyboard.press("Enter");
  await page.getByRole("img", { name: /VÄNTAR PÅ SVAR/ }).waitFor();
  await refresh(); // a current picture cannot serve as a receipt
  await page.keyboard.press("Enter");
  await page.locator('button[data-key="B"]').click();
  await page.keyboard.type("114");
  await page.waitForTimeout(100);
  assert.deepEqual(sent, ["#"]);
  assert.match(await lcd.getAttribute("aria-label"), /Klarering väntar.*VÄNTAR PÅ SVAR/);
  confirm();
  await (await done).finished();
  await page.getByRole("img", { name: /VÄNTAR PÅ SVAR/ }).waitFor({ state: "hidden" });
  assert.deepEqual(sent, ["#"]);
  state = "missing";
  await page.locator("#box-name").click(); // Enter on a focused B would mean B
  await page.keyboard.type("00238");
  await page.keyboard.press("Enter");
  await page.getByRole("img", { name: /00238.*INGET SVAR/ }).waitFor();
  await page.getByText("Bekräftelse saknas").waitFor();
  await page.getByRole("img", { name: /00238.*#Sök/ }).waitFor();
  assert.deepEqual(sent, ["#", "#"]);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Tystnad 15 s, sen bild, återkomst och nytt medvetet tryck");
}

/** Connected but not placed: the name and the three steps, no keys (bild web-vantar). The box
 * opens by itself when the place comes, and nothing typed while it waited is kept. */
export async function untilPlaced(browser, url, picture) {
  const lines = ["  KOPPLA BOXEN  ", "   TMBOX-W4P9   "];
  const unplaced = { ...picture, device_id: "box1", station: "TMBOX-W4P9", station_code: "-", rows: 2, cols: 16, lines, keys: {},
    entry: { context: "e:box1::0", lines, labels: {} }, requests: undefined, web: undefined, web_time: undefined, waiting: true, revision: 1, view_revision: 1 };
  for (const width of [320, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(5000);
    let current = unplaced;
    const pressed = [];
    await page.addInitScript(() => sessionStorage.setItem("trainmeet-tmbox", JSON.stringify({ client_id: "box1", session_key: "test", name: "TMBOX-W4P9" })));
    await page.route("**/api/**", async route => {
      const address = route.request().url();
      if (address.endsWith("/keys")) pressed.push(route.request().postDataJSON());
      if (address.endsWith("/frame")) return route.fulfill({ json: current });
      if (address.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: "event: frame\ndata: " + JSON.stringify(current) + "\n\n" });
      return route.fulfill({ json: {} });
    });
    await page.goto(url);
    await page.getByText("Väntar på station", { exact: true }).waitFor();
    assert.equal(await page.locator("#box-name").innerText(), "TMBOX-W4P9");
    assert.match(await page.locator("#lcd").getAttribute("aria-label"), /KOPPLA BOXEN.*TMBOX-W4P9/s);
    assert.equal(await page.locator(".key").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector("#logout").getBoundingClientRect().bottom <= innerHeight));
    if (process.env.PROV_BILDER) await page.screenshot({ path: process.env.PROV_BILDER + "/box-vantar-" + width + ".png", fullPage: true });
    await page.keyboard.type("101");
    current = { ...picture, device_id: "box1", revision: 2, view_revision: 2, waiting: false };
    await page.locator(".key").first().waitFor();
    assert.equal(await page.getByText("Väntar på station", { exact: true }).count(), 0);
    assert.doesNotMatch(await page.locator("#lcd").getAttribute("aria-label"), /101/);
    assert.deepEqual(pressed, []);
    await page.close();
  }
  console.log("Väntar på station: namnet, displayen och stegen, sedan boxen av sig själv");
}
