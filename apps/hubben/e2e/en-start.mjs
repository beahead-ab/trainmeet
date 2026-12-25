// H82, #456. Only on the disposable local hub, with two independent sessions.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const api = "/api/drift/1";
const start = api + "/start";
const matches = request => new URL(request.url()).pathname === start;
const errors = [];
try {
  const page = async width => {
    const context = await browser.newContext({ locale: "sv-SE", baseURL, viewport: { width, height: 900 } });
    const result = await context.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
    assert.equal(result.status(), 200);
    const tab = await context.newPage();
    tab.setDefaultTimeout(15000);
    tab.on("pageerror", error => errors.push(error.message));
    return tab;
  };
  const [a, b] = await Promise.all([page(1280), page(390)]);
  const get = async path => {
    const response = await a.request.get(api + path);
    assert.ok(response.ok(), path);
    return response.json();
  };
  const before = await a.request.get(api + "/now");
  if (before.status() === 404) {
    assert.equal((await a.request.post(start, { data: { version: 1 } })).status(), 201);
  }
  const first = await get("/now");
  assert.equal(first.meet_id, "provbanan");
  assert.match(first.run_key, /^[0-9a-f]{64}$/);
  const old = (await get("/archives")).length;
  const sent = [];
  for (const tab of [a, b]) tab.on("request", r => {
    if (matches(r)) sent.push(r.postDataJSON().expected_run);
  });
  const arm = async tab => {
    await tab.locator("#change-meet", { hasText: "Provbanan" }).click();
    const restart = tab.locator("#restart-meet");
    await restart.waitFor();
    assert.equal(await restart.textContent(), "Börja om med samma träff");
    await restart.press("Enter");
    assert.equal(await restart.textContent(), "Tryck igen för att börja om");
    return restart;
  };

  await Promise.all([a.goto("/planering"), b.goto("/drift")]);
  // Even with a confirmed run, an unreadable version list must never
  // revive the previous list or make Provbanan the only start option.
  const toggle = b.locator("#change-meet", { hasText: "Provbanan" });
  await toggle.click();
  const panel = b.locator("#byt-traff");
  const restart = panel.locator("#restart-meet");
  await restart.waitFor();
  await toggle.click();
  let finishList;
  const held = new Promise(resolve => { finishList = resolve; });
  await b.route("**/api/planering/1/meets", async route => {
    await held;
    await route.fulfill({ status: 200, contentType: "application/json", body: '[{"meet":' });
  }, { times: 1 });
  await toggle.press("Enter");
  await panel.getByText("Hämtar träffar och versioner …").waitFor();
  assert.equal(await restart.count(), 0);
  finishList();
  const againList = panel.getByRole("button", { name: "Hämta träffarna igen" });
  await againList.waitFor();
  assert.ok(await againList.evaluate(el => el.getBoundingClientRect().height >= 44));
  assert.equal(await panel.locator("button.traff, #restart-meet").count(), 0);
  assert.match(await panel.innerText(), /Drift kör Provbanan/);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.PROV_BILDER) {
    await mkdir(process.env.PROV_BILDER, { recursive: true });
    await b.screenshot({ path: join(process.env.PROV_BILDER, "byt-listan.png") });
  }
  await againList.press("Enter");
  await restart.waitFor();
  assert.equal(await restart.textContent(), "Börja om med samma träff");
  assert.deepEqual(sent, []);
  assert.equal((await get("/now")).run_key, first.run_key);
  await toggle.click();
  const [one, two] = await Promise.all([arm(a), arm(b)]);
  // Both chose A. B's request arrives late. A loses its answer AFTER the server saved.
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  await b.route("**" + start, async route => { await delay; await route.continue(); }, { times: 1 });
  await a.route("**" + start, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    await route.abort("failed");
  }, { times: 1 });
  await Promise.all([b.waitForRequest(matches), two.press("Enter")]);
  await one.press("Enter");
  await a.locator(".startbesked", { hasText: "Svaret på starten saknas" }).waitFor();
  const second = await get("/now");
  assert.notEqual(first.run_key, second.run_key);
  for (const key of ["meet_id", "version", "game_day", "traffic_day"]) assert.equal(first[key], second[key]);
  const stale = b.waitForResponse(matches);
  release();
  assert.equal((await stale).status(), 412);
  await b.locator(".startbesked", { hasText: "Körningen har ändrats" }).waitFor();
  for (const tab of [a, b]) {
    const shown = await tab.evaluate(value => new Date(value).toLocaleString("sv-SE"), second.run_started);
    const notice = tab.locator(".startbesked");
    assert.ok((await notice.textContent()).includes("Drift kör Provbanan"));
    assert.ok((await notice.textContent()).includes(shown));
    assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await notice.getByRole("button", { name: "Stäng" }).evaluate(button => {
      const text = document.createRange();
      text.selectNodeContents(button);
      return text.getClientRects().length === 1;
    }));
    if (process.env.PROV_BILDER) {
      await mkdir(process.env.PROV_BILDER, { recursive: true });
      await tab.screenshot({ path: join(process.env.PROV_BILDER, `en-start-${tab.viewportSize().width}.png`) });
    }
  }
  assert.equal((await get("/archives")).length, old + 1);
  assert.equal((await get("/now")).run_key, second.run_key);
  // Neither timeout nor a first confirmation in the rejected tab may replace B.
  const again = await arm(b);
  assert.deepEqual(sent, [first.run_key, first.run_key]);
  const [result] = await Promise.all([b.waitForResponse(matches), again.press("Enter")]);
  assert.equal(result.status(), 201);
  assert.deepEqual(sent, [first.run_key, first.run_key, second.run_key]);
  assert.notEqual((await get("/now")).run_key, second.run_key);
  assert.equal((await get("/archives")).length, old + 2);
  assert.deepEqual(errors, []);
  console.log("Två trafikledare, tappat och försenat svar. En start, sedan ett nytt medvetet val.");
} finally {
  await browser.close();
}
