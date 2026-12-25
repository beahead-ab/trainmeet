// PLAN-35, PLAN-38, PLAN-39. The graph, grid and versions must share one revision (#733).
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { nightTrain } from "./nattag.mjs";
import { printedGraph } from "./utskrift.mjs";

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
    await page.screenshot({ path: join(process.env.PROV_BILDER, "graf-" + name + ".png"), animations: "disabled" });
  };
  const plan = "/api/planering/1/meets";
  const { meet } = await post(plan, { name: "Värnamo Moduldagar", first_date: "2026-10-30", last_date: "2026-11-01" });
  const path = plan + "/" + meet.id;
  const { source, review } = await post(path + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"),
    { params: { name: "varnamo.json.gz" }, headers: { "Content-Type": "application/octet-stream" } },
  );
  let draft = await post(path + "/sources/" + source.id + "/apply", review);
  const original = await get(path + "/check");
  assert.equal(original.findings.length, 10);
  assert.equal(original.double_track.length, 0);
  const open = view => "/planering/" + meet.id + "/" + view;
  const notice = page.locator("#check-review");
  const refresh = notice.getByRole("button", { name: "Hämta utkast och kontroll" });
  const findings = page.locator("#graph-findings li:not(.tom)");
  const widthFits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);

  // The writer moves 538 between GET draft and GET check from a second login.
  const interrupted = async (view, move) => {
    const shift = time => {
      const [hour, minute] = time.split(":").map(Number);
      const total = 60 * hour + minute + move;
      return [Math.floor(total / 60) % 24, total % 60].map(n => String(n).padStart(2, "0")).join(":");
    };
    const changes = draft.package.trains.find(t => t.id === "t185").calls.flatMap(c =>
      ["arrival", "departure"].filter(field => c[field]).map(field => ({ call: c.id, field, value: shift(c[field]) })),
    );
    const revision = draft.revision;
    await page.route("**" + path + "/check", async route => {
      draft = await post(path + "/changes", { revision, changes });
      await route.continue();
    }, { times: 1 });
    await page.goto(open(view));
    await notice.waitFor();
    assert.match(await notice.innerText(), new RegExp("Du ser revision " + revision + ".*gäller revision " + draft.revision));
    await widthFits();
    return get(path + "/check");
  };
  const again = async () => {
    await refresh.press("Enter");
    await page.locator("#check-reviewed:focus").waitFor();
    assert.match(await page.locator("#check-reviewed").innerText(), new RegExp("Granska revision " + draft.revision + "\\."));
  };
  const noPrint = async () => {
    for (const id of ["#print-line", "#print-all"]) assert.ok(await page.locator(id).isDisabled());
    assert.equal(await findings.count(), 0);
    assert.equal(await page.locator("[data-fynd]").count(), 0);
    assert.doesNotMatch(await page.locator("#graph-findings").innerText(), /Inga fynd/);
  };
  await page.goto(open("versioner"));
  const oldLink = page.locator("#findings li").filter({ hasText: "05:29" }).getByRole("link");
  await oldLink.waitFor();
  const oldAddress = await oldLink.getAttribute("href");
  const changed = await interrupted("graf", 2);
  assert.equal(changed.findings.length, 12);
  assert.equal(changed.double_track.length, 1);
  await noPrint();
  await snapshot("avbruten");
  await again();
  await findings.nth(11).waitFor();
  await snapshot("ny");
  assert.equal(await findings.count(), 12);
  assert.ok(await page.locator("#print-line").isEnabled());
  await page.goto(oldAddress);
  await page.locator("#graf-lankfel a").press("Enter");
  await page.locator("#i-grafen:focus").waitFor();
  assert.equal(await findings.count(), 12);
  assert.equal(await page.locator(".graf-rulla:focus").count(), 0);
  console.log("Graf · 10 fynd på revision 1, kontroll av revision 2 avskild tills det nya utkastet hämtats, sedan 12 fynd");

  await page.setViewportSize({ width: 320, height: 640 });
  // A missing response cannot count as a successful check of a conflict-free day.
  await page.route("**" + path + "/check", route => route.fulfill({ status: 503, json: { detail: "Kontrollprovet avbröts." } }), { times: 1 });
  await page.goto(open("graf"));
  await notice.getByText("Trafikkontrollen saknas.").waitFor();
  await noPrint();
  await widthFits();
  await snapshot("otillganglig");
  await again();
  await findings.nth(11).waitFor();
  assert.ok(await page.locator("#print-all").isEnabled());
  console.log("Graf · avbruten kontroll vid 320 pixlar, ny hämtning med tangentbordet");

  const restored = await interrupted("data", -2);
  assert.equal(restored.findings.length, 10);
  const control = page.locator("#blocks button").filter({ hasText: "Kontroll" });
  assert.match(await control.innerText(), /…/);
  const place = draft.package.places[0];
  const row = page.locator('[aria-labelledby="block-places"] tbody tr').filter({ hasText: place.name }).first();
  await row.click();
  const phone = page.getByLabel("Telefon " + place.name, { exact: true });
  await phone.fill("317");
  await phone.press("Enter");
  await page.locator("#save:enabled").waitFor();
  await again();
  await control.filter({ hasNotText: /…/ }).waitFor();
  assert.equal(await phone.inputValue(), "317");
  assert.notEqual((await get(path)).package.places[0].phone, "317");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/changes") && r.request().method() === "POST");
  await page.locator("#save").click();
  const response = await saved;
  assert.equal(response.status(), 200);
  draft = await response.json();
  assert.equal(draft.package.places[0].phone, "317");
  assert.equal(draft.revision, restored.revision + 1);
  console.log("Data · osparat nummer 317 kvar vid ny hämtning, sparat först efter eget val");

  await page.setViewportSize({ width: 1440, height: 900 });
  const last = await interrupted("versioner", 2);
  assert.equal(last.double_track.length, 1);
  assert.equal(await page.locator("#double-track").count(), 0);
  assert.equal(await page.locator("#findings .pill").count(), 0);
  assert.ok(await page.locator("#publish").isDisabled());
  await again();
  await page.locator("#double-track").getByText(/Nättelund–Mohult/).first().waitFor();
  assert.equal(await page.locator("#findings .pill").count(), last.findings.length);
  assert.ok(await page.locator("#publish").isEnabled());
  assert.deepEqual(await get(path + "/versions"), []);
  console.log("Versioner · frågan om dubbelspår syns först på rätt revision");

  // A fresh browser with no login may read the same plan, switch day/line
  // and print. Keep the actual print DOM for Chromium's PDF renderer.
  const reader = await browser.newPage({ locale: "sv-SE", baseURL, viewport: { width: 1440, height: 900 } });
  reader.setDefaultTimeout(20000);
  reader.on("pageerror", e => errors.push(e.message));
  const writes = [];
  reader.on("request", r => {
    if (r.url().includes(path) && r.method() !== "GET") writes.push(r.method());
  });
  await reader.addInitScript(() => {
    window.print = () => { window.printed = document.querySelector("#print").innerHTML; };
  });
  await reader.goto(open("bana"));
  const target = reader.locator('#map .lank[aria-label*="Tjärby"][aria-label*="Rotebro"]');
  await target.waitFor({ state: "attached" });
  assert.equal(await reader.locator('#map .lank[role="button"]').count(), 17);
  await target.press("Enter");
  await reader.locator("#choice h2").filter({ hasText: /Tjärby.*Rotebro/ }).waitFor();
  assert.equal(await target.getAttribute("aria-pressed"), "true");
  // The reader can see all 31 places without editing. The first 1440 px
  // viewport of the card has room for only part of the line (#845).
  const whole = reader.getByRole("button", { name: "Hela banan", exact: true });
  const dialog = reader.getByRole("dialog", { name: "Hela banan" });
  await whole.press("Enter");
  const overview = dialog.getByRole("region", { name: "Banan" });
  await overview.waitFor();
  assert.equal(await overview.locator(".plats").count(), 31);
  assert.ok(await overview.evaluate(el => {
    const frame = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll(".plats")).every(p => {
      const b = p.getBoundingClientRect();
      return b.left >= frame.left && b.top >= frame.top && b.right <= frame.right && b.bottom <= frame.bottom;
    });
  }));
  await dialog.getByRole("button", { name: "Förstora" }).click();
  await dialog.getByRole("combobox").selectOption({ label: "Gårdsjö" });
  assert.ok(await overview.evaluate(el => {
    const frame = el.getBoundingClientRect(), place = el.querySelector(".plats.vald .ruta").getBoundingClientRect();
    return el.scrollWidth > el.clientWidth && place.left >= frame.left && place.right <= frame.right;
  }));
  await dialog.getByRole("button", { name: "Visa uppgifter" }).click();
  await reader.locator("#choice h2").filter({ hasText: /Gårdsjö/ }).waitFor();
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.locator("#map .plats").last().press("Enter");
  await whole.click();
  const list = dialog.getByRole("list", { name: "Driftplatser" });
  await list.waitFor();
  const visible = () => reader.waitForFunction(() => {
    const selected = document.querySelector("dialog[open] .kartlista li button[aria-pressed=true]");
    if (!selected) return false;
    const row = selected.getBoundingClientRect(), box = selected.closest("ul").getBoundingClientRect();
    return row.height > 0 && row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
  });
  assert.equal(await list.getByRole("button").count(), 31);
  await visible();
  await reader.setViewportSize({ width: 844, height: 390 });
  await list.waitFor({ state: "hidden" });
  await reader.setViewportSize({ width: 320, height: 640 });
  await visible();
  await reader.keyboard.press("Escape");
  await reader.setViewportSize({ width: 1440, height: 900 });
  await reader.goto(open("versioner"));
  await reader.locator("#findings .pill").first().waitFor();
  assert.equal(await reader.locator("#publish,#double-track button,#deviations button").count(), 0);
  assert.equal(await reader.locator("#findings .pill").count(), last.findings.length);
  const tjarby = reader.locator("#findings li").filter({ hasText: "05:29" }).getByRole("link");
  await tjarby.press("Enter");
  await reader.locator(".graf-rulla:focus").waitFor();
  const line = reader.locator("#line");
  await line.waitFor();
  const names = await line.locator("option").allTextContents();
  assert.equal(names.length, 9);
  const main = "5 · Huvudlinje i Sverige";
  assert.equal(await line.locator("option:checked").innerText(), main);
  assert.equal(await reader.locator('#days [aria-pressed="true"]').innerText(), "Måndag");
  await line.selectOption({ label: main });
  const chooseDay = async name => {
    const day = reader.locator("#days button").filter({ hasText: name });
    await day.press("Enter");
    assert.equal(await day.getAttribute("aria-pressed"), "true");
  };
  const count = reader.locator("#graph-count");
  await chooseDay("Fredag");
  assert.match(await count.innerText(), /på fredag/);
  await chooseDay("Lördag");
  assert.match(await count.innerText(), /113 tåg på lördag/);
  await line.selectOption({ label: "1 · Danmark" });
  assert.match(await count.innerText(), /61 tåg på lördag/);
  await line.selectOption({ label: main });
  await reader.locator("#print-line:enabled").waitFor();
  if (process.env.PROV_BILDER) {
    await reader.evaluate(() => document.fonts.ready);
    await reader.screenshot({ path: join(process.env.PROV_BILDER, "graf-lordag.png"), animations: "disabled" });
  }
  for (const [selector, labels] of [["#print-line", [main]], ["#print-all", names]]) {
    await reader.locator(selector).press("Enter");
    const print = await printedGraph(reader);
    assert.deepEqual(await print.locator("h2").allTextContents(), labels.map(l => meet.name + " · " + l + " · Lördag"));
    // A short stop can be the only part of a train on the branch sheet.
    // Paper has no hover text. Every run on these nine sheets needs its number.
    const runs = await print.locator(".tagg").evaluateAll(els => els.map(el => ({
      train: el.querySelector("title").textContent.split(" · ")[0],
      number: el.querySelector(".nr")?.textContent,
    })));
    if (labels.length === 9) {
      assert.equal(runs.length, 554);
      assert.ok(runs.some(r => r.train === "RE 54205"));
    }
    assert.deepEqual(runs.filter(r => !r.number || r.train.split(" ").at(-1) !== r.number), []);
    // A late train used to draw straight across an earlier train's number.
    // Each page owns its curves, even when two lines carry the same train.
    assert.ok(await print.locator(".graf-blad").evaluateAll(sheets => sheets.every(svg => {
      const paths = svg.querySelectorAll(".tag path");
      const first = svg.querySelector(".tagg .nr");
      return first && paths.length === svg.querySelectorAll(".tagg").length &&
        [...paths].every(p => p.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        [...svg.querySelectorAll(".tagg")].every(g => {
          const ref = g.querySelector("use")?.getAttribute("href");
          return ref && document.getElementById(ref.slice(1))?.ownerSVGElement === svg;
        });
    })));
    // On the main line, 20:37–20:43 and 20:47–20:48 used to print as one number, 34.
    const sheet = print.locator(".utskriftssida").nth(labels.indexOf(main));
    const rings = await sheet.locator(".intervall circle").evaluateAll(els => els.map(el => ({
      n: el.closest("[data-fynd]").dataset.fynd, x: el.cx.baseVal.value, y: el.cy.baseVal.value, r: el.r.baseVal.value,
    })));
    assert.deepEqual(rings.map(k => k.n), ["1", "3", "4"]);
    for (const [i, a] of rings.entries()) {
      for (const b of rings.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r + 2, JSON.stringify([a, b]));
    }
    const bytes = await reader.pdf({ preferCSSPageSize: true, printBackground: true });
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), labels.length);
    for (const sheet of pdf.getPages()) {
      const { width, height } = sheet.getSize();
      assert.ok(Math.abs(width - 1191) < 2 && Math.abs(height - 842) < 2);
    }
    await print.evaluate(el => el.replaceChildren());
  }
  await reader.setViewportSize({ width: 320, height: 790 });
  const inTjarby = reader.locator("#graph-findings li").filter({ hasText: "i Tjärby samtidigt" });
  for (const time of ["05:29", "14:56", "16:26"]) {
    const finding = inTjarby.filter({ hasText: time });
    await finding.getByRole("button", { name: "Visa " + time }).press("Enter");
    const n = await finding.locator(".fyndnummer").innerText();
    assert.ok(await reader.locator(`#graph [data-fynd="${n}"] circle`).evaluate(el => {
      const frame = el.closest(".graf-rulla"), view = frame.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const header = document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().bottom ?? 0;
      return frame === document.activeElement && r.left >= view.left && r.right <= view.right &&
        r.top >= header && r.bottom < innerHeight;
    }));
  }
  await line.selectOption({ label: "2 · Industrispor" });
  assert.equal(await inTjarby.getByRole("button").count(), 0);
  const smaller = reader.locator("#zoom-out");
  for (let i = 0; i < 7 && await smaller.isEnabled(); i++) await smaller.press("Enter");
  const branch = reader.locator("#graph .graf-rulla");
  const stop = branch.locator(".tagg").filter({ hasText: "RE 54205" });
  const number = stop.locator(".nr");
  const link = stop.locator(".hanvisning");
  assert.equal(await number.textContent(), "54205");
  assert.equal(await stop.locator("use").evaluate(el =>
    document.getElementById(el.getAttribute("href").slice(1)).getAttribute("d")), "M369.0,36.0 L371.0,36.0");
  assert.equal(await link.evaluate(el => el.points[0].x), 370);
  // The complete number and its leader appear together. Never leave half a
  // number or a line pointing at a different train when scrolling sideways.
  const start = await number.evaluate(el => el.x.baseVal[0].value);
  await branch.evaluate((el, x) => { el.scrollLeft = x + 4; }, start);
  await number.waitFor({ state: "hidden" });
  await link.waitFor({ state: "hidden" });
  await branch.evaluate((el, x) => { el.scrollLeft = x - 20; }, start);
  await number.waitFor();
  await link.waitFor();
  // RE 535 visits Tjärby twice. The earlier visit on track 3 is not part
  // of the conflict. Open the exact pair by keyboard, then lift the filter.
  assert.equal(await inTjarby.getByRole("link").count(), 0);
  await line.selectOption({ label: main });
  await inTjarby.filter({ hasText: "14:56" }).getByRole("link", { name: /Visa i Data/ }).press("Enter");
  const visits = reader.locator('[aria-labelledby="block-calls"] tbody tr[tabindex]');
  const scope = reader.locator("#graph-visits.grafbesok:focus");
  await scope.waitFor();
  const visitUrl = reader.url();
  assert.ok(await scope.evaluate(el =>
    el.getBoundingClientRect().top >= document.querySelector(".tm-sidhuvud").getBoundingClientRect().bottom));
  assert.ok(await visits.last().evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  assert.deepEqual(await visits.evaluateAll(list => list.map(row =>
    [...row.querySelectorAll("td")].slice(0, 5).map(cell => cell.innerText.trim()))), [
    ["RE 535", "Tjärby", "2", "14:56", "14:56"], ["G 47525", "Tjärby", "2", "14:56", "14:56"],
  ]);
  assert.equal(await reader.locator("#save").count(), 0);
  await scope.getByRole("button", { name: "Ta bort urvalet" }).press("Enter");
  await reader.locator("#row-count:focus").waitFor();
  assert.ok(await visits.count() > 2);
  await reader.setViewportSize({ width: 1440, height: 900 });
  assert.deepEqual(writes, []);
  assert.deepEqual(await get(path), draft);
  console.log("Läsning utan inloggning · Tjärby–Rotebro, fredag och lördag, 113 tåg i Sverige, 61 i Danmark, 1 och 9 liggande A3-sidor");
  await nightTrain({ page, reader, open, get, path });
  // Munkerød is now different. Never open an old selection against a new
  // revision, even if the conflict at Tjärby still has the same id.
  await reader.goto(visitUrl);
  const latest = await get(path);
  const reviewVisits = reader.getByRole("button", { name: "Granska fynden i revision " + latest.revision });
  await reviewVisits.waitFor();
  assert.equal(await visits.count(), 0);
  await reviewVisits.press("Enter");
  await reader.locator("#block-check:focus").waitFor();
  await reader.goto(open("versioner"));
  const following = reader.locator("#findings li").filter({ hasText: "122 följer tåg 4104" });
  await following.getByRole("link", { name: /Visa i Graf/ }).press("Enter");
  const interval = reader.locator("#graph-findings li").filter({ hasText: "122 följer tåg 4104" });
  await interval.getByRole("link", { name: /Visa i Data/ }).press("Enter");
  await scope.waitFor();
  assert.equal(await visits.count(), 4);
  assert.equal(await visits.filter({ hasText: "4104" }).count(), 2);
  assert.equal(await visits.filter({ hasText: "122" }).count(), 2);
  assert.deepEqual(await get(path), latest);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
} catch (error) {
  // Only a known test file and a line number in the annotation. No page or request data.
  const frame = error?.stack?.match(/^\s*at [^\n]*?\/(trafikkontroll|nattag)\.mjs:(\d+):\d+\)?$/m);
  const source = frame ? frame[1] + ".mjs,line=" + frame[2] : "trafikkontroll.mjs";
  console.log("::error file=apps/planering/e2e/" + source + "::Planering · Graf, Data och Versioner");
  throw error;
} finally {
  await browser.close();
}
