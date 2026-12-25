// #355 and #524. PIN and one-time code against a disposable local Hub.
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const baseURL = process.env.PROV_ADRESS;
assert.match(baseURL ?? "", /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const api = "/api/drift/1";
const log = /\/api\/drift\/1\/(log|refusals)(\?|$)/;
const errors = [], downloads = [];
const pathOf = r => new URL(r.url()).pathname;
const frame = tab => tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const picture = async (tab, name) => {
  if (!process.env.PROV_BILDER) return;
  await mkdir(process.env.PROV_BILDER, { recursive: true });
  await tab.screenshot({path:join(process.env.PROV_BILDER,"logg-"+name+".png")});
};
try {
  const page = async width => {
    const tab = await browser.newPage({ locale: "sv-SE", baseURL, viewport: { width, height: 900 }, timezoneId: "Europe/Stockholm" });
    tab.setDefaultTimeout(15000);
    tab.on("pageerror", error => errors.push(error.message));
    tab.on("download", file => downloads.push(file));
    return tab;
  };
  const admin = await page(1280);
  assert.equal((await admin.request.post("/api/hub/login", {data: {pin: process.env.PROV_PIN}})).status(), 200);
  const get = async path => {
    const response = await admin.request.get(api + path);
    assert.ok(response.ok(), path);
    return response.json();
  };
  const restart = async () => {
    const old = await get("/now");
    assert.equal(old.meet_id, "provbanan");
    assert.equal((await admin.request.post(api + "/start", { data: { version: 1, expected_run: old.run_key } })).status(), 201);
    const current = await get("/now");
    assert.notEqual(current.run_key, old.run_key);
    assert.equal(current.meet_id, old.meet_id);
    assert.equal(current.version, old.version);
    return current;
  };
  const clock = async () => {
    for (const action of ["start", "stop"]) {
      const result = await admin.request.post(api + "/clock", {data: {action}});
      assert.equal(result.status(), 200);
    }
  };
  const live = tab => tab.locator(".log-status .live");
  const search = admin.getByRole("searchbox", {name:"Sök i loggen"});

  // The log can arrive before the first Nu snapshot. A search already made
  // in that journal belongs to it. A real restart must still clear it.
  await restart();
  await clock();
  for (const change of [false, true]) {
    const first = Promise.withResolvers();
    const endpoint = "**" + api + "/now";
    await admin.route(endpoint, async route => { await first.promise; await route.continue(); });
    try {
      await admin.goto("/drift/logg", { waitUntil: "domcontentloaded" });
      await live(admin).waitFor();
      await search.fill("Klockan");
      await admin.locator("#log tr:not(:has(.tom))").nth(1).waitFor();
      if (!change) await picture(admin, "tidig-sokning");
      if (change) await restart();
      first.resolve();
      await admin.locator("#clock").filter({hasText: "06:00"}).waitFor();
      await picture(admin, change ? "annan-korning" : "samma-korning");
      assert.equal(await search.inputValue(), change ? "" : "Klockan", "Sökningen ska följa körningen i Logg.");
      if (!change) {
        assert.ok(await search.evaluate(field => field === document.activeElement));
        await live(admin).waitFor();
        await admin.locator("#log tr:not(:has(.tom))").nth(1).waitFor();
      }
    } finally {
      first.resolve();
      await admin.unroute(endpoint);
    }
  }

  // Keep the log requests waiting. Nu already knows about the new run.
  await restart();
  await clock();
  await admin.goto("/drift/logg");
  await live(admin).waitFor();
  await search.fill("Klockan");
  await admin.locator("#log tr:not(:has(.tom))").nth(1).waitFor();
  let unblock;
  const delayed = new Promise(resolve => { unblock = resolve; });
  await admin.route(log, async route => { await delayed; await route.continue(); });
  try {
    const next = await restart();
    await admin.waitForResponse(async r => pathOf(r) === api + "/now" && (await r.json()).run_key === next.run_key);
    await frame(admin);
    await picture(admin, "ny-korning");
    assert.equal(await search.inputValue(), "", "Sökningen följde med när Nu redan visade nästa körning.");
    assert.equal(await admin.locator("#log tr:not(:has(.tom))").count(), 0, "Rader från föregående körning visas.");
    assert.equal(await live(admin).count(), 0);
  } finally {
    unblock();
  }
  await live(admin).waitFor();
  await admin.unroute(log);
  assert.equal(await admin.locator("#log tr:not(:has(.tom))").count(), 1);
  assert.equal(downloads.length, 0);
  // This time both log replies reach the browser first. A matching pair
  // from another run is still wrong for the plan and labels on screen.
  const gate = Promise.withResolvers();
  await admin.route("**" + api + "/now", async route => { await gate.promise; await route.continue(); });
  let current;
  try {
    current = await restart();
    await admin.locator("#log-train").selectOption("101");
    await admin.getByText("Körningen har bytts eller kan inte verifieras. Läs om loggen.").waitFor();
    assert.equal(await live(admin).count(), 0);
    assert.equal(await admin.locator("#log-train").inputValue(), "");
    assert.equal(await admin.locator("#export-json").isDisabled(), true);
  } finally { gate.resolve(); }
  await live(admin).waitFor();
  await admin.unroute("**" + api + "/now");
  assert.equal((await get("/now")).run_key, current.run_key);

  // The actual station protocol creates a contact and one denied departure
  // on the local Hub. No response bodies are mocked in this test.
  const here = "nby";
  const send = async (path, data, status) => {
    const response = await admin.request.post(path, {data});
    assert.equal(response.status(), status);
    return response.json();
  };
  const man = async () => {
    const code = (await get("/connect")).code;
    const {client_id} = await send("/api/station/1/connect", {
      kind: "tkl", name: "TKL Norrby", software: "prov", wants: [here], code,
    }, 201);
    await send(api + "/clients/approve", {client_id, places: [here]}, 200);
    const {key} = await (await admin.request.get("/api/station/1/connect/" + client_id)).json();
    const headers = {Authorization: "Bearer " + key};
    const {context} = await (await admin.request.get("/api/station/1/places/" + here, { headers })).json();
    const refusal = await admin.request.post("/api/station/1/commands", {headers, data: {
      message_id: "prov-101", client_id, place: here, context, action: "train.departed", payload: {call: "t101-nby"},
    }});
    assert.equal((await refusal.json()).status, "rejected");
    assert.equal((await get("/refusals")).length, 1);
  };
  const open = async tab => {
    // Keep timed polls from consuming the delayed request intended for an export.
    await tab.clock.install({ time: new Date("2026-12-14T09:00:00Z") });
    await tab.clock.pauseAt(new Date("2026-12-14T09:00:01Z"));
    await tab.goto("/drift/logg");
    await live(tab).waitFor();
    await tab.getByText("Tåget saknar beviljad klarering.", {exact: false}).first().waitFor();
  };
  const atStation = async tab => {
    const arrived = tab.waitForResponse(r => pathOf(r) === api + "/log" && new URL(r.url()).searchParams.get("place") === here);
    await tab.getByLabel("Driftplats", {exact: true}).selectOption(here);
    assert.equal((await arrived).status(), 200);
    await live(tab).waitFor();
  };
  await man();

  const control = await page(1280);
  assert.equal((await control.request.post("/api/hub/login", {data: {pin: process.env.PROV_PIN}})).status(), 200);
  await open(control);
  await atStation(control);
  await control.getByText("Exportera urvalet", { exact: true }).click();
  const [selected] = await Promise.all([control.waitForEvent("download"), control.locator("#export-json").click()]);
  const entries = JSON.parse(await readFile(await selected.path(),"utf8"));
  assert.ok(entries.some(row => row.kind === "place.manned"));
  assert.ok(entries.some(row => row.reason === "departure_not_reserved"));
  const searchCommand = control.getByRole("searchbox", {name:"Sök i loggen"});
  for (const query of ["avgång", "train.departed"]) {
    await searchCommand.fill(query);
    await control.getByText("Visar 1 av 1").waitFor();
    const denied = control.locator("#log tr").filter({hasText:"Avvisat"});
    assert.match(await denied.innerText(), /Avgång: Tåget saknar beviljad klarering/);
    assert.equal(await denied.locator("td").nth(3).innerText(), "101");
  }
  await searchCommand.fill("");
  await control.getByText("CSV och JSON för hela träffen", {exact:true}).click();
  const whole = control.getByRole("button", {name:"Hela träffen som JSON"});

  // Log from A, refusals from B. All replies come from the server.
  const changed = Promise.withResolvers();
  await control.route(log, async route => {
    if (pathOf(route.request()) === api + "/log") {
      const first = await route.fetch();
      assert.equal(first.status(), 200);
      await route.fulfill({ response: first });
      await restart();
      changed.resolve();
    } else {
      await changed.promise;
      await route.continue();
    }
  });
  await whole.click();
  await control.getByText("Körningen har bytts eller kan inte verifieras. Läs om loggen.").waitFor();
  assert.equal(await live(control).count(), 0);
  assert.equal(await control.locator("#log time").count(), 0);
  assert.equal(downloads.length, 1, "En fil sparades med olika körningar i händelser och avvisningar.");
  await control.close();

  // A new one-time dispatcher can read this run and save a station PDF.
  // Remove the role between creating the next PDF and its final access check.
  await man();
  const guest = await page(390);
  const once = await send(api + "/codes", { name: "Provledare" }, 201);
  assert.equal((await guest.request.post("/api/hub/login/code", { data: {code:once.code} })).status(), 200);
  const inside = await get("/let-in");
  assert.equal(inside.length, 1);
  await open(guest);
  await atStation(guest);
  await guest.getByText("PDF per driftplats", { exact:true }).click();
  const pdf = guest.getByRole("button", { name: "Hämta PDF" });
  const [file] = await Promise.all([guest.waitForEvent("download"), pdf.click()]);
  assert.match(file.suggestedFilename(), /-nby\.pdf$/);
  assert.match((await PDFDocument.load(await readFile(await file.path()))).getTitle(), /Norrby/);
  let reads = 0;
  await guest.route(/\/api\/drift\/1\/log\?/, async route => {
    if (++reads === 2) {
      const removed = await admin.request.post(api + "/let-in/" + inside[0].person + "/remove");
      assert.equal(removed.status(), 204);
    }
    await route.continue();
  });
  const denied = guest.waitForResponse(r => pathOf(r) === api + "/log" && [401,403].includes(r.status()));
  await pdf.click();
  await denied;
  await guest.getByRole("heading", { name: "Logga in", exact: true }).waitFor();
  await guest.getByText("Exporten avbröts. Du har inte längre tillgång till loggen.").waitFor();
  assert.equal(reads, 2);
  assert.equal(await guest.locator("#log time").count(), 0);
  assert.equal(await guest.locator("#log-export").count(), 0);
  assert.equal(await guest.getByRole("button", { name:"Anslut", exact:true }).count(), 0);
  assert.equal(await guest.getByText("Logga ut", { exact:true }).count(), 0);
  assert.ok(await guest.getByText("Till inloggningen", { exact:true }).isVisible());
  await picture(guest, "rollen-togs-bort");
  assert.equal(downloads.length, 2, "En PDF sparades efter återkallelsen.");
  assert.equal((await get("/let-in")).length, 0);
  console.log("Urval och stations-PDF gick att läsa. Hel export vid körningsbyte och PDF med återkallad roll stoppades.");

  assert.deepEqual(errors, []);
  console.log("Logg tömde det gamla urvalet vid omstart av samma version.");
} finally {
  await browser.close();
}
