// #314. One published plan, two independent web boxes and the dispatcher's three views.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { machineLanguage } from "./grundsprak.mjs";
import { versionChange } from "./resa-version.mjs";
import { allChanges } from "./resa-andringar.mjs";
import { failureNotice } from "./resa-fel.mjs";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const api = "/api/drift/1";
const plan = "/api/planering/1/meets";
let step = "Öppna övningen";
const stage = name => { step = name; };
const errors = [];
const snap = async (tab, name) => {
  if (!process.env.PROV_BILDER) return;
  await mkdir(process.env.PROV_BILDER, { recursive: true });
  await tab.screenshot({ path: join(process.env.PROV_BILDER, "resa-" + name + ".png") });
};
async function exercise() {
  const office = await browser.newContext({ locale: "sv-SE", baseURL, viewport: { width: 1440, height: 1000 } });
  const tab = async (context = office) => {
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  const post = async (path, options) => {
    const r = await office.request.post(path, options);
    if (!r.ok()) throw new Error(path + " " + r.status() + " " + (await r.text()).slice(0, 200));
    return r;
  };
  const get = async (path) => {
    const r = await office.request.get(path);
    assert.ok(r.ok(), path + " " + r.status());
    return r.json();
  };
  await post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
  await machineLanguage(browser, baseURL, office);
  const before = await get(api + "/now");
  assert.equal(before.meet_id, "provbanan");
  stage("Läs och publicera planen");
  const created = await (
    await post(plan, {
      data: {
        name: "Resan " + Date.now(),
        first_date: "2026-10-30",
        last_date: "2026-11-01",
      },
    })
  ).json();
  const meet = created.meet.id;
  const path = plan + "/" + meet;
  const { source, review } = await (
    await post(path + "/sources", {
      data: await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
      params: { name: "varnamo.json.gz" },
      headers: { "Content-Type": "application/octet-stream" },
    })
  ).json();
  await post(path + "/sources/" + source.id + "/apply", { data: review });
  const planning = await tab();
  await planning.goto("/planering/" + meet + "/versioner");
  await planning.locator("#publish:enabled").click();
  const row = planning.locator("#versions tr").filter({ hasText: "Version 1" });
  await row.waitFor();
  const [version] = await get(path + "/versions");
  const pkg = await get(path + "/versions/1");
  assert.equal(await row.locator(".kod").getAttribute("title"), version.checksum);
  const trip = pkg.trains.find((t) => t.number === "4103");
  const [from, to] = trip.calls;
  const place = (id) => pkg.places.find((p) => p.id === id).name;
  assert.deepEqual(
    trip.calls.map((c) => [place(c.place), c.departure, c.arrival, c.track]),
    [
      ["Nättelund", "17:50", null, "3"],
      ["Rotebro", null, "18:04", "3"],
    ],
  );
  await post(api + "/start", {
    data: { meet, version: version.number, expected_run: before.run_key, traffic_day: "fri" },
  });
  if (process.argv.includes("--andringar")) {
    await planning.close();
    stage("Prova driftändringarna");
    const run = await allChanges({ nu: await tab(), get, path, api, trip, pkg });
    assert.deepEqual(errors, []);
    await post(api + "/start", { data: { meet: "provbanan", version: 1, expected_run: run } });
    return;
  }
  stage("Ställ in 17.50 och öppna trafikledningen");
  await post(api + "/clock", { data: { action: "jump", time: from.departure } });
  const current = await get(api + "/now");
  assert.notEqual(current.run_key, before.run_key);
  assert.equal(current.clock.time, "17:50");
  assert.equal(current.clock.running, false);
  const { code } = await get(api + "/connect");
  const [clients, nu, log] = await Promise.all([tab(), tab(), tab()]);
  await Promise.all([clients.goto("/drift/klienter"), nu.goto("/drift"), log.goto("/drift/logg")]);
  await nu.getByRole("group", { name: "Visa trafik" }).getByRole("button", { name: /^Tåg/ }).first().click();
  const leg = nu.locator("#legs tr").filter({ has: nu.getByText("4103", { exact: true }) });
  await leg.scrollIntoViewIfNeeded();
  await log.getByRole("searchbox", { name: "Sök i loggen" }).fill(trip.number);
  const box = async (name, place, station, width) => {
    const page = await tab(await browser.newContext({ locale: "sv-SE", baseURL, viewport: { width, height: 900 } }));
    await page.goto("/box");
    await page.locator("#name").fill(name);
    await page.locator("#code").fill(code);
    await page.locator("#login-form button").click();
    await page.locator("#lcd").waitFor();
    const waiting = clients.locator("#waiting-clients li").filter({ hasText: name });
    await waiting.getByLabel("Driftplats för " + name, { exact: true }).selectOption(place);
    await waiting.getByRole("button", { name: "Tilldela", exact: true }).click();
    await page.locator("#box-name").filter({ hasText: station }).waitFor();
    return page;
  };
  stage("Tilldela Nättelund");
  const a = await box("Box A", from.place, "Nättelund", 390);
  stage("Tilldela Rotebro");
  const b = await box("Box B", to.place, "Rotebro", 920);
  const route = [from.place, to.place];
  const events = [
    ["clearance.requested", "Klarering begärd", 0],
    ["clearance.answered", "Klart givet", 1],
    ["train.departed", "Avgång", 0],
    ["train.arrived", "Ankomst spår 3", 1],
  ];
  const observe = async (count, state, label) => {
    await leg.locator("." + state).waitFor();
    assert.deepEqual(await leg.locator("td").allInnerTexts(), [
      trip.number,
      "Nättelund → Rotebro",
      from.departure,
      to.arrival,
      label,
      to.track,
    ]);
    const now = await get(api + "/now");
    assert.equal(now.run_key, current.run_key);
    assert.deepEqual([now.meet_id, now.version, now.traffic_day], [meet, version.number, "fri"]);
    const tripLeg = now.legs.find((l) => l.leg === from.id);
    assert.deepEqual([tripLeg.state, tripLeg.from_place, tripLeg.to_place, tripLeg.track], [state, ...route, to.track]);
    if (count) {
      await log
        .locator("#log tr")
        .filter({ hasText: events[count - 1][1] })
        .first()
        .waitFor();
      const seen = await log.locator("#log tr").allInnerTexts();
      assert.equal(seen.length, count);
      events.slice(0, count).forEach(([, message, side], i) => {
        for (const word of [trip.number, message, place(route[side]), side ? "Box B" : "Box A"]) {
          assert.ok(seen[count - 1 - i].includes(word), word + " saknas i " + seen[count - 1 - i]);
        }
      });
    }
    await leg.scrollIntoViewIfNeeded();
    await snap(nu, state);
  };
  const press = async (page) => {
    const [sent] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/keys")), page.keyboard.press("Enter")]);
    const ack = await sent.json();
    assert.equal(ack.status, "accepted", ack.reason);
    return ack.frame;
  };
  const lcd = (page, text) =>
    page.waitForFunction((value) => document.querySelector("#lcd")?.getAttribute("aria-label")?.includes(value), text);
  stage("Planerat tåg 4103");
  await observe(0, "planned", "Ej begärd");
  stage("Begär klarering");
  await a.keyboard.type(trip.number);
  await press(a);
  await lcd(b, "4103?Nlu");
  await observe(1, "requested", "Begärd");
  stage("Ge klart");
  await press(b);
  await lcd(a, "R<4103");
  await observe(2, "cleared", "Klar att avgå");
  stage("Anmäl avgång");
  await press(a);
  await lcd(b, "4103◀Nlu");
  await observe(3, "on_the_way", "På väg");
  await snap(a, "avgang");
  await snap(b, "inkommande");
  // The slot already has a train. The dispatcher can still receive 4103.
  stage("Anmäl ankomst på upptaget spår");
  const arrived = await press(b);
  assert.equal(arrived.lines[0].trim(), "4103 UPPT SPÅR");
  assert.equal(arrived.keys["#"].acts, false);
  assert.match(arrived.status, /# stänger meddelandet/);
  await b.locator("#status").filter({ hasText: arrived.status }).waitFor();
  await lcd(a, "4103 MOTTAGET");
  await Promise.all([snap(a, "kvitto"), snap(b, "ankomst")]);
  await observe(4, "arrived", "Framme");
  stage("Kontrollera klienter, logg och version 1");
  const boxes = await get(api + "/clients");
  assert.equal(boxes.length, 2);
  for (const [i, name] of ["Box A", "Box B"].entries()) {
    const box = boxes.find((c) => c.name === name);
    assert.deepEqual(box.places, [route[i]]);
    assert.ok(box.in_contact);
    const client = clients.locator(".klientrad").filter({ hasText: name });
    await client.getByText("Ansluten", { exact: true }).waitFor();
    assert.ok((await client.innerText()).includes(place(route[i])));
  }
  const journal = (await get(api + "/log")).filter((e) => e.train === trip.id).reverse();
  assert.equal(journal.length, 4);
  events.forEach(([kind, , side], i) => {
    const { actor, data, ...entry } = journal[i];
    assert.deepEqual([entry.meet_id, entry.version, entry.kind, entry.place], [meet, 1, kind, route[side]]);
    assert.equal(actor.id, boxes.find((c) => c.places.includes(entry.place)).client_id);
    assert.equal(data.leg_at_event.train_number, trip.number);
  });
  assert.equal(journal[3].data.track, to.track);
  await planning.reload();
  await row.waitFor();
  assert.equal(await planning.locator("#versions tr").count(), 1);
  assert.equal(await row.locator(".kod").getAttribute("title"), version.checksum);
  assert.deepEqual(await get(path + "/versions/1"), pkg);
  await row.scrollIntoViewIfNeeded();
  await Promise.all([snap(clients, "klienter"), snap(log, "logg"), snap(planning, "version")]);
  assert.deepEqual(errors, []);
  console.log("4103 Nättelund–Rotebro · två webbboxar, fem lägen i Nu, fyra händelser och oförändrad planversion 1");
  stage("Starta om övningen");
  await Promise.all([a.close(), b.close(), clients.close(), nu.close(), log.close()]);
  await post(api + "/start", {
    data: { meet, version: 1, expected_run: current.run_key, traffic_day: "fri" },
  });
  const practice = await get(api + "/now");
  assert.notEqual(practice.run_key, current.run_key);
  stage("Öppna resan för versionsbyte");
  await versionChange({ nu: await tab(), planning, get, path, api, trip, pkg, snap, stage });
  assert.deepEqual(errors, []);
  stage("Återgå till Provbanan");
  await post(api + "/start", { data: { meet: "provbanan", version: 1, expected_run: practice.run_key } });
}

try {
  await exercise();
} catch (error) {
  if (process.env.GITHUB_ACTIONS === "true") console.error(failureNotice(step, error));
  throw error;
} finally {
  await browser.close();
}
