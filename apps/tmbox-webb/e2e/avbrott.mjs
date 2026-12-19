// Give request handlers and timers separate clocks. A phone can wake at any
// point in a silent interval, even before the first timer gets to run.
import assert from "node:assert/strict";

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
