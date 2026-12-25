// Släpp in (H56). Same header, roles and time as the exercise. Use dots,
// never a working code. The requests are answered by this test alone.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function admission(browser, origin) {
  for (const width of [1920, 390, 320]) {
    const height = width === 1920 ? 1245 : width === 390 ? 844 : 640;
    const context = await browser.newContext({ viewport: { width, height }, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [], calls = [];
    page.on("pageerror", e => errors.push(e.name));
    const time = new Date("2026-10-10T03:26:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const info = { name: "Hubben", admin: false, set_up: true, logged_in: true, may_run: true, person: "Kim Ek" };
    const now = {
      meet_id: "host", name: "Höstträffen", version: 1, game_day: 2, traffic_day: "sat", run_key: "first",
      clock: { time: "05:26", seconds: 19560, running: false, game_day: 2, speed: 4 },
      places: [{ name: "Charlottendal", place: "cda", code: "Cda" }], legs: [], clearances: [], changes: [],
    };
    let people = [
      { person: "jon", name: "Jon Eriksson", role: "loco_lead", since: "2026-10-10T02:58:00Z", until: "2026-10-17T02:58:00Z" },
      { person: "maja", name: "Maja Lund", role: "dispatcher", since: "2026-10-10T03:10:00Z", until: "2026-10-17T03:10:00Z" },
    ];
    const at = clock => "2026-10-10T" + clock + ":00Z", historyRuns = [];
    let codes = [
      { name: "Sara Holm", role: "dispatcher", given: at("03:25"), expires: at("03:40"), state: "waiting", used: null, removed: null },
      { name: "Maja Lund", role: "dispatcher", given: at("03:08"), expires: at("03:23"), state: "used", used: at("03:10"), removed: null },
      { name: "Eva Lind", role: "loco_lead", given: at("02:50"), expires: at("03:05"), state: "removed", used: at("02:58"), removed: at("03:20") },
      { name: null, role: "dispatcher", given: at("02:00"), expires: at("02:15"), state: "expired", used: null, removed: null },
    ];
    let holdList = false, holdCode = false, denied = false, releaseList, releaseCode;
    const oldList = new Promise(resolve => { releaseList = resolve; });
    let oldCode = new Promise(resolve => { releaseCode = resolve; });
    await page.route("**/api/**", async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (path.endsWith("/let-in") || req.method() === "POST") {
        calls.push([path.split("/").at(-1), req.headers()["x-trainmeet-run"]]);
      }
      if (path.endsWith("/let-in")) {
        if (denied) return route.fulfill({ status: 403, json: {} });
        const json = people;
        if (holdList) {
          holdList = false;
          await oldList;
        }
        return route.fulfill({ json });
      }
      if (path.endsWith("/codes") && req.method() === "GET") {
        historyRuns.push(req.headers()["x-trainmeet-run"]);
        return route.fulfill({ status: denied ? 403 : 200, json: denied ? {} : codes });
      }
      if (path.endsWith("/codes")) {
        if (holdCode) await oldCode;
        return route.fulfill({ status: 201, json: {
          code: "••••••", role: "dispatcher", expires: new Date(+time + 841000).toISOString(),
        } });
      }
      if (path.endsWith("/jon/remove")) {
        people = people.slice(1);
        return route.fulfill({ status: 204 });
      }
      const json = {
        "/api/hub": info, "/api/version": {}, "/api/drift/1/now": now,
        "/api/drift/1/clients": [], "/api/planering/1/meets": [], "/api/drift/1/automation": { places: [] },
      }[path];
      return route.fulfill({ status: json ? 200 : 404, json: json ?? {} });
    });
    const photo = async name => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, name + "-" + width + ".png") });
    };
    await page.goto(origin + "drift/klienter");
    const box = page.locator("#slapp-in"), list = box.locator("#inslappta");
    const first = list.getByText("Jon Eriksson", { exact: true });
    const give = box.getByRole("button", { name: "Ge en kod", exact: true });
    const code = box.locator("#engangskod");
    await first.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.getByRole("button", { name: "Släpp in", exact: true }).press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.id), "slapp-in-rubrik");
    await box.getByRole("textbox").fill("Sara Holm");
    await photo("inbjudan");
    await give.click();
    await code.waitFor();
    await photo("kodkort");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await code.locator("b").count(), 6);
    assert.ok(await box.evaluate(el => {
      const top = document.querySelector(".hubbhuvud").getBoundingClientRect().bottom;
      const menu = document.querySelector(".tm-bottenmeny")?.getBoundingClientRect();
      const bottom = menu?.height ? menu.top : innerHeight;
      return [...el.querySelectorAll("bdi, .engangskod button, #engangskod")].every(node => {
        const r = node.getBoundingClientRect();
        return r.top >= top && r.bottom <= bottom;
      });
    }));
    assert.ok(!(await list.innerText()).includes("•"));
    await box.getByRole("button", { name: "Klar" }).press("Enter");
    await give.waitFor();

    // The history of codes (#367): read when it is opened, every state, and never a code.
    assert.deepEqual(historyRuns, []);
    const history = box.locator(".kodhistorik");
    await box.getByText("Koder som getts", { exact: true }).press("Enter");
    await history.getByText("Väntar, gäller till 05:40").waitFor();
    assert.deepEqual(await history.locator(".kodlage").allTextContents(),
      ["Väntar, gäller till 05:40", "Använd 05:10", "Använd 04:58, borttagen 05:20", "Gick ut 04:15"]);
    assert.ok(!/\d{6}|•/.test((await history.innerText()).replace(/\s/g, " ")), "En kod syns i historiken.");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await history.scrollIntoViewIfNeeded();
    await photo("kodhistorik");
    await box.getByText("Koder som getts", { exact: true }).press("Enter");
    await history.waitFor({ state: "detached" });

    // A poll sent before removal returns last. It must not restore Jon.
    holdList = true;
    const pending = page.waitForRequest(r => r.url().endsWith("/let-in"));
    await page.clock.fastForward(10001);
    await pending;
    await list.getByRole("button", { name: "Ta bort Jon Eriksson" }).click();
    await first.waitFor({ state: "hidden" });
    const old = page.waitForResponse(r => r.url().endsWith("/let-in"));
    releaseList();
    await (await old).finished();
    await list.getByText("Maja Lund", { exact: true }).waitFor();
    assert.equal(await list.locator("li").count(), 1);

    // Restart the same version while waiting for the second invitation.
    holdCode = true;
    const request = page.waitForRequest(r => r.url().endsWith("/codes"));
    await give.press("Enter");
    await request;
    assert.ok(calls.every(([, run]) => run === "first"));
    now.run_key = "second";
    people = [];
    codes = [];
    await page.clock.fastForward(3500);
    await list.getByText("Ingen är insläppt med en kod.").waitFor();
    assert.deepEqual(calls.at(-1), ["let-in", "second"]);
    const answer = page.waitForResponse(r => r.url().endsWith("/codes"));
    releaseCode();
    await (await answer).finished();
    await give.waitFor();
    assert.equal(await code.count(), 0);
    assert.deepEqual(calls.filter(([action]) => action !== "let-in"), [
      ["codes", "first"], ["remove", "first"], ["codes", "first"],
    ]);
    // Someone else is signed in when the answer arrives, with the same rights.
    oldCode = new Promise(resolve => { releaseCode = resolve; });
    const held = page.waitForRequest(r => r.url().endsWith("/codes"));
    await give.press("Enter");
    await held;
    info.person = "Eva Lind";
    releaseCode();
    await box.getByText(/Kontrollera träffen och din behörighet/).waitFor();
    assert.equal(await list.count(), 0);
    assert.equal(await code.count(), 0);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await give.waitFor();
    assert.equal(await box.getByRole("textbox").inputValue(), "");

    // A login in another tab must clear a visible invitation even when
    // the same display name comes back. Nothing is stored or sent with it.
    holdCode = false;
    await give.press("Enter");
    await code.waitFor();
    const tab = await context.newPage();
    await tab.route("**/other", r => r.fulfill({ contentType: "text/html", body: "<title>Prov</title>" }));
    await tab.route("**/api/hub/id/again", r => r.fulfill({ json: {} }));
    await tab.goto(origin + "other");
    await tab.evaluate(async () => { const { hub } = await import("/src/api.ts"); await hub.logInAgain(); });
    await give.waitFor();
    assert.equal(await code.count(), 0);
    await tab.close();
    await list.waitFor();
    assert.ok(historyRuns.every(run => run === "first"), "Historiken lästes medan den var stängd.");
    historyRuns.length = 0;
    await box.getByText("Koder som getts", { exact: true }).click();
    await box.getByText("Ingen kod har getts i träffen.").waitFor();
    assert.ok(historyRuns.length && historyRuns.every(run => run === "second"), "Historiken lästes för fel körning.");
    denied = true;
    await page.clock.fastForward(10001);
    await box.getByText(/Kontrollera träffen och din behörighet/).waitFor();
    assert.equal(await list.count(), 0);
    assert.equal(await give.count(), 0);
    assert.equal(await history.count(), 0);
    assert.deepEqual(errors, []);
    console.log(width, "Släpp in, fördröjt svar, borttagning, omstart, två flikar och indragen roll OK");
    await context.close();
  }
}
