// H71, #805, #808. Local TKL in Chrome. Only ID's account row and Synk receipts are
// simulated here. The server cases with a running hub are in tests/test_tkl_id.py.
import assert from "node:assert/strict";

export async function versionChoice(context, tkl, screenshot) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const review = {
    person: "Övningskonto", cloud: "https://moln.example.test", available: true, bound: false,
    changed: false, saved: 1, local: 1, revision: "start",
  };
  const path = tkl + "/api/tkl/1/id";
  const saves = [];
  const button = name => page.getByRole("button", { name, exact: true });
  const click = async target => {
    await target.focus();
    await page.keyboard.press("Enter");
  };
  const normal = button("Spara i molnet");
  const above = button("Spara ovanpå version 2");
  const settings = async () => {
    await page.goto(tkl + "/installningar");
    await click(button("TrainMeet ID och molnet"));
    await normal.waitFor();
  };
  try {
    await page.route(path, route => route.fulfill({ json: review }));
    await page.route(path + "/save", route => {
      const request = route.request();
      const seen = request.headers()["x-trainmeet-copy"];
      const { on_top: choice } = request.postDataJSON();
      saves.push([seen, choice ?? null]);
      if (seen !== review.revision) {
        return route.fulfill({ status: 412, json: { detail: "Granska den nya versionen." } });
      }
      if (!choice) {
        return route.fulfill({ json: { behind: 2, message: "Det finns en nyare version.", revision: seen } });
      }
      Object.assign(review, { saved: 3, revision: "sparad" });
      return route.fulfill({ json: { version: 3, revision: review.revision } });
    });
    await settings();
    await click(normal);
    await above.waitFor();
    await page.setViewportSize({ width: 320, height: 700 });
    await above.focus();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(page, "lokal-moln-version");
    Object.assign(review, { local: 2, revision: "ny" });
    await click(above);
    await page.getByRole("alert").filter({ hasText: "Granska den nya versionen." }).waitFor();
    assert.equal(await above.count(), 0);
    await page.getByText("Utsidan på datorn har version 2.", { exact: false }).waitFor();
    await settings();
    await click(normal);
    await above.waitFor();
    await click(above);
    await page.getByText("Sparad som version 3 i molnet.").waitFor();
    assert.deepEqual(saves, [["start", null], ["start", 2], ["ny", null], ["ny", 2]]);
    assert.deepEqual(errors, []);
    console.log("Lokal TKL stoppade ett äldre val. Version 3 först efter ny granskning och Spara ovanpå.");
  } finally {
    await page.close();
  }
}

// #806. A private list from a simulated Synk. Keep the application, keyboard navigation
// and rendering in the real browser. The ownership and version checks use a real Hub
// in tests/test_tkl_moln.py.
export async function stationCards(context, tkl, screenshot) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const api = tkl + "/api/tkl/1";
  const list = api + "/konto/stationer";
  const all = Array.from({ length: 13 }, (_, i) => ({
    station_id: "s" + i, name: i === 12 ? "Övre Åsen" : "Övningsstation " + i,
    version: i + 1, saved: "2026-12-10T09:30:00Z",
  }));
  let stations = [];
  let account = { instance: "a", person: "Övningskonto", revision: "start" };
  const requests = [];
  const button = name => page.getByRole("button", { name, exact: true });
  const enter = async target => {
    await target.focus();
    assert.ok(await target.evaluate(node => document.activeElement === node));
    await page.keyboard.press("Enter");
  };
  const cards = page.locator(".stationskort");
  const ready = async count => {
    await page.waitForFunction(n => document.querySelectorAll(".stationskort .niva").length === n, count);
  };
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  try {
    await page.route(api + "/state", route => route.fulfill({ json: {
      mode: "cloud", login: true, set_up: false, locked: false, unlocked: false, station: null, account,
    } }));
    await page.route(list, route => route.fulfill({ json: { instance: account.instance, stations } }));
    await page.route(list + "/*/kort?*", async route => {
      const url = new URL(route.request().url());
      const station_id = url.pathname.split("/").at(-2);
      const version = Number(url.searchParams.get("version"));
      const n = requests.push([station_id, version]);
      if (station_id === "s0" && n <= 6) return route.fulfill({ status: 502, json: { detail: "Svar saknas" } });
      if (station_id === "s1" && n <= 6) await delayed;
      const instance = station_id === "s2" && n <= 6 ? "annat-konto" : "a";
      await route.fulfill({ json: { station_id, version, level: 2, switches: 5, tracks: 3, exits: 2, instance,
        lines: [[[0, 0], [120, 0]], [[0, 0], [20, 20], [90, 20]]] } });
    });
    await page.goto(tkl + "/stationer");
    await page.getByText("Du har inga stationer i molnet än.", { exact: false }).waitFor();
    assert.ok(await page.locator("#ny-station-namn").isVisible());
    assert.deepEqual(requests, []);
    stations = all;
    await page.reload();
    await ready(3);
    await button("Försök igen").nth(1).waitFor();
    assert.equal(await cards.count(), 6);
    assert.deepEqual(requests.slice().sort(), all.slice(0, 6).map(s => [s.station_id, s.version]));
    assert.equal(await cards.nth(1).getByRole("status").innerText(), "Hämtar spårplan och nivå …");
    await enter(cards.first().getByRole("button", { name: "Försök igen" }));
    await ready(4);
    assert.equal(requests.length, 7);
    await enter(button("Nästa"));
    await ready(6);
    release();
    assert.equal(requests.length, 13);
    assert.deepEqual(requests.slice(7).sort(), all.slice(6, 12).map(s => [s.station_id, s.version]).sort());
    assert.equal(await page.getByRole("heading", { name: /^Övningsstation 1 s1$/ }).count(), 0);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByRole("searchbox").fill("åsen");
    await ready(1);
    assert.equal(await cards.count(), 1);
    assert.deepEqual(requests.at(-1), ["s12", 13]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(page, "mina-stationer");
    await enter(button("Ny station"));
    await page.waitForFunction(() => document.activeElement?.id === "ny-station-namn");
    account = null; // Signed out in the other tab.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator("#id-login").waitFor();
    assert.equal(await cards.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    release();
    await page.close();
  }
}
