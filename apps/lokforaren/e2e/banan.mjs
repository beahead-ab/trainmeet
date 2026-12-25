// Tjänst 20, as in lok/banan.jpg. No people, paper or network outside this test.
import assert from "node:assert/strict";
import { join } from "node:path";

const call = (place, at, time = at) => ({
  id: "c-" + place, place, arrival: at, departure: time, stops: place !== "v", day_offset: 0,
});
const route = [call("s", null, "05:10"), call("g", "05:21", "05:23"), call("v", "05:29"), call("c", "05:32", "05:34"), call("t", "05:48", null)];
const names = { t: "Träkvista", c: "Charlottendal", g: "Gårdsjö", s: "Särö", v: "Väster" };
const pkg = {
  meet: { id: "host", name: "Höstträffen" },
  places: Object.entries(names).map(([id, name]) => ({ id, name, code: id.toUpperCase(), kind: id === "v" ? "halt" : "manned",
    tracks: id === "c" ? [{ name: "51", destinations: ["t", "g", "s"] }, { name: "54", destinations: ["g", "s"] }] : [] })),
  sections: [["t","c"],["c","g"],["g","s"]].map(([place_a, place_b]) => ({id: place_a+place_b, place_a, place_b})),
  trains: [{ id: "a", number: "2231", days: ["sat"], calls: route },
    { id: "b", number: "2231", days: ["sun"], calls: [...route].reverse() }],
  duties: [{ id: "d1", name: "20", legs: [{ train: "a", from_call: "c-s", to_call: "c-t", locomotive: "SJ Rc6 1340", dcc_address: "1340" }] }],
};
// A and C at Träkvista and two side lines. They are real links in the simulated plan.
for (const [from, id, name] of [["t", "la", "Linje A"], ["t", "lc", "Linje C"], ["c", "de", "Depå"], ["g", "fo", "Förgreningen"]]) {
  pkg.places.push({ id, code: id.toUpperCase(), name, kind: id === "de" ? "shadow_yard" : "manned" });
  pkg.sections.push({ id: from + id, place_a: from, place_b: id });
}
pkg.places.find(p => p.id === "t").tracks = [{ name: "1", destinations: ["la", "lc"] }];
pkg.places.find(p => p.id === "g").tracks = [{ name: "2", destinations: ["fo"] }];
export async function testBanan(browser, origin) {
  for (const width of [390, 320, 844, 1440]) {
    const height = ({ 390: 844, 320: 640, 844: 390, 1440: 970 })[width];
    const page = await browser.newPage({ viewport: { width, height }, locale: "sv-SE", deviceScaleFactor: width === 390 ? 2 : 1 });
    const errors = [];
    page.setDefaultTimeout(6000);
    page.on("pageerror", e => errors.push(e.name));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    await page.route("**/api/drift/1/package", r => r.fulfill({
      headers: { "X-TrainMeet-Revision": "v1", "X-TrainMeet-Traffic-Day": "sat" }, json: pkg,
    }));
    const icon = { place: "c", initials: "KE", photo: null, fading: false };
    let answer = { revision: "v1", icons: [icon] };
    let calls = 0;
    await page.route("**/api/drift/1/drivers/map", r => {
      calls++;
      return r.fulfill({ json: answer });
    });
    await page.goto(origin + "apps/lokforaren/e2e/banbyte.html", { timeout: 30000 });
    const shot = async name => {
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "bana-" + name + "-" + width + ".png") });
    };
    await page.evaluate(({ route, names }) => {
      const lok = window.lok;
      const me = window.answer("kim", "20");
      me.clock = { time: "05:27", seconds: 19630, speed: 4, running: true, game_day: 1 };
      me.service = { ...me.service, trains: ["2231"], operator: "SJ Regional", level: "easy",
        start: { place: "s", place_name: "Särö", time: "05:00" }, end: { place: "t", place_name: "Träkvista", time: "05:58" } };
      me.planRevision = "v1";
      me.settings = { reality: true };
      me.assignment = "own";
      const korplan = {
        service: me.service.service, number: "20", clock: me.clock, revision: me.revision,
        rows: route.map((call, i) => ({ ...call, call: call.id, train: "a", train_number: "2231", place_name: names[call.place], first_of_train: !i })),
        settings: me.settings, planRevision: "v1", arrivals: { context: me.assignment },
        position: { train: "a", train_number: "2231", state: "on_the_way", from_place: "g", to_place: "c", section: "cg" },
      };
      document.documentElement.dataset.tema = "morkt";
      document.documentElement.lang = "sv";
      lok.clock.accept(me.clock);
      lok.clock.seconds = () => me.clock.seconds;
      lok.set({ phase: "app", me, meetName: "Höstträffen", korplan });
      lok.navigate("tjanst");
    }, { route, names });
    const map = page.locator("#topologi");
    await map.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await shot("kort");
    assert.equal(calls, 0); // No personal layer on the duty card.
    await page.getByRole("button", { name: "Banan", exact: true }).press("Enter");
    const back = page.locator(".lok-banan .lok-tillbaka");
    await back.waitFor();
    assert.ok(await back.evaluate(el => el.matches(":focus")));
    const mark = map.locator(".lok-banmarke");
    const report = map.locator(".lok-bantag");
    await map.getByText("Tåg 2231 på linjen mot Charlottendal").waitFor();
    assert.equal(await mark.count(), 1);
    assert.equal(await map.locator(".aktiv").count(), 1);
    assert.equal(await map.locator(".pa-vagen circle.uppehall").count(), 4);
    assert.ok((await map.boundingBox()).y < 190);
    await page.getByText(/Spår 51 till Träkvista/).waitFor();
    assert.equal(await map.locator("g[data-place]").count(), 8);
    assert.ok(await map.locator(".lok-topologi-ram > svg").evaluate(svg => {
      const box = svg.getBoundingClientRect();
      const labels = [...svg.querySelectorAll("text")].map(t => t.getBoundingClientRect());
      return labels.every((a, i) => a.left >= box.left - 1 && a.right <= box.right + 1 &&
        a.top >= box.top - 1 && a.bottom <= box.bottom + 1 && labels.slice(i+1).every(b =>
          a.right < b.left || b.right < a.left || a.top > b.bottom || b.top > a.bottom));
    }), "Namnen på stationer och sidogrenar ska rymmas i kartan");
    await shot("linjen");
    const checked = new Set();
    for (const lang of ["en", "nb", "da", "de", "sv"]) {
      await page.evaluate(lang => {
        document.documentElement.lang = lang;
        document.documentElement.dataset.tema = lang === "sv" ? "morkt" : "ljust";
        window.lok.setLanguage(lang);
      }, lang);
      const label = await report.textContent();
      assert.match(label, /2231.*Charlottendal/);
      checked.add(label);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (lang === "de") await shot("ljust");
    }
    assert.equal(checked.size, 5);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await mark.evaluate(el => getComputedStyle(el).transitionDuration), "0s");
    const onWay = await mark.getAttribute("transform");
    await page.evaluate(() => {
      const lok = window.lok, plan = lok.state.korplan;
      lok.set({ korplan: { ...plan, position: { train: "a", train_number: "2231", state: "at", place: "c" } } });
    });
    await map.getByText("Tåg 2231 står i Charlottendal").waitFor();
    assert.notEqual(await mark.getAttribute("transform"), onWay);
    assert.equal(await map.locator(".aktiv").count(), 0);
    const icons = map.locator(".forarikoner");
    await icons.getByText("KE", { exact: true }).waitFor();
    assert.match(await map.locator(".lok-topologi-ram > svg").getAttribute("aria-label"), /Charlottendal · KE/);
    await shot("incheckad");
    const atStation = await mark.getAttribute("transform");
    // The local Pi is reachable over the meet Wi-Fi even if the device
    // reports no internet. Hide first and require a fresh authorised map.
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
      window.dispatchEvent(new Event("offline"));
    });
    await icons.waitFor({ state: "detached" });
    assert.equal(await mark.getAttribute("transform"), atStation);
    if (width === 390) await icons.getByText("KE", { exact: true }).waitFor({ timeout: 8500 });
    await page.evaluate(() => { delete navigator.onLine; });
    answer = { revision: "other", icons: [icon] };
    const other = page.waitForResponse("**/drivers/map");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await other;
    await page.evaluate(() => new Promise(go => requestAnimationFrame(() => requestAnimationFrame(go))));
    assert.equal(await icons.count(), 0);
    answer = { revision: "v1", icons: [icon, { ...icon, initials: "LT", fading: true }] };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await icons.getByText("LT", { exact: true }).waitFor();
    const clear = await icons.evaluate(g => {
      const box = g.getBoundingClientRect();
      return [...g.ownerSVGElement.querySelectorAll("[data-place] text, .lok-banmarke")].every(el => {
        const b = el.getBoundingClientRect();
        return b.right < box.left || b.left > box.right || b.bottom < box.top || b.top > box.bottom;
      });
    });
    assert.ok(clear, "Förarna ska ha egen plats under stationsnamnet");
    // The topology omits intermediate halts. Keep a check-in there beside
    // the map, never at the adjacent station or in place of the train.
    answer = { revision: "v1", icons: [{ ...icon, place: "v", initials: "VA" }] };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await icons.getByText("VA", { exact: true }).waitFor();
    assert.equal(await map.locator(".lok-topologi-ram .forarikoner").count(), 0);
    assert.equal(await map.locator("g[data-place]").count(), 8);
    assert.equal(await mark.getAttribute("transform"), atStation);
    assert.match(await map.locator(".lok-incheckningar").innerText(), /Väster/);
    await shot("hallplats");
    answer = { revision: null, icons: [] };
    await page.evaluate(() => {
      const channel = new BroadcastChannel("trainmeet.hub.login");
      channel.postMessage(null);
      channel.close();
    });
    await icons.waitFor({ state: "detached" });
    assert.equal(await map.locator(".lok-incheckningar").count(), 0);
    // Even a response that has left the network layer before abort() must not
    // restore a private icon after the session has ended.
    if (width === 390) {
      await page.evaluate(icon => {
        const read = window.fetch;
        window.fetch = (url, init) => {
          if (!String(url).endsWith("/drivers/map")) return read(url, init);
          window.fetch = read;
          return new Promise(resolve => {
            window.lateIcons = () => resolve(Response.json({ revision: "v1", icons: [icon] }));
          });
        };
        window.dispatchEvent(new Event("focus"));
      }, icon);
      const denied = page.waitForResponse("**/drivers/map");
      await page.evaluate(() => {
        const channel = new BroadcastChannel("trainmeet.hub.login");
        channel.postMessage(null);
        channel.close();
      });
      await denied;
      await page.evaluate(async () => {
        window.lateIcons();
        await new Promise(go => requestAnimationFrame(() => requestAnimationFrame(go)));
      });
      assert.equal(await icons.count(), 0);
    }
    await shot("inne");
    const changes = [
      { planUnavailable: true },
      { planRevision: "v2" },
      { settings: { reality: false } },
      { assignment: "changed" },
      { lost: true },
    ];
    for (const { planUnavailable, lost, ...diff } of changes) {
      await page.evaluate(({ planUnavailable, lost, diff }) => {
        const lok = window.lok;
        window.restore = { me: lok.state.me, korplan: lok.state.korplan, mode: lok.clock.mode };
        if (lost) lok.clock.mode = () => "lost";
        lok.set({ planUnavailable, me: { ...lok.state.me, ...diff } });
      }, { planUnavailable, lost, diff });
      await mark.waitFor({ state: "detached" });
      assert.equal(await report.count(), 0);
      await page.evaluate(() => {
        const lok = window.lok;
        lok.clock.mode = window.restore.mode;
        lok.set({ me: window.restore.me, planUnavailable: false });
        // A new assignment drops the previous plan. Send the next matching reply separately.
        lok.set({ korplan: window.restore.korplan });
      });
      await mark.waitFor();
    }
    await back.press("Enter");
    await page.locator(".lok-till-banan:focus").waitFor();
    assert.equal(await page.locator(".lok-banan").count(), 0);
    console.log(width, "Tåg 2231 på linjen och inne, fem språk, tangentbord och borttaget besked OK");
    assert.deepEqual(errors, []);
    await page.close();
  }
}
