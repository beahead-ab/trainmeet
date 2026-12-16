// hub/klienter-fjarr.jpg, H53 and TRAFIK-34. The hub supplies the five
// station states. The waiting panel does not yet control those stations.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function remoteArea(browser, origin) {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 970 : width === 320 ? 640 : 844 }, locale: "sv-SE" });
    page.setDefaultTimeout(5000);
    const time = new Date("2026-12-13T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const errors = [], writes = [];
    page.on("pageerror", e => errors.push(e.message));
    const places = ["Charlottendal", "Gårdsjö", "Särö", "Träkvista", "Åsen"].map((name, i) =>
      ({ name, place: ["c", "g", "s", "t", "a"][i], code: name.slice(0, 3) }));
    const now = {
      name: "Grimslöv 2027", meet_id: "grimslov", run_key: "forsta", version: 1, traffic_day: "sat", game_day: 2,
      clock: { time: "14:32", seconds: 52320, speed: 4, running: true, game_day: 2 },
      places, legs: [], clearances: [], changes: [],
    };
    const requested = ["c", "g"];
    const clients = [
      { kind: "remote", name: "Fjärrställverket Väst", client_id: "west", status: "waiting", places: requested,
        wanted: requested.map(place => ({ place, status: "waiting" })) },
      { kind: "remote", name: "Fjärrställverket", client_id: "panel", status: "approved",
        places: places.map(p => p.place), controls: ["c"], in_contact: true },
      ...places.map(({ place }) => ({ client_id: "tkl-" + place, name: "Egen TKL", kind: "tkl", status: "approved", places: [place], in_contact: place !== "t" })),
    ];
    const automation = { places: places.map((p, i) => ({
      ...p, operator: "tkl-" + p.place, controllable: true, ...[
        { mode: "remote", controller: "panel" },
        { mode: "offered", offered_to: "panel" },
        { mode: "manned" },
        { mode: "no_contact" },
        { mode: "automatic", left_by: "dispatcher", back_to: "panel" },
      ][i],
    })) };
    let release, forbidden = false;
    const response = new Promise(resolve => { release = resolve; });
    await page.route("**/api/**", async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() !== "GET") {
        const change = req.postDataJSON();
        writes.push([path, change, req.headers()["x-trainmeet-run"]]);
        if (path !== "/api/drift/1/automation/place") return route.fulfill({ status: 422, json: {} });
        if (forbidden) return route.fulfill({ status: 403, json: {} });
        await response;
        const station = automation.places.find(p => p.place === change.place);
        Object.assign(station, change.action === "leave"
          ? { mode: "automatic", controller: null, left_by: "dispatcher", back_to: "panel" }
          : { mode: "remote", controller: "panel", left_by: null, back_to: null });
        return route.fulfill({ json: automation });
      }
      const reply = {
        "/api/hub": { name: "Hubben", set_up: true, admin: true, logged_in: true },
        "/api/version": {}, "/api/planering/1/meets": [],
        "/api/drift/1/now": now, "/api/drift/1/clients": clients, "/api/drift/1/automation": automation,
        "/api/drift/1/let-in": [], "/api/drift/1/phones": [],
      }[path];
      await route.fulfill({ status: reply ? 200 : 404, json: reply ?? {} });
    });
    await page.goto(origin + "drift/klienter");
    const section = page.locator(".fjarromrade");
    const station = section.getByRole("group", { name: "Charlottendal" });
    const take = station.getByRole("button", { name: "Ta över" });
    const give = station.getByRole("button", { name: "Lämna tillbaka till Fjärrställverket" });
    const picture = async name => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, name + "-" + width + ".png") });
    };
    await take.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await section.locator("tbody tr").count(), 5);
    assert.equal(await page.locator("#waiting-clients .driftplatser button").count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await picture("fjarr");
    if (width < 880) {
      await page.getByRole("button", { name: "Fjärrstyrning", exact: true }).press("Enter");
      assert.ok(await page.locator("#fjarr-rubrik").evaluate(h => document.activeElement === h));
      await page.keyboard.press("Tab");
      assert.ok(await take.evaluate(b => document.activeElement === b));
      await picture("stationer");
    }
    await take.press("Enter");
    await station.locator("button:disabled").waitFor();
    assert.equal(await section.locator("button:enabled").count(), 0);
    release();
    await give.waitFor();
    // The same key cannot give the station straight back.
    assert.ok(await station.evaluate(el => document.activeElement === el));
    await page.keyboard.press("Enter");
    assert.equal(writes.length, 1);
    assert.equal(await section.locator("tbody tr").first().getByText("Automatiken", { exact: true }).count(), 1);
    await picture("atertag");
    await page.keyboard.press("Tab");
    assert.ok(await give.evaluate(el => document.activeElement === el));
    await page.keyboard.press("Enter");
    await take.waitFor();
    assert.deepEqual(writes, [
      ["/api/drift/1/automation/place", { place: "c", action: "leave", client_id: null }, "forsta"],
      ["/api/drift/1/automation/place", { place: "c", action: "remote", client_id: "panel" }, "forsta"],
    ]);
    forbidden = true;
    if (width === 320) {
      await page.evaluate(() => {
        const sizes = [...document.querySelectorAll("main, main *")].map(el => [el, parseFloat(getComputedStyle(el).fontSize)]);
        for (const [el, size] of sizes) el.style.fontSize = size * 2 + "px";
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await take.click();
    await section.waitFor({ state: "detached" });
    assert.equal(writes.length, 3);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "Fjärrstyrning, eget beslut per station, Ta över och Lämna tillbaka samt indragen behörighet OK");
  }
}
