// PLAN-26, PLAN-38. Use only a disposable Hub.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const plan = "/api/planering/1/meets";
const errors = [];
const snap = async (page, name) => {
  if (!process.env.PROV_BILDER) return;
  await mkdir(process.env.PROV_BILDER, { recursive: true });
  await page.screenshot({ path: join(process.env.PROV_BILDER, "standard-" + name + ".png") });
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
    name: "Standardspår i Lekby", first_date: "2026-10-30", last_date: "2026-11-01",
  });
  const meet = created.meet.id;
  const path = plan + "/" + meet;
  const versions = "/planering/" + meet + "/versioner";
  const { source, review: compared } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  const initial = await post(path + "/sources/" + source.id + "/apply", compared);
  const here = (pkg) => pkg.places.find(p => p.name === "Lekby");
  const place = here(initial.package);
  await post(path + "/changes", { revision: initial.revision, changes: [{ place: place.id, phone: "317" }] });
  const open = async (tab) => {
    await tab.goto("/planering/" + meet + "/data?block=places&sok=Lekby");
    const row = tab.locator('[aria-labelledby="block-places"] tbody tr').filter({ hasText: "Lekby" });
    await row.press("Enter");
    const list = tab.locator("#detail .standardval");
    await list.waitFor();
    return list;
  };
  const change = async (tab, status) => {
    const [sent] = await Promise.all([
      tab.waitForResponse(r => new URL(r.url()).pathname === path + "/changes" && r.request().method() === "POST"),
      tab.locator("#save").click(),
    ]);
    assert.equal(sent.status(), status);
    return sent.request().postDataJSON().changes;
  };
  const add = async (list, track, type = "", direction = "") => {
    await list.getByRole("combobox", { name: "Spår", exact: true }).selectOption(track);
    await list.getByRole("combobox", { name: "Tågslag", exact: true }).selectOption(type);
    await list.getByRole("combobox", { name: "Färdriktning", exact: true }).selectOption(direction);
    await list.getByRole("button", { name: "Lägg till i listan" }).press("Enter");
  };

  const own = await open(writer);
  const other = await open(review);
  await own.locator("summary").press("Enter");
  await other.locator("summary").click();
  await add(other, "L");
  await add(own, "1");
  await add(own, "2", "X", "right");
  await own.getByRole("combobox", { name: "Spår", exact: true }).selectOption("2");
  await own.getByText("Valet finns redan i listan.").waitFor();
  assert.ok(await own.getByRole("button", { name: "Lägg till i listan" }).isDisabled());
  await add(own, "L", "X", "left");
  await own.getByRole("button", { name: /^Flytta upp Spår 2/ }).press("Space");
  await own.getByRole("button", { name: /^Flytta ned Spår 1/ }).click();
  await own.getByRole("button", { name: /^Ta bort Spår 1/ }).click();
  await writer.locator("#undo").click();
  assert.equal(await own.locator("li").count(), 3);
  await writer.locator("#redo").click();
  assert.equal(await own.locator("li").count(), 2);
  await writer.locator("#undo").click();
  const labels = ["Spår 2 · X · åt höger", "Spår L · X · åt vänster", "Spår 1 · alla tågslag · båda håll"];
  assert.deepEqual(await own.locator("li span").allTextContents(), labels);
  await own.locator("summary").click();
  await writer.evaluate(() => window.scrollTo(0, 0));
  await snap(writer, "ordning");
  const changes = await change(writer, 200);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].defaults_at, place.id);
  assert.deepEqual(changes[0].default_tracks.map(r => r.track), ["2", "L", "1"]);
  await change(review, 412);
  await review.locator("#changed-heading:focus").waitFor();
  const conflict = review.locator("#changed-fields");
  assert.deepEqual(await conflict.locator("strong").allTextContents(), [labels.join(", "), "Spår L · alla tågslag · båda håll"]);
  assert.ok(await review.locator("#save").isDisabled());
  await snap(review, "granska");
  await conflict.getByRole("button", { name: "Behåll sparat" }).click();
  await conflict.waitFor({ state: "detached" });
  assert.deepEqual(await other.locator("li span").allTextContents(), labels);
  await writer.goto(versions);
  await writer.locator("#publish:enabled").click();
  await writer.locator("#versions tr").filter({ hasText: "Version 1" }).waitFor();
  const frozen = await get(path + "/versions/1");
  assert.equal(here(frozen).phone, "317");
  assert.deepEqual(here(frozen).default_tracks.map(r => r.track), ["2", "L", "1"]);
  assert.deepEqual(frozen.trains, initial.package.trains);
  const reader = await browser.newPage({ baseURL, locale: "sv-SE", viewport: { width: 320, height: 844 } });
  reader.on("pageerror", e => errors.push(e.message));
  const shown = await open(reader);
  assert.deepEqual(await shown.locator("li span").allTextContents(), labels);
  assert.equal(await shown.locator("button,select").count(), 0);
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth), 320);
  await shown.evaluate(el => el.scrollIntoView({ block: "center" }));
  await snap(reader, "las");
  // PLAN-25. Real import and source filtering as a reader. No access to the file.
  for (const width of [320, 1440]) {
    await reader.setViewportSize({ width, height: width === 320 ? 844 : 980 });
    await reader.goto("/planering/" + meet + "/data?block=sources");
    const file = reader.locator('[aria-labelledby="block-sources"] tbody tr').filter({ hasText: source.filename });
    await file.press("Enter");
    assert.equal(await file.getByRole("link").count(), 0);
    const count = frozen.trains.reduce((n, train) => n + train.calls.length, 0);
    const label = new Intl.NumberFormat("sv-SE").format(count);
    const show = reader.getByRole("button", { name: "Visa " + label + " tågbesök" });
    await show.evaluate(el => el.scrollIntoView({ block: "center" }));
    assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth), width);
    if (width === 1440) await reader.evaluate(() => scrollTo(0, 0));
    await snap(reader, "kalla-" + width);
    await show.press("Enter");
    assert.equal(await reader.locator("#filter-source").inputValue(), source.id);
    assert.ok((await reader.locator("#block-calls").textContent()).includes(label + " av " + label));
    await reader.locator('[aria-labelledby="block-calls"] tbody tr:focus').waitFor();
  }
  // A changed source must explain what it would drop before the planner accepts it.
  const updated = JSON.parse(gunzipSync(await readFile("integrationer/tests/fixtures/varnamo.json.gz")).toString());
  const lekby = updated.Timetable.Layout.OperationLocations.$values.find(p => p.Name === "Lekby");
  lekby.Tracks.$values.find(t => t.Number === "L").Number = "Last";
  await open(writer);
  await writer.locator("#add-source").press("Enter");
  await writer.locator("#file").setInputFiles({
    name: "lekby-ny.json.gz", mimeType: "application/gzip", buffer: gzipSync(JSON.stringify(updated)),
  });
  const lost = writer.locator("#left-out li").filter({ hasText: "Standardspår L i Lekby följer inte med. Spåret saknas." });
  await lost.waitFor();
  const draft = await get(path);
  assert.deepEqual(here(draft.package).default_tracks.map(r => r.track), ["2", "L", "1"]);
  await lost.evaluate(el => el.scrollIntoView({ block: "center" }));
  await snap(writer, "ny-fil");
  const [applied] = await Promise.all([
    writer.waitForResponse(r => new URL(r.url()).pathname.endsWith("/apply") && r.request().method() === "POST"),
    writer.locator("#apply:enabled").press("Enter"),
  ]);
  assert.equal(applied.status(), 200);
  const after = await get(path);
  assert.equal(here(after.package).phone, "317");
  assert.deepEqual(here(after.package).default_tracks.map(r => r.track), ["2", "1"]);
  assert.ok(after.report.left_out.includes("Standardspår L i Lekby följer inte med. Spåret saknas."));
  assert.deepEqual(await get(path + "/versions/1"), frozen);
  const remaining = await open(writer);
  assert.deepEqual(await remaining.locator("li span").allTextContents(), [labels[0], labels[2]]);
  assert.deepEqual(errors, []);
  console.log("Lekby · ordningen 2, L och 1 i paketet. Två planerare, omval, 317 kvar, läsning vid 320 pixlar och besked om L före ny import.");
} finally {
  await browser.close();
}
