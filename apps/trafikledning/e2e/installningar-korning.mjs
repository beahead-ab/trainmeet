// Same meet, version and day, but a different run (#688). Disposable local Hub only.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const api = "/api/drift/1";
const phones = api + "/phones";
const errors = [];
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  const hub = page.request;
  assert.equal((await hub.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } })).status(), 200);
  const get = async path => {
    const res = await hub.get(path);
    assert.ok(res.ok(), path);
    return res.json();
  };
  const restart = async () => {
    const old = await get(api + "/now");
    assert.equal(old.meet_id, "provbanan");
    const start = await hub.post(api + "/start", { data: { version: 1, expected_run: old.run_key } });
    assert.equal(start.status(), 201);
    const now = await get(api + "/now");
    assert.notEqual(now.run_key, old.run_key);
    return now;
  };
  const method = name => res => new URL(res.url()).pathname === phones && res.request().method() === name;
  const screen = () => page.waitForFunction(() =>
    document.querySelector("#phone-nby")?.value === "101" && document.querySelector("#phone-asn")?.value === "102"
    && document.querySelector("#phone-save")?.disabled);
  for (const delay of ["answer", "request", "now"]) {
    const first = await restart();
    await page.goto("/installningar");
    await screen();
    await page.locator("#phone-nby").fill("305");
    await page.locator("#phone-asn").fill("306");
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    const writes = [];
    await page.route("**" + phones, async route => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      writes.push([request.postDataJSON().place, request.headers()["x-trainmeet-run"]]);
      if (writes.length > 1) return route.continue();
      const saved = delay === "answer" ? await route.fetch() : null;
      held.resolve();
      await release.promise;
      return route.fulfill({ response: saved ?? await route.fetch() });
    });
    let oldScreen = delay === "now";
    if (oldScreen) await page.route("**" + api + "/now", route => oldScreen ? route.fulfill({ json: first }) : route.continue());
    await page.locator("#phone-save").click();
    await held.promise;
    // In the third case the save itself must detect the restart, even before Nu has.
    const reloaded = page.waitForResponse(res =>
      method("GET")(res) && res.ok() && res.request().headers()["x-trainmeet-run"] !== first.run_key);
    const next = await restart();
    if (!oldScreen) await screen();
    const answered = page.waitForResponse(method("POST"));
    release.resolve();
    assert.equal((await answered).status(), delay === "answer" ? 200 : 412);
    if (oldScreen) {
      await page.getByText(/Körningen har ändrats/).first().waitFor();
      oldScreen = false;
    }
    assert.equal((await reloaded).request().headers()["x-trainmeet-run"], next.run_key);
    await screen();
    const values = await get(phones);
    assert.deepEqual(["nby", "asn"].map(place => values.find(p => p.place === place).phone), ["101", "102"]);
    assert.deepEqual(writes, [["nby", first.run_key]]);
    await page.unroute("**" + phones);
    await page.unroute("**" + api + "/now");
  }
  assert.deepEqual(errors, []);
  console.log("Inställningar vid omstart. Sen begäran, sent svar och fördröjt Nu. Båda leknumren är rätt.");
} finally {
  await browser.close();
}
