// STUDIO-05 and STUDIO-27 (#760). Two screens running the real web app with
// simulated answers from one TKL. No contact with a layout or a device.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = process.env.PROV_TKL ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL(process.env.PROV_TKL ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));

const idle = {
  level: 2, simulator: "kor", running: false, passed: 0, failed: 0, done: 0, total: 3,
  tried: false, invalidated: false, routes: [], message: "Stationen är inte provad i Studio › Prova.",
  provkor: { available: false, running: false, done: 0, total: 0, routes: [] },
};
const routes = ["1", "2", "3"].map(start => ({ kind: "train", start, end: "4", pieces: [], result: "passed" }));
const stopped = "Prova avbröts efter 0 av 3 vägar.";
let view = idle;
const actions = [], errors = [], answers = [];
const test = "studio/prova";
const isRead = r => r.url().endsWith("/" + test) && r.request().method() === "GET";
const delayNext = () => ({ held: Promise.withResolvers(), release: Promise.withResolvers() });
let delayed;
let refuse = false;
let unreadable = false;
let otherPaused = false;
const outdated = "Svaret gäller en tidigare väg. Granska vägen som visas nu innan du svarar.";

async function respond(route, first) {
  const req = route.request();
  const path = new URL(req.url()).pathname.slice("/api/tkl/1/".length);
  if (req.method() === "POST") {
    actions.push(path);
    if (path === test + "/start") {
      if (refuse) return route.fulfill({ status: 409, json: { detail: "En annan skärm har startat provet." } });
      view = { ...idle, running: true, route: routes[0], pending: routes.slice(1), message: null };
    } else if (path === test + "/stop") {
      view = { ...idle, message: stopped };
    } else if (path === test + "/provkor/answer") {
      const answer = req.postDataJSON();
      answers.push(answer);
      if (answer.step_id !== view.provkor.step_id) {
        otherPaused = false;
        return route.fulfill({ status: 409, json: { detail: outdated } });
      }
      view = { ...view, provkor: { ...view.provkor, done: 1, route: routes[1], step_id: "steg2", question: "Stämmer väg 2?" } };
    } else errors.push(path);
    return route.fulfill({ json: view });
  }
  if (path === test && !first && otherPaused) {
    return route.fulfill({ json: otherPaused });
  }
  if (path === test) {
    if (unreadable && first) return route.fulfill({ status: 503, json: { detail: "Provet gick inte att läsa." } });
    const snapshot = view;
    if (first && delayed && (snapshot.running || snapshot.provkor.running)) {
      const gate = delayed;
      delayed = null;
      gate.held.resolve();
      await gate.release.promise;
      return route.fulfill({ json: snapshot, headers: { "X-Provsvar": "sent" } });
    }
    return route.fulfill({ json: snapshot });
  }
  const values = {
    state: { mode: "local", software: "TKL", set_up: true, unlocked: true, station: { name: "Provby", station_id: "provby", level: 2 } },
    studio: { versions: [] }, connection: { connected: false }, program: { installation: "manual", version: "0.1.0", state: "idle" },
    "studio/model": { panel: null }, hubs: [],
  };
  if (!(path in values)) errors.push(path);
  return route.fulfill({ json: values[path] ?? {} });
}

