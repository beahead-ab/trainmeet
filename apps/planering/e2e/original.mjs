// PLAN-38, PLAN-40. Two separate sessions on the disposable local Hub.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright-core";
import { loseReceipt } from "./brutet.mjs";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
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
  const { meet } = await post(meetings, { name: "Körpapper", first_date: "2026-10-30", last_date: "2026-11-01" });
  const plan = meetings + "/" + meet.id;
  const { source, review } = await file(plan + "/sources",
    await readFile("integrationer/tests/fixtures/varnamo.json.gz"), { name: "varnamo.json.gz" });
  const initial = await post(plan + "/sources/" + source.id + "/apply", review);

  const duty = initial.package.duties[0].id;
  const url = plan + "/duties/" + duty + "/original.pdf";
  const book = await PDFDocument.create();
  for (const width of [400, 500, 600]) book.addPage([width, 800]).drawText("Prov " + width, { x: 70, y: 680 });
  const sheets = Buffer.from(await book.save());
  const view = page.locator("#forarna-original");
  const select = view.locator("select");
  const field = view.locator("input[type=number]");
  const confirm = view.locator(".att-kolla button.fara");
  const notice = view.locator("#original-review:focus");
  const button = name => view.getByRole("button", { name, exact: true });
  const choose = async () => {
    await select.selectOption(duty);
    await view.locator(".original-val").waitFor();
    assert.equal(await notice.count(), 0);
  };
  const prepare = async (start, end) => {
    await field.first().fill(String(start));
    await field.last().fill(String(end));
    await button("Förbered sidorna").press("Enter");
    await view.locator('a[href^="blob:"]').waitFor();
  };
  const widths = async bytes => (await PDFDocument.load(bytes)).getPages().map(p => p.getWidth());
  const original = async () => {
    const result = await writer.get(url);
    assert.ok(result.ok());
    return result.body();
  };
  // Chromium does not always include a File body in the Playwright request.
  // Inspect the exact selection passed to fetch, including the refused write.
  await page.addInitScript(endpoint => {
    window.selections = [];
    const submit = window.fetch.bind(window);
    window.fetch = (input, config) => {
      if (config?.body instanceof Blob && new URL(input, location.href).pathname === endpoint) {
        window.selections.push(config.body);
      }
      return submit(input, config);
    };
  }, url);
  const selected = async index => widths(Uint8Array.from(await page.evaluate(async i =>
    Array.from(new Uint8Array(await window.selections[i].arrayBuffer())), index)));
  const sent = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === url) sent.push(r);
  });
  const act = async (control, revision, expected, lost = false) => {
    if (lost) await loseReceipt(page, url);
    const count = sent.length;
    const wait = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === url);
    await control.press("Enter");
    const result = await wait;
    assert.equal(result.status(), expected);
    assert.equal(new URL(result.url()).searchParams.get("revision"), String(revision));
    if (expected === 412 || lost) {
      await notice.filter({ hasText: "revision " + (revision + 1) }).waitFor();
      assert.match(await notice.innerText(), lost ? /Sparningen kunde inte bekräftas/ : /Utkastet har ändrats/);
      await page.keyboard.press("Enter");
      assert.equal(await select.inputValue(), "");
      assert.equal(await confirm.count(), 0);
      assert.equal(await view.locator('a[href^="blob:"]').count(), 0);
      assert.ok(await notice.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom
          && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
      }));
    } else {
      await view.locator(".original-val").waitFor({ state: "detached" });
    }
    assert.equal(sent.length, count + 1);
    return result.json();
  };
  const edit = (revision, phone) => post(plan + "/changes", { revision, changes: [{ place: "p4", phone }] });
  await page.goto("/planering/" + meet.id + "/forarna");
  await choose();
  await view.locator('input[type="file"]').setInputFiles({ name: "ovning.pdf", mimeType: "application/pdf", buffer: sheets });
  await prepare(1, 1);
  const first = await act(button("Spara till tjänsten"), initial.revision, 200);
  const saved = await original();
  assert.deepEqual(await widths(saved), [400]);
  assert.deepEqual(await selected(0), [400]);

  await choose();
  await prepare(2, 3);
  const changed = await edit(first.revision, "317");
  await act(button("Ersätt originalet"), first.revision, 412);
  assert.deepEqual(await get(plan), changed);
  assert.deepEqual(await original(), saved);
  assert.deepEqual(await selected(1), [500, 600]);
  if (process.env.PROV_BILDER) {
    await mkdir(process.env.PROV_BILDER, { recursive: true });
    await page.screenshot({ path: join(process.env.PROV_BILDER, "original-omval.png"), animations: "disabled" });
  }
  await choose();
  assert.deepEqual(await field.evaluateAll(nodes => nodes.map(n => n.value)), ["", ""]);
  await prepare(2, 2);
  const next = await act(button("Ersätt originalet"), changed.revision, 200, true);
  if (process.env.PROV_BILDER) {
    await page.screenshot({ path: join(process.env.PROV_BILDER, "original-brutet.png"), animations: "disabled" });
  }
  await choose();
  assert.deepEqual(await field.evaluateAll(nodes => nodes.map(n => n.value)), ["", ""]);
  await button("Ta bort original").waitFor();
  const revised = await original();
  assert.deepEqual(await widths(revised), [500]);
  assert.deepEqual(await selected(2), [500]);
  await post(plan + "/versions", { revision: next.revision });
  const pkg = await get(plan + "/versions/1");
  assert.equal(pkg.duties[0].original_sha256, next.package.duties[0].original_sha256);
  console.log("Tre provsidor · sida 1 kvar efter äldre val, bara sida 2 med efter ny granskning");

  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await choose();
  await button("Ta bort original").press("Enter");
  await confirm.waitFor();
  const revision = (await get(plan)).revision;
  const latest = await edit(revision, "318");
  await act(confirm, revision, 412);
  assert.deepEqual(await get(plan), latest);
  assert.deepEqual(await original(), revised);
  await choose();
  await button("Ta bort original").press("Enter");
  const kept = await act(confirm, latest.revision, 200, true);
  await choose();
  assert.equal(await button("Ta bort original").count(), 0);
  assert.equal(kept.package.places.find(p => p.id === "p4").phone, "318");
  assert.equal((await writer.get(url)).status(), 404);
  assert.deepEqual(await get(plan + "/versions/1"), pkg);
  assert.deepEqual(errors, []);
  console.log("Ta bort original · 318 kvar, nytt val, PDF kvar i publicerad version 1");
} finally {
  await browser.close();
}
