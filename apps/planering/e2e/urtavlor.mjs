// F13 and PLAN-38. Two sessions share an isolated draft. No licensed artwork.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const [square, platform] = execFileSync("python3", ["apps/planering/e2e/urtavlor.py"], { encoding: "utf8" })
  .trim().split("\n").map(line => Buffer.from(line, "base64"));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const loggedIn = async () => {
    const context = await browser.newContext({ baseURL, locale: "sv-SE", viewport: { width: 390, height: 900 } });
    const login = await context.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
    assert.equal(login.status(), 200);
    return context;
  };
  const page = await (await loggedIn()).newPage();
  const writer = (await loggedIn()).request;
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const ok = async request => {
    const result = await request;
    assert.ok(result.ok(), result.url() + " " + result.status());
    return result.json();
  };
  const post = (url, data) => ok(writer.post(url, { data }));
  const file = (url, data, params) => ok(writer.post(url, {
    data, params, headers: { "Content-Type": "application/octet-stream" },
  }));
  const get = url => ok(writer.get(url));
  const meetings = "/api/planering/1/meets";
  const { meet } = await post(meetings, { name: "Klockprov", first_date: "2026-10-30", last_date: "2026-11-01" });
  const plan = meetings + "/" + meet.id;
  const { source, review } = await file(plan + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"), { name: "varnamo.json.gz" });
  await post(plan + "/sources/" + source.id + "/apply", review);
  const faces = plan + "/clock-faces";
  const name = "lekby.tmclock";
  const change = async data => {
    const { revision, fingerprint } = await file(faces + "/check", data, { name });
    return file(faces, data, { name, revision, fingerprint, approved: "lekby", rights: true });
  };
  const screenshot = async title => {
    if (!process.env.PROV_BILDER) return;
    await mkdir(process.env.PROV_BILDER, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.PROV_BILDER, "urtavla-" + title + ".png"), animations: "disabled" });
  };
  const preview = page.locator("#godkann-klocka");
  const checkbox = preview.locator("li input");
  const rights = page.locator("#ratt");
  const button = label => page.getByRole("button", { name: label, exact: true });
  const add = button("Lägg in de godkända");
  const style = button("Använd som klockans stil");
  const remove = button("Ta bort");
  const sent = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith(plan + "/clock")) sent.push(r);
  });
  const reviewFile = async (data, text) => {
    await page.locator("#klockfil").setInputFiles({ name, mimeType: "application/zip", buffer: data });
    await preview.filter({ hasText: text }).locator("#godkann-rubrik:focus").waitFor();
    // Lekby has no dark artwork. Both samples need the regular dial and all three hands.
    const samples = preview.getByRole("img", { name: new RegExp(text) });
    assert.equal(await samples.count(), 2);
    const layers = await samples.evaluateAll(clocks => clocks.map(clock =>
      [...clock.querySelectorAll("image")].map(image => image.getAttribute("href"))));
    assert.equal(layers[0].length, 4);
    assert.ok(layers[0].every(src => src?.startsWith("data:image/")));
    assert.ok(layers[0].every((src, index) => src === layers[1][index]));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await add.isDisabled());
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await rights.isChecked(), false);
    await checkbox.press("Space");
    assert.ok(await add.isDisabled());
    await rights.press("Space");
    assert.ok(await add.isEnabled());
  };
  const act = async (control, url, expected, revision) => {
    const before = sent.length;
    const wait = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === url);
    await control.press("Enter");
    const result = await wait;
    assert.equal(result.status(), expected);
    const shown = url === faces ? Number(new URL(result.url()).searchParams.get("revision"))
      : result.request().postDataJSON().revision;
    assert.equal(shown, revision);
    if (expected === 412) {
      const current = (await get(plan)).revision;
      const notice = page.locator("#klockbesked:focus").filter({ hasText: "revision " + current });
      await notice.waitFor();
      assert.equal(await preview.count(), 0);
      assert.ok(await notice.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom
          && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
      }));
    }
    assert.equal(sent.length, before + 1);
    return result.json();
  };

  const current = await change(square);
  await page.goto("/planering/" + meet.id + "/klockan");
  await page.locator(".klockrubrik").filter({ hasText: "Klockprov" }).waitFor();
  await page.locator("#klockans-stil").filter({ hasText: "Klockans stil i utkastet" }).waitFor();
  const face = page.locator("#klocka-lekby");
  await face.filter({ hasText: "Torget" }).waitFor();
  const look = (name) => button("Visa urtavla · " + name).press("Enter");
  const sample = face.getByRole("img", { name: /Torget/ });
  await look("Torget");
  await sample.last().waitFor();
  assert.equal(await sample.count(), 2);
  await button("Dölj urtavla · Torget").press("Enter");
  assert.equal(await sample.count(), 0);
  assert.equal(sent.length, 0);
  await reviewFile(platform, "Perrongen");
  // A file change with the same id must clear both confirmations.
  await reviewFile(square, "Torget");
  assert.match(await preview.innerText(), /Samma urtavla finns redan/);
  const updated = await change(platform);
  const right = await get(faces);
  await act(add, faces, 412, current.revision);
  await face.filter({ hasText: "Perrongen" }).waitFor();
  assert.deepEqual(await get(faces), right);
  assert.deepEqual(await get(plan), updated);
  await screenshot("ny");
  // A preview of an older revision cannot show another face with the same id.
  const replacement = await change(square);
  await look("Perrongen");
  await page.locator("#klockbesked:focus").filter({ hasText: "revision " + replacement.revision }).waitFor();
  await face.filter({ hasText: "Torget" }).waitFor();
  assert.equal(await face.getByRole("img").count(), 0);
  await look("Torget");
  await sample.last().waitFor();
  assert.deepEqual(await get(plan), replacement);
  const restored = await change(platform);
  await page.reload();
  await face.filter({ hasText: "Perrongen" }).waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  const again = await change(square);
  await act(remove, faces + "/remove", 412, restored.revision);
  await face.filter({ hasText: "Torget" }).waitFor();
  assert.deepEqual(await get(plan), again);
  await screenshot("kvar");
  const last = await change(platform);
  await act(style, plan + "/clock-style", 412, again.revision);
  await face.filter({ hasText: "Perrongen" }).waitFor();
  assert.deepEqual(await get(plan), last);
  console.log("Klockan · äldre intyg, borttagning och stilval stoppade, rätt urtavla kvar");

  await page.setViewportSize({ width: 390, height: 900 });
  await reviewFile(square, "Torget");
  assert.match(await preview.innerText(), /Ersätter den som redan finns/);
  await screenshot("granska");
  assert.ok(await add.evaluate(b => b.getBoundingClientRect().bottom <= innerHeight));
  // #904. The draft can arrive before its confirmations. Keep the old
  // stamp off the screen even when the new face reuses the very same id.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**" + faces, async route => {
    await held;
    await route.continue();
  }, { times: 1 });
  const saved = await act(add, faces, 200, last.revision);
  const reading = page.locator("#egna-klockor #klockintyg[role=status]");
  await reading.waitFor();
  assert.match(await reading.innerText(), /Hämtar intygen/);
  assert.equal(await face.locator(".stampel").count(), 0);
  assert.doesNotMatch(await face.innerText(), /Perrongen/);
  assert.ok(await style.isDisabled() && await remove.isDisabled() && await page.locator("#klockfil").isDisabled());
  await screenshot("intyg");
  release();
  await face.filter({ hasText: "Torget" }).waitFor();
  assert.equal(await reading.count(), 0);
  assert.ok(await style.isEnabled());
  const chosen = await act(style, plan + "/clock-style", 200, saved.revision);
  await page.locator("#vald-stil").filter({ hasText: "Torget, egen urtavla" }).waitFor();
  await page.reload();
  await page.locator("#vald-stil").filter({ hasText: "Torget, egen urtavla" }).waitFor();
  assert.equal((await get(faces)).faces.length, 1);
  assert.deepEqual(await (await writer.get(plan + "/attachments/lekby")).body(), square);
  await post(plan + "/versions", { revision: chosen.revision });
  const published = await get(plan + "/versions/1");
  assert.equal(published.clock.styles[0], "custom:lekby");
  assert.deepEqual(published.clock.faces, ["lekby"]);
  // An old Hub would ignore the revision. A stale list can describe a different face.
  await page.route("**" + faces, route => route.abort(), { times: 1 });
  await page.reload();
  await page.locator("#klockintyg").filter({ hasText: "Det gick inte att läsa intygen" }).waitFor();
  assert.equal(await face.locator(".stampel").count(), 0);
  assert.ok(await remove.isDisabled() && await button("Tillbaka till analog").isDisabled());
  for (const old of [true, false]) {
    const returned = await get(faces);
    if (old) delete returned.revision;
    else returned.revision -= 1;
    await page.route("**" + faces, route => route.fulfill({ json: returned }), { times: 1 });
    await page.reload();
    await page.locator("#klockintyg").filter({ hasText: old ? "uppdateras" : "annan revision" }).waitFor();
    assert.ok(await remove.isDisabled());
    assert.ok(await button("Tillbaka till analog").isDisabled());
    assert.ok(await page.locator("#klockfil").isDisabled());
    assert.equal(await page.locator(".stampel").count(), 0);
  }
  await page.reload();
  await face.filter({ hasText: "Torget" }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  const removed = await act(remove, faces + "/remove", 200, (await get(plan)).revision);
  assert.equal(removed.package.clock.styles[0], "analog");
  assert.deepEqual((await get(faces)).faces, []);
  assert.deepEqual(await get(plan + "/versions/1"), published);
  assert.deepEqual(errors, []);
  console.log("Nytt intyg, valt ur efter omladdning, analog i utkastet och Torget kvar i version 1");
} finally {
  await browser.close();
}
