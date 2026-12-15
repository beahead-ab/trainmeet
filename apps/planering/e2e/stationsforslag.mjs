// H28, PLAN-16 and PLAN-38. Use a disposable Hub with an active Provbana.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const api = "/api/drift/1";
const plan = "/api/planering/1/meets";
const station = "/api/station/1";
const errors = [];
const snap = async (page, name) => {
  if (!process.env.PROV_BILDER) return;
  await mkdir(process.env.PROV_BILDER, { recursive: true });
  await page.screenshot({ path: join(process.env.PROV_BILDER, "station-" + name + ".png") });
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
  const first = await get(api + "/now");
  assert.equal(first.meet_id, "provbanan");
  const created = await post(plan, {
    name: "Lekby moduldagar", first_date: "2026-10-30", last_date: "2026-11-01",
  });
  const meet = created.meet.id;
  const path = plan + "/" + meet;
  const versions = "/planering/" + meet + "/versioner";
  const { source, review: compared } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  const initial = await post(path + "/sources/" + source.id + "/apply", compared);
  await post(path + "/versions", { revision: initial.revision });
  await post(api + "/start", { meet, version: 1, expected_run: first.run_key });
  const running = await get(api + "/now");
  const version = await get(path + "/versions/1");
  const outside = {
    format: "trainmeet.station-outside/1", station_id: "lekby-tkl", name: "Lekby",
    tracks: [{ id: "1", label: "Spår 1" }, { id: "2", label: "Spår 2" }, { id: "lok", label: "Lokspåret" }],
    exits: [{ id: "v", side: "left", name: "Västra" }, { id: "o", side: "right", name: "Östra" }],
  };
  const place = version.places.find((p) => p.name === "Lekby");
  assert.ok(place && !place.station);
  assert.equal(version.sections.length, 17);
  assert.ok(version.sections.every(s => s.side_at_a && s.side_at_b));
  const offers = path + "/station-proposals";
  const code = (await get(api + "/connect")).code;
  const client = await post(station + "/connect", {
    kind: "tkl", name: "TKL Lekby", software: "Simulerad TKL", outside, wants: [place.id], code,
  });
  assert.deepEqual(await get(offers), []);
  await post(api + "/clients/approve", { client_id: client.client_id, places: [place.id] });
  const [offer] = await get(offers);
  assert.equal(offer.place, place.id);
  assert.equal((await get(path)).revision, initial.revision);
  await review.goto(versions);
  const row = review.locator("#proposals li").filter({ hasText: "Koppla stationen till Lekby" });
  const take = row.locator("button:enabled").filter({ hasText: "Ta med i version 2" });
  await take.waitFor();
  await row.locator("summary").press("Enter");
  await row.getByText(/Lokspåret/).waitFor();
  for (const width of [1440, 390, 320]) {
    await review.setViewportSize({ width, height: 980 });
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const widths = await row.evaluate((el) => [
      document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
    ]);
    assert.deepEqual(widths, [0, 0]);
    const heights = await row.locator("button, summary").evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().height));
    assert.ok(heights.length === 3 && heights.every((h) => h >= 44), width + " px: " + heights);
    await snap(review, "forslag-" + width);
  }
  // Another planner saves while the proposal is open. No implicit retry.
  const newer = await post(path + "/changes", {
    revision: initial.revision, changes: [{ place: place.id, phone: "317" }],
  });
  const choose = async (expected) => {
    const reply = review.waitForResponse((response) =>
      new URL(response.url()).pathname === offers + "/" + offer.id + "/take");
    await take.press("Enter");
    assert.equal((await reply).status(), expected);
  };
  await choose(412);
  await review.locator("#message").filter({ hasText: "Granska det nya underlaget" }).waitFor();
  await review.getByText(new RegExp("utkastets revision " + newer.revision)).first().waitFor();
  await take.waitFor();
  assert.equal((await get(offers))[0].status, "waiting");
  assert.equal((await get(path)).stations.length, 0);
  // The new data must be visible alongside the choice, even away from the top of the page.
  const currentPlace = row.locator(".nytt-underlag:focus").filter({ hasText: "leknummer 317" });
  await currentPlace.waitFor();
  assert.match(await currentPlace.innerText(), /Ingen station kopplad/);
  const target = await currentPlace.getByRole("link", { name: "Granska Lekby i Data" }).getAttribute("href");
  assert.equal(target, "/planering/" + meet + "/data?block=places&sok=Lekby");
  assert.equal(await currentPlace.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 200 && rect.bottom < innerHeight && document.documentElement.scrollWidth <= innerWidth;
  }), true);
  await snap(review, "nytt-underlag");
  await choose(200);
  await review.locator("#proposal-history").filter({ hasText: "1 medtaget" }).waitFor();
  const taken = await get(path);
  const question = taken.questions.find((q) => q.cause === "station_track");
  assert.ok(question);
  const chosen = question.alternatives.find((value) => value.value === "lok");
  await writer.goto("/planering/" + meet + "/data?block=check&sok=Lekby");
  await writer.locator("tbody tr").filter({ hasText: question.message }).first().click();
  const choice = writer.locator("#detail .att-kolla").filter({ hasText: question.message })
    .getByRole("button", { name: chosen.label, exact: true });
  await choice.waitFor();
  await snap(writer, "spar");
  const answer = writer.waitForResponse((response) => new URL(response.url()).pathname === path + "/answers");
  await choice.click();
  assert.equal((await answer).status(), 200);
  await writer.goto(versions);
  await writer.locator("#publish:enabled").click();
  await writer.locator("#versions tr").filter({ hasText: "Version 2" }).waitFor();
  const second = await get(path + "/versions/2");
  const connected = second.places.find((p) => p.id === place.id);
  assert.equal(connected.phone, "317");
  assert.equal(connected.station.outside.station_id, outside.station_id);
  assert.equal(connected.station.track_map.L, "lok");
  const west = second.sections.find(s => s.place_b === place.id);
  const east = second.sections.find(s => s.place_a === place.id);
  assert.deepEqual(connected.station.exit_map, { [west.id]: "v", [east.id]: "o" });
  assert.equal(west.side_at_b, "left");
  assert.equal(east.side_at_a, "right");
  await writer.goto("/planering/" + meet + "/data?block=sections&sok=Lekby");
  const rows = writer.locator('[aria-labelledby="block-sections"] tbody');
  await rows.getByText("Lekby · Västra", { exact: true }).waitFor();
  assert.match(await rows.innerText(), /Lekby · Östra/);
  await snap(writer, "utfarter");
  await writer.goto("/planering/" + meet + "/bana");
  await writer.getByRole("button", { name: /^Sträcka .*Lekby – Gårdsjö/ }).press("Enter");
  assert.match(await writer.locator("#section-exits").innerText(), /Lekby · höger · Östra/);
  await snap(writer, "hoger");
  assert.deepEqual(await get(path + "/versions/1"), version);
  const current = await get(api + "/now");
  assert.equal(current.run_key, running.run_key);
  assert.equal(current.version, 1);
  // A second station and an ordinary proposal share the list, but not a decision.
  const other = version.places.find((p) => p.name === "Rotebro");
  const extra = await post(station + "/connect", {
    kind: "tkl", name: "TKL Rotebro", software: "Simulerad TKL", wants: [other.id],
    code: (await get(api + "/connect")).code,
    outside: { ...outside, name: "Rotebro", station_id: "rote" },
  });
  await post(api + "/clients/approve", { client_id: extra.client_id, places: [other.id] });
  const train = version.trains.find((t) => t.number === "4103");
  const text = "Läs tillägget vid ankomst";
  await post(api + "/changes", { change: { kind: "note", train: train.id, text } });
  const reader = await browser.newPage({ baseURL, locale: "sv-SE", viewport: { width: 390, height: 900 } });
  reader.on("pageerror", (e) => errors.push(e.message));
  // Failure on the new route must not hide an ordinary change. A previous Hub has no route.
  const failedOffers = "**" + offers;
  await reader.route(failedOffers, (route) => route.fulfill({ status: 503, json: { detail: "Tillfälligt fel" } }));
  await reader.goto(versions);
  await reader.getByText("Kunde inte hämta stationsförslagen", { exact: false }).waitFor();
  await reader.locator("#proposals li").filter({ hasText: text }).waitFor();
  assert.equal(await reader.locator("#proposal-count").innerText(), "");
  await reader.unroute(failedOffers);
  await reader.route(failedOffers, (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await reader.reload();
  await reader.locator("#proposal-count").filter({ hasText: "1 väntar" }).waitFor();
  assert.match(await reader.locator("#proposals").innerText(), /Läs tillägget vid ankomst/);
  await reader.unroute(failedOffers);
  await reader.goto(versions);
  const two = (tab) => tab.locator("#proposal-count").filter({ hasText: "2 väntar" });
  await two(reader).waitFor();
  assert.equal(await reader.locator("#proposals button").count(), 0);
  await reader.close();
  await review.reload();
  await two(review).waitFor();
  const active = review.locator("#proposals li");
  const otherRow = active.filter({ hasText: "Koppla stationen till Rotebro" });
  await otherRow.getByRole("button", { name: "Avslå" }).click();
  await review.locator("#proposal-history").filter({ hasText: "1 avslaget" }).waitFor();
  assert.equal(await active.count(), 1);
  assert.match(await active.innerText(), /Läs tillägget vid ankomst/);
  assert.equal((await get(path + "/proposals"))[0].status, "waiting");
  const byPlace = new Map((await get(offers)).map((item) => [item.place, item.status]));
  assert.equal(byPlace.get(other.id), "rejected");
  assert.equal(byPlace.get(place.id), "taken");
  assert.deepEqual(await get(path + "/versions/2"), second);
  assert.deepEqual(errors, []);
  await post(api + "/start", { meet: "provbanan", version: 1, expected_run: current.run_key });
  console.log("Lekby · godkänd utsida, två planerare, nytt val, spår L, båda utfarterna och telefon 317 i version 2, version 1 körs vidare");
} finally {
  await browser.close();
}