async function release(page, gate) {
  const old = page.waitForResponse(r => isRead(r) && r.headers()["x-provsvar"] === "sent");
  gate.release.resolve();
  await (await old).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function hold(gate) {
  await Promise.race([gate.held.promise, delay(12_000, null, { ref: false }).then(() => assert.fail("Inget lässvar att fördröja."))]);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1440, height: 900 } });
  const other = await browser.newPage({ locale: "sv-SE", viewport: { width: 390, height: 844 } });
  for (const screen of [page, other]) {
    screen.setDefaultTimeout(12_000);
    screen.on("pageerror", e => errors.push(e.message));
    await screen.route("**/api/**", route => respond(route, screen === page));
    await screen.goto(url.origin + "/studio/prova");
    await screen.getByText(idle.message).waitFor();
  }
  const status = page.getByRole("region", { name: "Provet" });
  const start = status.getByRole("button", { name: "Starta Prova" });
  const cancel = status.getByRole("button", { name: "Avbryt" });
  const stop = delayNext();
  delayed = stop;
  await start.focus();
  await page.keyboard.press("Enter");
  await hold(stop);
  await other.getByText("Provat 0 av 3 vägar", { exact: false }).waitFor();
  for (const screen of [page, other]) {
    await screen.getByText("Provas nu · Tågväg 1 → 4").waitFor();
    assert.equal(await screen.locator(".prov-nu").count(), 1);
    assert.equal(await screen.locator(".prov-vantar").count(), 2);
    assert.equal(await screen.locator(".prova-vag").count(), 0);
    await screen.getByRole("button", { name: "Växlingsvägar 0" }).press("Enter");
    assert.equal(await screen.locator(".prov-nu").count(), 0);
    await screen.getByRole("button", { name: "Tågvägar 3" }).press("Enter");
    assert.equal(await screen.locator(".prov-nu").count(), 1);
    await screen.getByRole("button", { name: "Alla 3" }).press("Enter");
  }
  await cancel.click();
  await status.getByText(stopped).waitFor();
  await other.getByText(stopped).waitFor();
  await release(page, stop);
  assert.match(await status.innerText(), /Prova avbröts/);
  for (const screen of [page, other]) {
    assert.equal(await screen.locator(".prov-nu, .prov-vantar").count(), 0);
    assert.equal(await screen.getByText(/Provas nu/).count(), 0);
  }
  assert.equal(await cancel.count(), 0);
  assert.ok(await start.isEnabled());
  for (const screen of [page, other]) {
    const width = screen.viewportSize().width;
    assert.ok(await screen.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), String(width));
    if (process.env.PROV_BILDER) {
      await mkdir(process.env.PROV_BILDER, { recursive: true });
      await screen.screenshot({ path: join(process.env.PROV_BILDER, "provsvar-" + width + ".png"), fullPage: true });
    }
  }

  // A background refresh must not erase a rejected action or retry it.
  refuse = true;
  await start.click();
  const error = page.getByText("En annan skärm har startat provet.");
  await error.waitFor();
  await page.waitForResponse(isRead);
  await page.waitForResponse(isRead);
  assert.ok(await error.isVisible());
  assert.deepEqual(actions, [test + "/start", test + "/stop", test + "/start"]);

  // Follow a completed test, then a different model, on the other screen.
  view = { ...idle, done: 3, passed: 3, routes, tried: true, message: null };
  await other.getByText("Klart", { exact: true }).waitFor();
  view = { ...idle, invalidated: true, message: "Stationsmodellen har ändrats sedan Prova kördes." };
  await other.getByText(view.message).waitFor();
  assert.equal(await other.getByText("Klart", { exact: true }).count(), 0);

  // The next question must not be replaced by a delayed copy of the first.
  view = { ...idle, level: 3, provkor: { ...idle.provkor, available: true, running: true, total: 3, route: routes[0], step_id: "steg1", question: "Stämmer väg 1?" } };
  await page.getByText("Stämmer väg 1?").waitFor();
  await other.getByText("Stämmer väg 1?").waitFor();
  otherPaused = view;
  // Do not infer that the simulator is the only thing running, or accept a
  // decision about a question we can no longer refresh.
  unreadable = true;
  await page.getByText("Senaste svar · läget är okänt").waitFor();
  assert.equal(await page.getByText("Prova · simulator").count(), 0);
  for (const name of ["Ja, det stämmer", "Nej, fel", "Hoppa över"]) {
    assert.ok(await page.getByRole("button", { name }).isDisabled());
  }
  assert.ok(await page.getByRole("button", { name: "Avsluta Provkör" }).isEnabled());
  unreadable = false;
  await page.getByText("Senaste svar · läget är okänt").waitFor({ state: "hidden" });
  assert.deepEqual(answers, []);
  const question = delayNext();
  delayed = question;
  await hold(question);
  await page.getByRole("button", { name: "Ja, det stämmer" }).press("Enter");
  await page.getByText("Stämmer väg 2?").waitFor();
  await release(page, question);
  assert.match(await page.getByRole("alertdialog").innerText(), /Stämmer väg 2/);
  assert.equal(await page.getByRole("alertdialog").locator(":focus").count(), 0);
  await other.getByText("Stämmer väg 1?").waitFor();
  await other.getByRole("button", { name: "Hoppa över" }).click();
  await other.getByText(outdated).waitFor();
  await other.getByText("Stämmer väg 2?").waitFor();
  await other.waitForResponse(isRead);
  assert.ok(await other.getByText(outdated).isVisible());
  for (const width of [390, 320]) {
    await other.setViewportSize({ width, height: 844 });
    await other.getByText("Stämmer väg 2?").waitFor();
    const bounds = await other.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      tabs: Array.from(document.querySelectorAll('nav[aria-label="Studio"] button'), b => b.getBoundingClientRect().right),
    }));
    assert.ok(bounds.page <= width + 1 && bounds.tabs.length === 7 && bounds.tabs.every(x => x <= width + 1), JSON.stringify(bounds));
  }
  assert.deepEqual(answers, [{ answer: "right", step_id: "steg1" }, { answer: "skip", step_id: "steg1" }]);
  assert.equal(actions.length, 5);
  assert.deepEqual(errors, []);
  console.log("Studio · två skärmar, Avbryt, nekad start, Klart, ny modell och två frågor i Provkör, avbrott i kontakten och ett sent svar.");
} finally {
  await browser.close();
  await server?.close();
}
