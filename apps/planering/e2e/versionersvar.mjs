// PLAN-03, PLAN-35–38. Two independent logins, one published plan and one draft.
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
    await page.screenshot({ path: join(process.env.PROV_BILDER, "svar-" + name + ".png"), animations: "disabled" });
  };
  const drift = "/api/drift/1";
  const first = await get(drift + "/now");
  assert.equal(first.meet_id, "provbanan");
  const plan = "/api/planering/1/meets";
  const { meet } = await post(plan, { name: "Modulhelgen", first_date: "2026-10-30", last_date: "2026-11-01" });
  const path = plan + "/" + meet.id;
  const { source, review } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  const initial = await post(path + "/sources/" + source.id + "/apply", review);
  await post(path + "/versions", { revision: initial.revision });
  await post(drift + "/start", { meet: meet.id, version: 1, expected_run: first.run_key, traffic_day: "fri" });
  const running = await get(drift + "/now");
  const pkg = await get(path + "/versions/1");
  const note = "Invänta besked i Rotebro";
  for (const [number, text] of [["4103", note], ["7123", "Anmäl ankomst"]]) {
    const train = pkg.trains.find(t => t.number === number).id;
    await post(drift + "/changes", { change: { kind: "note", train, text } });
  }
  const proposals = path + "/proposals";
  const offers = await get(proposals);
  const notesLogged = async () => (await get(drift + "/log")).filter(e => e.kind === "change.made");
  const originalNotes = await notesLogged();
  assert.deepEqual(originalNotes.map(e => e.data.train_number).sort(), ["4103", "7123"]);
  const offer = text => offers.find(o => o.change.text === text).id;
  // H83. Keep the history and reviewed draft when only the comparison fails.
  const compare = "**" + path + "/versions/1/comparison";
  await page.route(compare, async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    const counts = await response.json();
    delete counts.places;
    await route.fulfill({ response, json: counts });
  }, { times: 1 });
  await page.goto("/planering/" + meet.id + "/versioner");
  const button = (parent, name) => parent.locator("button:enabled").filter({ hasText: name }).first();
  const choice = (text, name) => button(page.locator("#proposals li").filter({ hasText: text }), name);
  const sent = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith(path + "/")) sent.push(r);
  });
  const notice = page.locator("#review-decision");
  const send = async (control, endpoint, expected, revision) => {
    const request = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === path + "/" + endpoint);
    const before = sent.length;
    await control.press("Enter");
    const result = await request;
    assert.equal(result.status(), expected, endpoint);
    assert.equal(result.request().postDataJSON().revision, revision);
    if (expected === 412) {
      await page.locator("#review-decision:focus").filter({ hasText: "revision " + (revision + 1) }).waitFor();
      assert.match(await notice.innerText(), /Granska det nya underlaget/);
      assert.ok(await notice.evaluate(el => {
        const b = el.getBoundingClientRect();
        return b.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom
          && b.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
      }));
    } else {
      await notice.waitFor({ state: "detached" });
    }
    assert.equal(sent.length, before + 1, "The page must never retry a decision");
    return result.json();
  };
  // Simulate a different planner saving between the review and the click.
  const interrupted = async (control, endpoint, phone) => {
    await control.waitFor();
    const { revision } = await get(path);
    const saved = await post(path + "/changes", { revision, changes: [{ place: "p4", phone }] });
    await send(control, endpoint, 412, revision);
    assert.deepEqual(await get(path), saved);
    return saved.revision;
  };
  const take = choice(note, "Ta med");
  const accept = "proposals/" + offer(note) + "/take";
  const turnDown = choice("Anmäl ankomst", "Avslå");
  const reject = "proposals/" + offer("Anmäl ankomst") + "/reject";
  const comparison = page.locator(".jamforelse");
  const retry = page.getByRole("button", { name: "Försök jämföra igen" });
  await retry.waitFor();
  assert.equal(await comparison.count(), 0);
  assert.equal(await page.locator("#versions tr").count(), 1);
  await page.locator("#change-note").fill("Granska först");
  await retry.press("Enter");
  await comparison.locator("dl").waitFor();
  assert.equal(await page.locator("#change-note").inputValue(), "Granska först");
  assert.deepEqual(sent, []);
  await page.locator("#change-note").clear();
  assert.deepEqual(await comparison.locator("dd").allTextContents(), Array(6).fill("0"));
  await interrupted(take, accept, "317");
  await snapshot("forslag");
  await page.setViewportSize({ width: 320, height: 640 });
  const revised = await interrupted(turnDown, reject, "318");
  assert.deepEqual(await get(proposals), offers);
  assert.deepEqual(await notesLogged(), originalNotes);
  assert.deepEqual((await get(drift + "/now")).changes.map(c => c.proposal), ["waiting", "waiting"]);
  const withNote = await send(take, accept, 200, revised);
  await page.locator("#proposal-count").filter({ hasText: "1 väntar" }).waitFor();
  await send(turnDown, reject, 200, withNote.revision);
  await page.locator("#proposal-count").filter({ hasText: "0 väntar" }).waitFor();
  assert.deepEqual((await get(drift + "/now")).changes.map(c => c.proposal).sort(), ["rejected", "taken"]);
  await comparison.getByText("4103", { exact: true }).waitFor();
  assert.doesNotMatch(await comparison.innerText(), /7123/);
  assert.equal(await comparison.locator("dd").last().innerText(), "1");
  assert.equal(withNote.package.places.find(p => p.id === "p4").phone, "318");
  console.log("Versioner · två avbrutna svar, två nya val, Nu ser Ta med och Avslå");

  const long = (await get(path + "/check")).deviations[0];
  const leave = button(page.locator("#deviations li").filter({ hasText: long.message }), "Låt stå");
  const link = "deviations/" + encodeURIComponent(long.id);
  const later = await interrupted(leave, link + "/let-stand", "319");
  await snapshot("rimlighet");
  const kept = await send(leave, link + "/let-stand", 200, later);
  const open = async () => {
    const details = page.locator("#let-stand");
    await details.waitFor();
    if (!await details.evaluate(d => d.open)) await details.locator("summary").click();
  };
  await open();
  const undo = button(page.locator("#let-stand"), "Ta tillbaka");
  const again = await interrupted(undo, link + "/take-back", "320");
  assert.deepEqual((await get(path)).let_stand, kept.let_stand);
  await open();
  const restored = await send(undo, link + "/take-back", 200, again);
  assert.equal(restored.let_stand[long.id], undefined);
  console.log("Rimlighet · gamla val för Låt stå och Ta tillbaka stoppade, omprövning på den nya revisionen");

  // Move 538 two minutes to provoke a double-track question (PLAN-35).
  const shift = time => {
    const [hour, minute] = time.split(":").map(Number);
    const total = 60 * hour + minute + 2;
    return [Math.floor(total / 60) % 24, total % 60].map(n => String(n).padStart(2, "0")).join(":");
  };
  const changes = restored.package.trains.find(t => t.id === "t185").calls.flatMap(c =>
    ["arrival", "departure"].filter(field => c[field]).map(field => ({ call: c.id, field, value: shift(c[field]) })),
  );
  await post(path + "/changes", { revision: restored.revision, changes });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const double = button(page.locator("#double-track"), "Ja, dubbelspår");
  const question = (await get(path + "/check")).double_track[0];
  const questionPath = "double-track/" + question.section;
  const last = await interrupted(double, questionPath, "321");
  await snapshot("dubbel");
  const final = await send(button(page.locator("#double-track"), "Nej"), questionPath, 200, last);
  assert.equal(final.double_track_declined[question.section], question.fingerprint);
  assert.equal(final.package.places.find(p => p.id === "p4").phone, "321");
  assert.deepEqual(await get(path + "/versions/1"), pkg);
  assert.deepEqual(await notesLogged(), originalNotes);
  assert.equal((await get(drift + "/now")).run_key, running.run_key);
  assert.equal((await get(path + "/versions")).length, 1);
  assert.deepEqual(errors, []);
  console.log("Dubbelspår · gammalt Ja stoppat, nytt Nej gäller, samma körning och version 1");
  await post(drift + "/start", { meet: "provbanan", version: 1, expected_run: running.run_key });
} finally {
  await browser.close();
}
