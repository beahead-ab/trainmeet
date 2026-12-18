// Klienter, signed in as dispatcher. Same places and client counts as img/hub/klienter.jpg.
// No real keys, hardware, phones or people. Only the local Vite server receives requests.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { remoteArea } from "./fjarrstyrning.mjs";
import { admission } from "./inslappta.mjs";

const places = ["Västby", "Mellby", "Sjöhagen", "Östby", "Fy Norr", "Fy Syd"].map((name, i) => ({
  place: ["v", "m", "s", "o", "n", "f"][i], code: name.slice(0, 3), name,
}));
const now = { meet_id: "grimslov", name: "Grimslöv 2027", version: 1, traffic_day: "sat", game_day: 2,
  clock: { time: "14:32", seconds: 52320, speed: 4, running: true, game_day: 2 },
  places, legs: [], clearances: [], changes: [],
};
const server = await createServer({ configFile: false, root: "apps/trafikledning", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390, 320, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1920 ? 1543 : 844 }, locale: "sv-SE" });
    page.setDefaultTimeout(5000);
    const time = new Date("2026-12-13T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const client = (client_id, name, kind, places, more = {}) => ({
      client_id, name, kind, places, status: "approved", side: "both", contact_seconds: 1, in_contact: true, ...more,
    });
    const box = { language: "sv", display: { rows: 2, cols: 16 } };
    const clients = [
      client("tv", "TKL Västby", "tkl", ["v"]),
      client("tm", "TKL Mellby", "tkl", ["m"], { controls: ["s"] }),
      client("to", "TKL Östby", "tkl", ["o"], { in_contact: false, contact_seconds: 61 }),
      client("b1", "TMBOX-B5720Q", "tmbox", ["m"], box),
      client("b2", "TMBOX-A7K2C3", "tmbox", ["v"], { ...box, side: "left" }),
      client("b3", "TMBOX-R2D44X", "tmbox_web", ["m"], { ...box, side: "right" }),
      client("app", "Bertils iPhone", "tmbox_app", ["o"]),
      ...["clock", "tracks", "overview", "graph"].map((view, i) =>
        client("s" + i, i < 2 ? "Pi Grimslöv · utgång " + (i + 1) : "Mac mini entrén · skärm " + (i - 1), "screen", [], { view })),
    ];
    let restored = false;
    const automation = () => ({
      places: places.map((p, i) => ({ ...p, ...[
        { mode: "manned", operator: "tv", present: ["tv", "b2"] },
        { mode: "manned", operator: "tm", present: ["tm", "b1", "b3"] },
        { mode: "remote", controller: "tm", present: [] },
        restored ? { mode: "manned", operator: "to", present: ["to", "app"] }
          : { mode: "no_contact", operator: "to", takes_over_in: 59, present: [] },
        { mode: "automatic" }, { mode: "automatic" },
      ][i] })),
      halts: { e: "Ekudden", t: "Torp" },
    });
    let finish, holdList = false, releaseList;
    const oldList = new Promise(resolve => { releaseList = resolve; });
    const held = new Promise(resolve => { finish = resolve; });
    const writes = [];
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET") {
        const change = request.postDataJSON();
        writes.push({ path, change });
        const item = clients.find(c => c.client_id === change.client_id);
        if (!item) return route.fulfill({ status: 422, json: {} });
        if (path.endsWith("/approve")) await held;
        if (path.endsWith("/track")) {
          item.track_questions = item.track_questions.filter(q => q.reference !== change.answer.reference);
          return route.fulfill({ json: item });
        }
        Object.assign(item, change, { status: "approved" });
        for (const w of item.wanted ?? []) if (change.places?.includes(w.place)) w.status = "approved";
        return route.fulfill({ json: item });
      }
      const reply = {
        "/api/hub": { name: "Hubben", set_up: true, admin: true, logged_in: true },
        "/api/version": {}, "/api/planering/1/meets": [],
        "/api/drift/1/now": now, "/api/drift/1/clients": clients,
        "/api/drift/1/automation": automation(), "/api/drift/1/let-in": [], "/api/drift/1/phones": [],
      }[path];
      if (path.endsWith("/clients") && holdList) {
        const before = structuredClone(reply);
        holdList = false;
        await oldList;
        return route.fulfill({ json: before });
      }
      return route.fulfill({ status: reply ? 200 : 404, json: reply ?? {} });
    });
    const update = async () => {
      const refreshed = page.waitForResponse(r => r.url().endsWith("/clients"));
      await page.clock.fastForward(3100);
      await (await refreshed).finished();
    };
    await page.goto(server.resolvedUrls.local[0] + "drift/klienter");
    await page.locator("#clients").getByText("TKL Östby", { exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await page.locator("#waiting").getAttribute("href"), "/drift/klienter");
    const filters = page.getByRole("group", { name: "Visa", exact: true });
    const choose = name => filters.getByRole("button", { name }).click();
    await choose(/^Skärmar/);
    clients.unshift(
      client("tf", "TKL Fy Syd", "tkl", ["f"], { status: "waiting" }),
      client("bf", "TMBOX-C81F02", "tmbox", [], { ...box, status: "waiting" }),
      client("sf", "SKÄRM-7KQ", "screen", [], { status: "waiting" }),
    );
    await update();
    const queue = page.locator("#waiting-clients");
    await queue.getByText("TKL Fy Syd", { exact: true }).waitFor();
    assert.equal(await queue.locator(":scope > li").count(), 3);
    assert.equal(await page.locator("#waiting-count").textContent(), "3");
    const select = queue.getByLabel("Driftplats för TMBOX-C81F02");
    await select.selectOption("m");
    await queue.getByLabel("Vy för SKÄRM-7KQ").selectOption("graph");
    await update();
    assert.equal(await select.inputValue(), "m");
    await choose(/^Alla/);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER, "klienter-"+width+".png")});
    if (width <= 880) {
      const menu = page.locator(".tm-bottenmeny");
      const items = menu.getByRole("link");
      const geometry = await menu.evaluate(nav => ({
        height: nav.offsetHeight, rows: new Set([...nav.children].map(a => a.offsetTop)).size,
        fits: [...nav.children].every(a => a.scrollWidth <= a.offsetWidth && a.offsetHeight >= 44)
      }));
      console.log(width, geometry);
      assert.equal(geometry.rows, 1);
      assert.ok(geometry.fits);
      assert.deepEqual(await items.allTextContents(), ["Nu", "Klienter", "Logg", "Förare"]);
      assert.equal(await menu.locator('[aria-current="page"]').innerText(), "Klienter");
      await items.first().focus();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Klienter");
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const last = await page.locator("#slapp-in").boundingBox();
      assert.ok(last.y + last.height <= (await menu.boundingBox()).y);
      for (const [label, target] of [["Driftplatser", "client-places-title"], ["Släpp in", "slapp-in-rubrik"]]) {
        await page.getByRole("navigation", { name: "På sidan" }).getByRole("button", { name: label }).click();
        const [id, top, head] = await page.evaluate(() => [document.activeElement.id, document.activeElement.getBoundingClientRect().top, document.querySelector(".hubbhuvud").getBoundingClientRect().bottom]);
        assert.ok(id === target && top > head && top < 680, label + " " + [id, top, head]);
        if (process.env.PROV_BILDER && label === "Driftplatser") await page.screenshot({path:join(process.env.PROV_BILDER, "platser-"+width+".png")});
      }
    }
    const list = page.locator("#clients");
    assert.equal(await list.getByRole("columnheader", { name: "Senast" }).count(), 1, "Kontakt för varje klient");
    assert.match(await list.innerText(), /Kontakt saknas/);
    assert.match(await list.innerText(), /1 min/);
    const placesPanel = page.locator(".klientplatser");
    assert.match(await placesPanel.innerText(), /Fjärrstyrd.*TKL Mellby/);
    assert.match(await placesPanel.innerText(), /Ekudden[\s\S]*Torp[\s\S]*ingen klarering/i);
    assert.match(await placesPanel.innerText(), /automatiken tar över om 1 min/i);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await choose(/^Kontakt saknas/);
    await list.getByText("TKL Östby", { exact: true }).waitFor();
    if (process.env.PROV_BILDER && width < 800) {
      await list.locator(".klientrad").first().evaluate(row => row.scrollIntoView({block: "center"}));
      await page.screenshot({path:join(process.env.PROV_BILDER, "saknas-"+width+".png")});
    }
    assert.equal(await list.getByText("TKL Mellby", { exact: true }).count(), 0);
    assert.equal(await queue.locator(":scope > li").count(), 3);
    restored = true;
    Object.assign(clients.find(c => c.client_id === "to"), { in_contact: true, contact_seconds: 1 });
    await update();
    await list.getByText("TKL Östby", { exact: true }).waitFor({ state: "hidden" });
    await choose(/^Alla/);
    await list.getByText("TKL Östby", { exact: true }).waitFor();
    assert.doesNotMatch(await list.innerText(), /Kontakt saknas/);
    holdList = true;
    const pending = page.waitForRequest(r => r.url().endsWith("/clients"));
    await page.clock.fastForward(3100);
    await pending;
    const approve = queue.getByRole("button", {name: "Godkänn", exact: true});
    await approve.evaluate(b => { b.click(); b.click(); });
    await page.waitForTimeout(70);
    finish();
    await list.getByText("TKL Fy Syd", { exact: true }).waitFor();
    const late = page.waitForResponse(r => r.url().endsWith("/clients"));
    releaseList();
    await (await late).finished();
    await page.waitForLoadState("networkidle");
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].change.places, ["f"]);
    assert.equal(await queue.getByText("TKL Fy Syd", { exact: true }).count(), 0);
    assert.equal(await list.getByText("TKL Fy Syd", { exact: true }).count(), 1);
    await queue.getByRole("button", { name: "Tilldela", exact: true }).click();
    await list.getByText("TMBOX-C81F02", { exact: true }).waitFor();
    await queue.getByRole("button", { name: "Visa", exact: true }).click();
    await list.getByText("SKÄRM-7KQ", { exact: true }).waitFor();
    assert.equal(await queue.count(), 0);
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[1].change.places, ["m"]);
    assert.equal(writes[2].change.view, "graph");
    const edit = list.getByRole("button", { name: "Ändra för TMBOX-C81F02" });
    await edit.click();
    assert.equal(await list.getByLabel("Driftplats för TMBOX-C81F02").inputValue(), "m");
    await list.getByLabel("Sida för TMBOX-C81F02").selectOption("left");
    await list.locator(".klientval").getByRole("button", { name: "Ändra", exact: true }).click();
    const changed = list.locator(".klientrad").filter({ hasText: "TMBOX-C81F02" });
    await changed.getByText(/Vänster · Svenska/).waitFor();
    await page.waitForLoadState("networkidle");
    assert.equal(writes[3].change.side, "left");
    assert.equal(await list.locator(".klientval").count(), 0);
    clients.unshift(client("ios", "Telefon", "tmbox_app", ["v"], { status: "waiting", wanted: [{ place: "v", status: "waiting" }] }));
    await update();
    await queue.getByRole("button", { name: "Godkänn Västby" }).click();
    await page.waitForLoadState("networkidle");
    assert.equal(writes[4].path, "/api/drift/1/clients/approve");
    assert.deepEqual(writes[4].change.places, ["v"]);
    await list.getByText("Telefon", { exact: true }).waitFor();
    assert.equal(await queue.count(), 0);
    await edit.click();
    const form = list.locator(".klientval");
    const toggle = form.locator("summary").filter({hasText: "Fler driftplatser"});
    await toggle.click();
    await form.getByLabel("Sjöhagen", { exact: true }).check();
    await update();
    assert.ok(await form.getByLabel("Sjöhagen", { exact: true }).isChecked());
    assert.equal(await form.getByLabel("Mellby", { exact: true }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.PROV_BILDER) {
      await toggle.scrollIntoViewIfNeeded();
      await page.screenshot({path:join(process.env.PROV_BILDER, "flera-"+width+".png")});
    }
    await form.getByRole("button", { name: "Ändra", exact: true }).click();
    await changed.getByText(/Mellby \+ Sjöhagen/).waitFor();
    assert.deepEqual(writes[5].change.places, ["m","s"]);
    assert.equal(writes[5].change.side, "left");
    await edit.click();
    await toggle.click();
    assert.ok(await form.getByLabel("Sjöhagen", { exact: true }).isChecked());
    await form.getByLabel("Driftplats för TMBOX-C81F02").selectOption("s");
    assert.ok(await form.getByLabel("Mellby", { exact: true }).isChecked());
    await form.getByLabel("Mellby", { exact: true }).uncheck();
    await form.getByRole("button", { name: "Ändra", exact: true }).click();
    await form.waitFor({state:"detached"});
    assert.deepEqual(writes[6].change.places, ["s"]);
    assert.doesNotMatch(await changed.innerText(), /Mellby/);
    console.log(width,"Mellby och Sjöhagen, sidval, omval och återgång till en plats OK");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    // H27. No preselection, keep the same answer across a poll, discard it
    // when the question has changed. Only the active question may be answered.
    const station = clients.find(c => c.client_id === "tm");
    const q = { place: "m", track: "1", station_id: "mellby", suggested: "v", reference: "ref-1",
      alternatives: [{ id: "v", label: "Västra" }, { id: "o", label: "Östra" }] };
    station.track_questions = [q, { ...q, track: "2", reference: "ref-2", suggested: null }];
    await update();
    const group = list.getByRole("region", { name: "Koppla planens spår" });
    const first = group.getByRole("combobox").first();
    const send = group.getByRole("button").first();
    await group.getByText("Förra gången valdes Västra (v)").waitFor();
    assert.ok(await group.evaluate(e => e.scrollHeight === e.clientHeight && e.scrollWidth === e.clientWidth));
    assert.ok(await group.locator("select,button").evaluateAll(items => items.length === 4 &&
      items.every(item => item.getBoundingClientRect().height >= 44)));
    assert.equal(await first.inputValue(), "");
    assert.ok(await send.isDisabled());
    await first.selectOption("o");
    await update();
    assert.equal(await first.inputValue(), "o");
    station.track_questions[0] = { ...q, reference: "ref-3", suggested: null };
    await update();
    await group.getByText(/Förra gången/).waitFor({ state: "detached" });
    assert.equal(await first.inputValue(), "");
    assert.ok(await send.isDisabled());
    await first.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    assert.ok(await send.evaluate(b => b === document.activeElement));
    await page.keyboard.press("Enter");
    await group.getByText(/planens spår 1/).waitFor({ state: "detached" });
    assert.deepEqual(writes.slice(7), [{ path: "/api/drift/1/clients/track", change: {
      client_id: "tm", place: "m", answer: { station_id: "mellby", track: "1", reference: "ref-3", track_id: "v" },
    } }]);
    assert.equal(await group.getByRole("combobox").count(), 1);
    assert.ok(await send.isDisabled());
    console.log(width, "Spårval, nytt underlag och svar med tangentbord OK");
    await page.locator("#slapp-in").waitFor();
    assert.deepEqual(errors, []);
    console.log(width, "Väntar, filter, kontaktbortfall, återkomst, koppling och godkännande OK");
    await page.close();
  }
  await remoteArea(browser, server.resolvedUrls.local[0]);
  await admission(browser, server.resolvedUrls.local[0]);
} finally {
  await browser?.close();
  await server.close();
}
