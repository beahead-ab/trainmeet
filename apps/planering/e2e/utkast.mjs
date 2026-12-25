import { planningLanguage } from "./sprak.mjs";
// Two independent planners on the local test hub. H81, PLAN-38, #403, #446, #440 and #724.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { loseReceipt } from "./brutet.mjs";
import { newMeet } from "./nytraff.mjs";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = async width => {
    const context = await browser.newContext({ locale: "sv-SE", baseURL, viewport: { width, height: 900 } });
    const result = await context.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
    assert.equal(result.status(), 200);
    const tab = await context.newPage();
    tab.setDefaultTimeout(10000);
    return tab;
  };
  const [a, b] = await Promise.all([page(1280), page(390)]);
  const api = "/api/planering/1/meets";
  const post = async (path, options) => {
    const response = await a.request.post(path, options);
    if (!response.ok()) throw new Error(path + " " + response.status() + " " + await response.text());
    return response.json();
  };
  const created = await post(api, { data: {
    name: process.env.PROV_BILDER ? "Moduldagarna" : "Utkast " + Date.now(), first_date: "2026-10-30", last_date: "2026-11-01",
  } });
  const meet = created.meet.id;
  const path = api + "/" + meet;
  const apply = async (name, data) => {
    const { source, review } = await post(path + "/sources", {
      data, params: { name }, headers: { "Content-Type": "application/octet-stream" },
    });
    return post(path + "/sources/" + source.id + "/apply", { data: review });
  };
  await apply("varnamo.json.gz", await readFile("integrationer/tests/fixtures/varnamo.json.gz"));
  await planningLanguage(browser, baseURL, meet);
  const station = await apply("lekby.station.json", Buffer.from(JSON.stringify({
    format: "trainmeet.station-outside/1", station_id: "lekby-tkl", name: "Lekby",
    tracks: [{ id: "1", label: "Spår 1" }, { id: "2", label: "Spår 2" }, { id: "lok", label: "Lokspåret" }],
    exits: [{ id: "v", side: "left" }, { id: "o", side: "right" }],
  })));
  const draft = await post(path + "/changes", { data: {
    revision: station.revision, changes: [{ place: "p4", station: "lekby-tkl" }],
  } });
  const question = draft.questions.find(q => q.cause === "station_track");
  const open = async sub => Promise.all([a, b].map(tab => tab.goto("/planering/" + meet + "/" + sub)));
  const send = async (tab, endpoint, expected, act) => {
    const result = tab.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === path + "/" + endpoint);
    await act();
    const response = await result;
    assert.equal(response.status(), expected, endpoint);
    if (expected === 412) {
      const notice = endpoint === "changes" ? "Någon annan har sparat utkastet" : "Granska det nya underlaget";
      await tab.locator("#message").filter({ hasText: notice }).waitFor();
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, endpoint);
    }
    return response;
  };

  // Answering again after a conflict requires a new choice on the updated question.
  await Promise.all([
    a.goto("/planering/" + meet + "/data?block=places&sok=Lekby"),
    b.goto("/planering/" + meet + "/data?block=check&sok=Lekby"),
  ]);
  const choice = (tab, value) => tab.locator("#detail .att-kolla").filter({ hasText: question.message })
    .getByRole("button", { name: question.alternatives.find(a => a.value === value).label, exact: true });
  for (const tab of [a, b]) {
    await tab.locator("tbody tr").filter({ hasText: tab === a ? "Lekby" : question.message }).first().click();
    await choice(tab, "lok").waitFor();
  }
  // The questions stand under their cause, and every answer says where it comes from (IMPORT-02).
  assert.match(await b.locator("tr.grupp").first().innerText(), /Spår i stationen · 1 fråga/);
  assert.match(await b.locator("#detail .att-kolla").innerText(), /lekby\.station\.json · Spår lok/);
  await send(a, "answers", 200, () => choice(a, "lok").click());
  await send(b, "answers", 412, () => choice(b, "2").click());
  await b.locator("#detail h2").filter({ hasText: "Besvarad" }).waitFor();
  assert.equal(await choice(b, "lok").getAttribute("aria-pressed"), "true");
  await send(b, "answers", 200, () => choice(b, "2").click());
  await b.locator("#detail").waitFor({ state: "detached" });

  const snapshot = async name => {
    if (process.env.PROV_BILDER) {
      await b.evaluate(() => document.fonts.ready);
      await b.screenshot({ path: join(process.env.PROV_BILDER, name + ".png"), animations: "disabled" });
    }
  };
  // A stale upload cannot displace the other planner's PDF, and the same file can be chosen again.
  await open("forarna");
  const input = tab => tab.locator('#forarna-instruktioner input[type="file"]:enabled');
  const choose = (tab, name) => input(tab).setInputFiles({
    name: name + ".pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n" + name + "\n%%EOF\n"),
  });
  await Promise.all([a, b].map(tab => input(tab).waitFor({ state: "attached" })));
  await send(a, "instructions.pdf", 200, () => choose(a, "Första"));
  const pdfWrites = [];
  b.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === path + "/instructions.pdf") pdfWrites.push(request);
  });
  const reviewPdf = async (name, count, message) => {
    const notice = b.locator("#pdf-review:focus");
    await notice.filter({ hasText: message }).waitFor();
    await b.locator("#instruktioner-pdf a").filter({ hasText: name + ".pdf" }).waitFor();
    assert.ok(await notice.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom
        && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    }));
    await b.keyboard.press("Enter");
    assert.equal(pdfWrites.length, count);
  };
  await send(b, "instructions.pdf", 412, () => choose(b, "Andra"));
  await reviewPdf("Första", 1, "Ditt val sparades inte");
  await snapshot("pdf-forsta");
  await loseReceipt(b, path + "/instructions.pdf");
  await send(b, "instructions.pdf", 200, () => choose(b, "Andra"));
  await reviewPdf("Andra", 2, "Sparningen kunde inte bekräftas");
  await snapshot("pdf-andra");

  // No number is allocated for an old review. Only the next explicit click publishes the new draft.
  await open("versioner");
  const publish = b.locator("#publish:enabled");
  await publish.waitFor();
  const reviewed = (await (await a.request.get(path)).json()).revision;
  const changed = await post(path + "/changes", { data: {
    revision: reviewed, changes: [{ instructions: "text", language: "sv", text: "Ny instruktion" }],
  } });
  await send(b, "versions", 412, () => publish.click());
  await b.locator("#publish-text").filter({ hasText: "revision " + changed.revision }).waitFor();
  await b.locator("#review-decision:focus").waitFor();
  await b.keyboard.press("Enter");
  assert.deepEqual(await (await b.request.get(path + "/versions")).json(), []);
  const version = await send(b, "versions", 201, () => publish.click());
  assert.equal((await version.json()).number, 1);
  const pkg = await (await a.request.get(path + "/versions/1")).json();
  assert.equal(pkg.about.sv.instructions, "Ny instruktion");
  assert.equal(pkg.attachments.find(item => item.kind === "instructions").filename, "Andra.pdf");
  assert.equal(pkg.places.find(item => item.id === "p4").station.track_map.L, "2");
  console.log("H81 · två planerare, tre konflikter, tre nya val, en publicerad version");

  // Applying an old preview must not merge it into someone else's draft.
  await b.goto("/planering/" + meet + "/data?block=places&sok=Lekby");
  const file = {
    name: "asen.station.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      format: "trainmeet.station-outside/1", station_id: "asen-tkl", name: "Åsen",
      tracks: [{ id: "1", label: "Spår 1" }, { id: "2", label: "Spår 2" }],
      exits: [{ id: "v", side: "left" }, { id: "o", side: "right" }],
    })),
  };
  const upload = b.locator("#add-source");
  const applyPreview = b.locator("#apply:enabled");
  const compare = async (choice = file, pickOne = false) => {
    await upload.press("Enter");
    const input = b.locator("#file");
    if (pickOne) {
      // Two local files, only Åsen should reach the Hub.
      await input.setInputFiles([
        { name: "varnamo.json.gz", mimeType: "application/gzip", buffer: await readFile("integrationer/tests/fixtures/varnamo.json.gz") },
        choice,
      ]);
      await b.locator("#filval:focus").waitFor();
      assert.equal(attempts.length, 2);
      assert.ok(await b.locator("#apply").isDisabled());
      await snapshot("underlag-filval");
    }
    const result = await send(b, "sources", 201, () => pickOne
      ? b.locator("#valj-fil button").filter({ hasText: choice.name }).press("Enter")
      : input.setInputFiles(choice));
    if (pickOne) {
      assert.equal(attempts.length, 3);
      assert.equal(new URL(attempts[2].url()).searchParams.get("name"), choice.name);
    }
    const compared = await result.json();
    await b.locator("#preview-revision").filter({ hasText: "revision " + compared.review.revision + "." }).waitFor();
    await applyPreview.waitFor();
    const changes = await b.locator("#changes").innerText();
    assert.match(changes, /Stationen Åsen/);
    assert.doesNotMatch(changes, /Inget ändras/);
    return compared;
  };
  const attempts = [];
  b.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith(path + "/sources")) attempts.push(r);
  });
  const first = await compare();
  await snapshot("underlag-fore");
  const saved = await post(path + "/changes", { data: {
    revision: first.review.revision, changes: [{ place: "p4", phone: "317" }],
  } });
  const applyPath = "sources/" + first.source.id + "/apply";
  await send(b, applyPath, 412, () => applyPreview.click());
  await b.locator("#drawer").waitFor({ state: "detached" });
  const notice = b.locator("#source-review");
  const checkReview = async (revision, focus = "#add-source") => {
    await b.locator(focus + ":focus").waitFor();
    await notice.filter({ hasText: "Granska revision " + revision }).waitFor();
    for (const item of [notice, upload]) {
      assert.equal(await item.evaluate(el => {
        const box = el.getBoundingClientRect();
        const header = document.querySelector(".hubbhuvud");
        return box.top >= (header?.getBoundingClientRect().bottom ?? 0) && box.bottom <= innerHeight;
      }), true);
    }
  };
  await checkReview(saved.revision);
  const place = b.locator("tbody tr").filter({ hasText: "Lekby" }).first();
  await place.getByRole("cell", { name: "317", exact: true }).waitFor();
  assert.deepEqual(await (await a.request.get(path)).json(), saved);
  assert.equal(saved.sources.some(s => s.id === first.source.id), false);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1].postDataJSON(), first.review);
  await snapshot("underlag-efter");

  const second = await compare(file, true);
  assert.equal(await notice.count(), 0);
  assert.equal(second.review.revision, saved.revision);
  assert.notEqual(first.review.fingerprint, second.review.fingerprint);
  // The first POST applied the exact comparison. Losing the body after
  // HTTP 200 must send the planner back to Data, never back to Lägg in.
  await b.route("**" + path + "/" + applyPath, async route => {
    const result = await route.fetch({ maxRedirects: 0 });
    assert.equal(result.status(), 200);
    assert.equal((await result.json()).revision, saved.revision + 1);
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"meet":' });
  }, { times: 1 });
  await send(b, applyPath, 200, () => applyPreview.press("Enter"));
  await b.locator("#source-review:focus").filter({ hasText: "Det gick inte att bekräfta" }).waitFor();
  const added = await (await a.request.get(path)).json();
  await checkReview(added.revision, "#source-review");
  await b.keyboard.press("Enter");
  assert.equal(await b.locator("#drawer").count(), 0);
  await snapshot("underlag-brutet");
  await notice.getByRole("button", { name: "Visa filen i Data" }).press("Enter");
  const matching = b.locator('[aria-labelledby="block-sources"] tbody tr');
  await matching.filter({ hasText: file.name }).waitFor();
  assert.equal(await matching.count(), 1);
  await b.locator('[aria-labelledby="block-sources"] tbody tr:focus').waitFor();
  assert.equal(await b.locator("#filter-source").inputValue(), second.source.id);
  assert.equal(await b.locator("#search").inputValue(), "");
  await snapshot("underlag-hittat");
  assert.equal(attempts.length, 4);
  assert.deepEqual(attempts[3].postDataJSON(), second.review);
  assert.equal(added.revision, saved.revision + 1);
  assert.equal(added.sources.filter(s => s.id === second.source.id).length, 1);
  // Chromium may omit the File payload from request events. Check the
  // original saved by the Hub, before the later replacement of Åsen.
  const selected = await b.request.get(path + "/sources/" + second.source.id);
  assert.equal(selected.status(), 200);
  assert.deepEqual(await selected.body(), file.buffer);
  assert.equal(added.package.places.find(p => p.id === "p4").phone, "317");
  assert.deepEqual(await (await a.request.get(path + "/versions/1")).json(), pkg);
  console.log("Lägg till underlag · gammal jämförelse stoppad, nummer 317 kvar, filen inlagd efter nytt val, version 1 orörd");

  // A second tab applies the very same comparison first. The pending file
  // is gone, but the first tab must still see the draft it has become.
  await b.locator("#drawer").waitFor({ state: "detached" });
  await b.setViewportSize({ width: 320, height: 640 });
  const third = await compare({
    ...file, buffer: Buffer.from(file.buffer.toString().replace("Spår 2", "Reservspåret")),
  });
  const replacePath = "sources/" + third.source.id + "/apply";
  const won = await post(path + "/" + replacePath, { data: third.review });
  await send(b, replacePath, 412, () => applyPreview.press("Enter"));
  await checkReview(won.revision);
  await snapshot("underlag-tva");
  assert.equal(won.revision, added.revision + 1);
  assert.equal(won.stations.find(s => s.outside.station_id === "asen-tkl").version, 2);
  assert.deepEqual(await (await a.request.get(path)).json(), won);
  assert.equal(attempts.length, 6);
  console.log("Åsen · samma jämförelse i två fönster, en ny revision och synligt besked även vid 320 × 640");

  // Plan, Lekby and the new Åsen share the draft. Only the plan owns this report.
  const planFile = won.sources.find(s => s.kind === "planning_json");
  assert.equal(won.report.source, planFile.id);
  const sourcePage = "/planering/" + meet + "/data?block=sources";
  await a.goto(sourcePage);
  const files = a.locator('[aria-labelledby="block-sources"] tbody');
  const json = files.getByRole("link", { name: planFile.filename });
  await json.waitFor();
  assert.equal(await json.getAttribute("href"), path + "/sources/" + planFile.id);
  await files.locator("tr").filter({ hasText: planFile.filename }).press("Enter");
  assert.ok((await a.locator("#detail").innerText()).includes(won.report.trains + " tåg"));
  const latest = won.sources.find(s => s.id === third.source.id);
  await a.locator("#filter-source").selectOption(latest.id);
  assert.equal(await a.locator("#detail").count(), 0);
  assert.equal(await files.locator("tr").count(), 1);
  await files.getByText("STN", { exact: true }).click();
  assert.equal(await a.locator("#detail h2").innerText(), latest.filename);
  assert.match(await a.locator("#detail").innerText(), /Inget än\. Koppla stationen till en driftplats/);
  assert.match(await a.locator("#plan-level").innerText(), /Underlagsnivå 4 av 4/i);
  const original = await files.locator("a").getAttribute("href");
  assert.equal(original, path + "/sources/" + latest.id);
  const download = await a.request.get(original);
  assert.equal(download.status(), 200);
  assert.equal(download.headers()["cache-control"], "no-store");
  assert.deepEqual(await download.body(), Buffer.from(file.buffer.toString().replace("Spår 2", "Reservspåret")));
  const reader = await browser.newPage({ locale: "sv-SE", baseURL, viewport: { width: 320, height: 844 } });
  await reader.goto(sourcePage);
  await reader.locator("#filter-source").selectOption(latest.id);
  const readonly = reader.locator('[aria-labelledby="block-sources"] tbody');
  await readonly.getByText("STN", { exact: true }).click();
  assert.match(await reader.locator("#detail").innerText(), /Stationens utsida/);
  assert.equal(await readonly.locator("a").count(), 0);
  assert.ok([401, 403].includes((await reader.request.get(original)).status()));
  console.log("Underlag · planens rapport, rätt utgåva av Åsen, originalfil bara för planeraren");

  // #856, #858. Two changes to the same translation need two separate decisions.
  await b.goto("/planering/" + meet + "/forarna");
  const language = b.locator("#forarna-instruktioner select");
  const field = b.locator("#instruktioner-text");
  const save = b.locator("#forarna-instruktioner button[type=submit]");
  const reviewText = b.locator("#jamfor-instruktioner");
  const otherText = (revision, text) => post(path + "/changes", { data: {
    revision, changes: [{ instructions: "text", language: "de", text, pdf: null }],
  } });
  const mine = "Vor der Abfahrt\nDienstplan kontrollieren.";
  const theirs = "Vor der Abfahrt\nPlan Nummer neun lesen.";
  await language.selectOption("nb");
  await field.fill("Før avgang");
  await language.selectOption("de");
  await field.fill(mine);
  const other = await otherText(won.revision, theirs);
  await send(b, "changes", 412, () => save.click());
  await reviewText.filter({ hasText: theirs }).waitFor();
  assert.equal(await field.inputValue(), mine);
  assert.equal(await save.isDisabled(), true);
  assert.ok(await reviewText.evaluate(el => el.clientWidth >= el.scrollWidth &&
    el.getBoundingClientRect().bottom <= innerHeight &&
    document.querySelector("#instruktioner-text").getBoundingClientRect().top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom));
  await snapshot("sprak-jamfor");
  await language.selectOption("nb");
  assert.equal(await field.inputValue(), "Før avgang");
  assert.equal(await reviewText.count(), 0);
  await language.selectOption("de");
  await reviewText.getByRole("button", { name: "Behåll min text" }).press("Enter");
  assert.equal(await field.inputValue(), mine);
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual(await (await a.request.get(path)).json(), other);
  const empty = await otherText(other.revision, null);
  await send(b, "changes", 412, () => save.press("Enter"));
  await reviewText.filter({ hasText: "Texten har tagits bort" }).waitFor();
  assert.equal(await save.isDisabled(), true);
  await snapshot("sprak-borta");
  await reviewText.getByRole("button", { name: "Använd det tomma fältet" }).click();
  assert.equal(await field.inputValue(), "");
  assert.deepEqual(await (await a.request.get(path)).json(), empty);
  assert.equal(await b.locator("#osparat-sprak").innerText(), "Osparad text · Norska");
  await field.fill(mine);
  const latestText = await otherText(empty.revision, theirs);
  await send(b, "changes", 412, () => save.click());
  await reviewText.getByRole("button", { name: "Behåll min text" }).click();
  const chosen = await (await send(b, "changes", 200, () => save.click())).json();
  assert.equal(chosen.revision, latestText.revision + 1);
  assert.equal(chosen.package.about.de.instructions, mine);
  assert.deepEqual(chosen.package.about.nb, won.package.about.nb);
  await language.selectOption("nb");
  assert.equal(await field.inputValue(), "Før avgang");
  // Saving the same words independently must not leave a hidden stale edit.
  await language.selectOption("de");
  await field.fill(theirs);
  const same = await otherText(chosen.revision, theirs);
  await send(b, "changes", 412, () => save.click());
  await b.locator("#osparat-sprak").filter({hasText: /^Osparad text · Norska$/}).waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await reviewText.count(), 0);
  await language.selectOption("nb");
  const later = await otherText(same.revision, mine);
  await send(b, "changes", 412, () => save.click());
  await language.selectOption("de");
  await b.waitForFunction(text => document.querySelector("#instruktioner-text").value === text, mine);
  assert.equal(await reviewText.count(), 0);
  assert.ok(await save.isDisabled());
  assert.deepEqual(await (await a.request.get(path)).json(), later);
  assert.deepEqual(await (await a.request.get(path + "/versions/1")).json(), pkg);
  console.log("Förarna · ny text, borttagning, eget val, norsk text kvar lokalt och version 1 orörd");

  // A receipt can be lost even though the exact translation is in the draft.
  const textWrites = [];
  b.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === path + "/changes") textWrites.push(r);
  });
  await language.selectOption("nb");
  await loseReceipt(b, path + "/changes");
  const norwegian = await (await send(b, "changes", 200, () => save.press("Enter"))).json();
  assert.equal(norwegian.package.about.nb.instructions, "Før avgang");
  await b.locator("#text-review:focus").filter({ hasText: "Samma text finns i utkastet" }).waitFor();
  await b.keyboard.press("Enter");
  assert.ok(await save.isDisabled());
  assert.equal(await b.locator("#osparat-sprak").count(), 0);
  assert.equal(textWrites.length, 1);
  assert.match(await b.locator("#text-review").innerText(), /Norska/);
  assert.ok(await field.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top > document.querySelector(".hubbhuvud").getBoundingClientRect().bottom &&
      rect.top + 40 < innerHeight && document.documentElement.scrollWidth <= innerWidth;
  }));
  await snapshot("sprak-brutet");

  // A competing save can also land between the interrupted POST and our GET.
  await language.selectOption("de");
  await field.fill(theirs);
  const competing = "Abfahrt erst nach Freigabe.";
  await b.route("**" + path, async route => {
    assert.equal(route.request().method(), "GET");
    await otherText(norwegian.revision + 1, competing);
    await route.continue();
  }, { times: 1 });
  await loseReceipt(b, path + "/changes");
  await send(b, "changes", 200, () => save.click());
  await b.locator("#jamfor-instruktioner:focus").filter({ hasText: competing }).waitFor();
  assert.match(await reviewText.innerText(), /Sparningen kunde inte bekräftas/);
  assert.equal(await field.inputValue(), theirs);
  assert.ok(await save.isDisabled());
  await b.keyboard.press("Enter");
  assert.equal(textWrites.length, 2);
  await snapshot("sprak-nyare");
  await reviewText.getByRole("button").first().click();
  assert.equal(await field.inputValue(), competing);
  assert.ok(await save.isDisabled());
  assert.equal((await (await a.request.get(path)).json()).package.about.de.instructions, competing);
  console.log("Förarna · norska texten återfunnen, nyare tysk text skyddad efter förlorat svar");

  // The server can have finished a publication even if the body of the 201
  // never arrives. Never say which version we published from a broken reply.
  await open("versioner");
  await publish.waitFor();
  let publications = 0;
  await b.route("**" + path + "/versions", async route => {
    if (route.request().method() !== "POST") return route.continue();
    publications++;
    const result = await route.fetch({ maxRedirects: 0 });
    assert.equal(result.status(), 201);
    assert.equal((await result.json()).number, 2);
    await route.fulfill({ status: 201, contentType: "application/json", body: '{"number":' });
  });
  await publish.press("Enter");
  const uncertain = b.locator("#review-decision:focus");
  await uncertain.waitFor();
  assert.match(await uncertain.innerText(), /Publiceringen kunde inte bekräftas/);
  assert.doesNotMatch(await b.locator("#message").innerText(), /undefined|är publicerad/);
  assert.ok(await uncertain.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom && r.bottom <= innerHeight;
  }));
  await b.keyboard.press("Enter");
  assert.equal(publications, 1);
  assert.match(await publish.innerText(), /version 3/);
  await uncertain.getByRole("link", { name: "Granska versionslistan" }).press("Enter");
  await b.locator("#versioner-rubrik:focus").waitFor();
  const listed = await (await a.request.get(path + "/versions")).json();
  assert.deepEqual(listed.map(item => item.number), [1, 2]);
  assert.deepEqual(await (await a.request.get(path + "/versions/1")).json(), pkg);
  assert.equal(publications, 1);
  console.log("Versioner · avbruten kvittens, v2 finns en gång, v1 är orörd");

  await newMeet(await page(320), api);

  // A removal may have reached the Hub, even if the next read also fails.
  await b.goto("/planering/" + meet + "/forarna");
  const remove = b.getByRole("button", { name: "Ta bort PDF:en" });
  await remove.waitFor();
  await loseReceipt(b, path + "/changes", path);
  await send(b, "changes", 200, () => remove.press("Enter"));
  await b.locator("#unverified:focus").waitFor();
  await b.keyboard.press("Enter");
  assert.equal(await remove.count(), 0);
  assert.equal(await input(b).count(), 0);
  assert.equal(await save.count(), 0);
  assert.match(await b.locator("#instruktioner-pdf").innerText(), /Tidigare fil · Andra.pdf/);
  assert.equal(await b.locator("#instruktioner-pdf a").count(), 0);
  const actual = await (await a.request.get(path)).json();
  assert.ok(!actual.package.attachments?.some(item => item.kind === "instructions"));
  assert.deepEqual(await (await a.request.get(path + "/versions/1")).json(), pkg);
  await snapshot("pdf-gammal");
  await b.reload();
  await input(b).waitFor({ state: "attached" });
  assert.equal(await b.locator("#instruktioner-pdf a").count(), 0);
  console.log("PDF · Första avvisar gammalt val, Andra sparad en gång, borttagen ur utkastet efter två avbrott");
} finally {
  await browser.close();
}
