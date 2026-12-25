// PLAN-38. Two planners change one field on the same place.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const loggedIn = async width => {
    const context = await browser.newContext({ locale: "sv-SE", baseURL, viewport: { width, height: 900 } });
    const login = await context.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
    assert.equal(login.status(), 200);
    return context;
  };
  const writer = await loggedIn(1440);
  const page = await (await loggedIn(390)).newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(20000);
  const get = async url => {
    const r = await writer.request.get(url);
    assert.ok(r.ok(), url + " " + r.status());
    return r.json();
  };
  const post = async (url, data, options = {}) => {
    const r = await writer.request.post(url, { data, ...options });
    assert.ok(r.ok(), url + " " + r.status() + " " + (!r.ok() ? (await r.text()).slice(0, 120) : ""));
    return r.json();
  };
  const snapshot = async name => {
    if (!process.env.PROV_BILDER) return;
    await mkdir(process.env.PROV_BILDER, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.PROV_BILDER, "falt-" + name + ".png"), animations: "disabled" });
  };
  const plan = "/api/planering/1/meets";
  const { meet } = await post(plan, { name: "Värnamo Moduldagar", first_date: "2026-10-30", last_date: "2026-11-01" });
  const path = plan + "/" + meet.id;
  const { source, review: importReview } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  let draft = await post(path + "/sources/" + source.id + "/apply", importReview);
  const save = page.locator("#save");
  const place = draft.package.places[0];
  const row = page.locator('[aria-labelledby="block-places"] tbody tr').filter({ hasText: place.name }).first();
  const phone = page.getByLabel("Telefon " + place.name, { exact: true });
  const saveOnce = async status => {
    const reply = page.waitForResponse(r => r.url().endsWith(path + "/changes") && r.request().method() === "POST");
    await save.press("Enter");
    const response = await reply;
    assert.equal(response.status(), status);
    return response;
  };
  await page.goto("/planering/" + meet.id + "/data");
  const review = page.locator("#changed-fields");
  const mine = review.getByRole("button", { name: "Använd mitt värde" });
  const keep = review.getByRole("button", { name: "Behåll sparat" });
  const colleague = async value => {
    draft = await post(path + "/changes", { revision: draft.revision, changes: [{ place: place.id, phone: value }] });
  };
  const check = async (theirs, own) => {
    await page.locator("#changed-heading:focus").waitFor();
    await review.getByText("Granska revision " + draft.revision, { exact: false }).waitFor();
    assert.deepEqual(await review.locator("strong").allTextContents(), [theirs, own]);
    assert.equal(await review.locator("legend").innerText(), "Telefon · " + place.name);
    assert.ok(await save.isDisabled());
    assert.equal((await get(path)).package.places[0].phone, theirs);
    assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  };
  const type = async (input, value) => {
    await input.fill(value);
    await input.press("Enter");
  };
  const writes = [];
  page.on("request", r => {
    if (r.url().endsWith(path + "/changes") && r.method() === "POST") writes.push(r.postDataJSON());
  });
  const second = draft.package.places[1];
  await page.locator('[aria-labelledby="block-places"] tbody tr').filter({ hasText: second.name }).first().click();
  await type(page.getByLabel("Telefon " + second.name, { exact: true }), "319");
  await row.click();
  await type(phone, "316");
  await type(phone, "317");
  await colleague("318");
  await saveOnce(412);
  await check("318", "317");
  await snapshot("val");
  await page.locator("#undo").click();
  assert.deepEqual(await review.locator("strong").allTextContents(), ["318", "316"]);
  await page.locator("#undo").click();
  await review.waitFor({ state: "detached" });
  assert.equal(await phone.inputValue(), "318");
  await page.locator("#redo").click();
  await check("318", "316");
  await page.locator("#redo").click();
  assert.deepEqual(await review.locator("strong").allTextContents(), ["318", "317"]);
  await mine.press("Enter");
  await page.locator("#save:focus").waitFor();
  assert.equal(writes.length, 1);
  assert.equal((await get(path)).package.places[0].phone, "318");

  // Another intervening save must not inherit the previous choice.
  await page.setViewportSize({ width: 320, height: 844 });
  await colleague("320");
  await saveOnce(412);
  await check("320", "317");
  await snapshot("igen");
  await keep.press("Enter");
  await page.locator("#save:focus").waitFor();
  assert.equal(await phone.inputValue(), "320");
  assert.equal(writes.length, 2);
  draft = await (await saveOnce(200)).json();
  assert.deepEqual(writes[2].changes, [{ place: second.id, phone: "319" }]);
  assert.equal(draft.package.places[0].phone, "320");
  assert.equal(draft.package.places[1].phone, "319");
  await page.locator("#undo:disabled").waitFor();
  console.log("Skovborg · 316 sedan 317, granska 318, Ångra och Gör om, nytt val efter 320. Bara 319 för Fullerup sparades.");

  // Refresh from the traffic check instead of Spara. There has been no 412.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**" + path + "/check", async route => {
    await colleague("321");
    await route.continue();
  }, { times: 1 });
  await page.reload();
  await page.locator("#check-review").waitFor();
  await row.click();
  await type(phone, "322");
  await page.getByRole("button", { name: "Hämta utkast och kontroll" }).press("Enter");
  await check("321", "322");
  await snapshot("kontroll");
  await mine.press("Enter");
  await page.locator("#save:focus").waitFor();
  assert.equal(writes.length, 3);
  draft = await (await saveOnce(200)).json();
  assert.equal(writes.length, 4);
  assert.equal(draft.package.places[0].phone, "322");
  assert.equal(draft.package.places[1].phone, "319");
  console.log("Trafikkontrollen · granska 321, välj 322 och spara först på nytt tryck.");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
