// F8, PLAN-22, PLAN-38, H82. Use only a disposable Hub.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const plan = "/api/planering/1/meets";
const errors = [];
const snap = async (page, name) => {
  if (!process.env.PROV_BILDER) return;
  await mkdir(process.env.PROV_BILDER, { recursive: true });
  await page.screenshot({ path: join(process.env.PROV_BILDER, "vecka-" + name + ".png") });
};

try {
  const page = async (width) => {
    const tab = await browser.newPage({ baseURL, locale: "sv-SE", viewport: { width, height: 980 } });
    tab.setDefaultTimeout(30000);
    tab.on("pageerror", (e) => errors.push(e.message));
    const login = await tab.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
    assert.equal(login.status(), 200);
    return tab;
  };
  const writer = await page(1440);
  const review = await page(390);
  const get = async (path) => {
    const reply = await writer.request.get(path);
    assert.ok(reply.ok(), path + " " + reply.status());
    return reply.json();
  };
  const post = async (path, data, options = {}) => {
    const reply = await writer.request.post(path, { data, ...options });
    assert.ok(reply.ok(), path + " " + reply.status());
    return reply.json();
  };
  const created = await post(plan, {
    name: "Trafikveckan i Lekby", first_date: "2026-10-30", last_date: "2026-11-01",
  });
  const meet = created.meet.id;
  const path = plan + "/" + meet;
  const versions = "/planering/" + meet + "/versioner";
  const { source, review: compared } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  const initial = await post(path + "/sources/" + source.id + "/apply", compared);
  const drift = "/api/drift/1";
  const started = await writer.request.get(drift + "/now");
  assert.ok(started.status() === 404 || (await started.json()).meet_id === "provbanan");
  const first = initial.meet.traffic_week;
  const friday = { start_weekday: "fri", days: 3, runs_over_midnight: true };
  assert.deepEqual(first, { start_weekday: "mon", days: 6, runs_over_midnight: true });
  await post(path + "/versions", { revision: initial.revision });
  const previous = await get(plan);

  const open = async tab => {
    await tab.goto("/planering/" + meet + "/data");
    const week = tab.getByRole("region", { name: "Trafikvecka" });
    await week.waitFor();
    await week.evaluate(el => el.scrollIntoView({ block: "center" }));
    return week;
  };
  const [a, b] = await Promise.all([open(writer), open(review)]);
  const day = group => group.getByRole("combobox", { name: "Första trafikdag" });
  const duration = group => group.getByRole("combobox", { name: "Antal speldygn" });
  assert.equal(await duration(a).inputValue(), "6");
  assert.equal(await day(a).inputValue(), "mon");
  const save = async (tab, group, status) => {
    const [reply] = await Promise.all([
      tab.waitForResponse(r => new URL(r.url()).pathname === path + "/changes"),
      group.getByRole("button", { name: /^Spara/ }).press("Enter"),
    ]);
    assert.equal(reply.status(), status);
    return reply.request().postDataJSON().changes;
  };
  await day(a).focus();
  await day(a).press("End");
  await day(a).press("ArrowUp");
  await day(a).press("ArrowUp");
  assert.equal(await day(a).inputValue(), "fri");
  await duration(a).selectOption("3");
  assert.equal(await a.getByRole("button", { name: "Spara ändringen i Data" }).count(), 1);
  assert.match(await writer.locator("#row-count").innerText(), /1 osparad ändring/);
  await day(b).selectOption("sun");
  await b.getByRole("checkbox", { name: "Trafik över midnatt" }).press("Space");
  await snap(review, "egen");
  assert.equal(await review.evaluate(() => document.documentElement.scrollWidth), 390);
  await snap(writer, "plan");
  assert.deepEqual(await save(writer, a, 200), [{ traffic_week: friday }]);
  await save(review, b, 412);
  await review.locator("#changed-heading:focus").waitFor();
  const question = review.locator("#changed-fields");
  assert.deepEqual(await question.locator("strong").allTextContents(), [
    "fredag · 3 speldygn · trafik över midnatt", "söndag · 6 speldygn · ingen trafik över midnatt",
  ]);
  await snap(review, "granska");
  assert.ok(await b.getByRole("button", { name: /^Spara/ }).isDisabled());
  await question.getByRole("button", { name: "Behåll sparat" }).press("Enter");
  await question.waitFor({ state: "detached" });
  assert.equal(await day(b).inputValue(), "fri");
  assert.equal(await duration(b).inputValue(), "3");

  const reader = await browser.newPage({ baseURL, locale: "sv-SE", viewport: { width: 320, height: 844 } });
  reader.on("pageerror", e => errors.push(e.message));
  const read = await open(reader);
  assert.equal(await read.locator("input, select, button").count(), 0);
  assert.match(await read.innerText(), /fredag · 3 speldygn · trafik över midnatt/);
  assert.match(await read.innerText(), /måndag · 6 speldygn/);
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth), 320);
  await snap(reader, "las");
  await writer.goto(versions);
  await writer.locator("#publish:enabled").press("Enter");
  await writer.locator("#versions tr").filter({ hasText: "Version 2" }).waitFor();
  const one = await get(path + "/versions/1");
  const two = await get(path + "/versions/2");
  assert.deepEqual(one.meet.traffic_week, first);
  assert.deepEqual(two.meet.traffic_week, friday);
  assert.equal(two.meet.first_date, "2026-10-30");
  // Keep a third, unpublished default distinct from both.
  const draft = await get(path);
  await post(path + "/changes", { revision: draft.revision, changes: [
    { traffic_week: { ...friday, start_weekday: "tue" } },
  ] });
  const match = r => new URL(r.url()).pathname === drift + "/start";
  let starts = 0;
  writer.on("request", r => { if (match(r)) starts++; });
  const start = async (button, version, expected) => {
    const [response] = await Promise.all([writer.waitForResponse(match), button.press("Enter")]);
    assert.equal(response.status(), 201);
    const current = await get(drift + "/now");
    assert.deepEqual([current.meet_id, current.version, current.traffic_day, current.game_day], [meet, version, expected, 1]);
    return current;
  };
  if (started.status() === 404) {
    await writer.route("**" + plan, route => route.abort(), { times: 1 });
    await writer.goto("/drift?traff=" + meet + "&version=1");
    const retry = writer.locator("#no-meet").getByRole("button", { name: "Hämta träffarna igen" });
    await retry.waitFor();
    assert.ok(await retry.evaluate(el => el.getBoundingClientRect().height >= 44));
    await snap(writer, "trafflistan");
    assert.equal(await writer.locator("#first-choice, #start-meet").count(), 0);
    await retry.press("Enter");
    await writer.waitForFunction(v => document.querySelector("#first-choice")?.value === v, meet + ":1");
    const select = writer.locator("#first-choice");
    const days = writer.locator("#first-day");
    assert.equal(await days.inputValue(), "mon");
    await select.selectOption(meet + ":2");
    assert.equal(await days.inputValue(), "fri");
    await days.selectOption("sat");
    await select.selectOption(meet + ":1");
    assert.equal(await days.inputValue(), "mon");
    await select.selectOption(meet + ":2");
    await snap(writer, "nu");
    await start(writer.locator("#start-meet"), 2, "fri");
    console.log("Nu utan pågående trafik · dag för version 1 och 2 samt eget val");
    await post(drift + "/start", { version: 1, expected_run: (await get(drift + "/now")).run_key });
  }

  // Hold back a previous list as a new one arrives, to exercise the read order.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await writer.route("**" + plan, async route => {
    await held;
    await route.fulfill({ json: previous });
  }, { times: 1 });
  const sent = writer.waitForRequest(r => new URL(r.url()).pathname === plan);
  await writer.goto("/drift");
  const choose = async label => {
    await writer.locator("#change-meet", { hasText: label }).press("Enter");
    return writer.locator("#byt-traff");
  };
  await sent;
  const panel = await choose("Provbanan");
  const at = n => panel.getByRole("button", { name: new RegExp("Trafikveckan i Lekby version " + n) });
  await at(2).waitFor();
  const late = writer.waitForResponse(r => new URL(r.url()).pathname === plan);
  release();
  await late;
  await writer.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.match(await at(1).innerText(), /start måndag/);
  assert.match(await at(2).innerText(), /start fredag/);
  await at(2).focus();
  await snap(writer, "byt");
  const old = await start(at(2), 2, "fri");
  await choose("Trafikveckan i Lekby");
  const restart = panel.locator("#restart-meet");
  await restart.press("Enter");
  const selectDay = panel.getByRole("combobox", { name: "Trafikdag" });
  await selectDay.selectOption("sun");
  assert.equal(await restart.textContent(), "Börja om med samma träff");
  await restart.press("Enter");
  assert.equal((await get(drift + "/now")).run_key, old.run_key);
  const changed = await start(restart, 2, "sun");
  assert.notEqual(changed.run_key, old.run_key);
  await writer.locator("#change-meet").press("Enter");
  await panel.getByRole("status").filter({ hasText: "söndag" }).waitFor();
  assert.equal(await selectDay.inputValue(), "");
  await start(at(1), 1, "mon");
  assert.equal(starts, started.status() === 404 ? 4 : 3);
  assert.deepEqual(await get(path + "/versions/2"), two);
  assert.deepEqual(errors, []);
  console.log("Trafikvecka · två planerare, läsare, sent svar, måndag i version 1, fredag i 2, söndag vid omstart och tisdag i utkastet.");
  await post(drift + "/start", { version: 1, expected_run: (await get(drift + "/now")).run_key });
} finally {
  await browser.close();
}
