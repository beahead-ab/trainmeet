// The network of the last screen picture decides whether Wi-Fi is available.
// All codes here are text fixtures. No camera, clipboard or real network.
import assert from "node:assert/strict";

export async function testClockCodes(browser, base) {
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const time = new Date("2026-12-19T14:32:00Z");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(+time + 1000));
  await page.addInitScript(() => sessionStorage.setItem("trainmeet-skarm", "demo"));
  const share = { wifi: true, wifi_qr_revision: "a1", link: "https://meet.example/" };
  const picture = { view: "clock_digital", name: "Entrén", meet: "Provbanan", traffic_day: "sat", share,
    clock: { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false } };
  let fail = true;
  let lost = false;
  let stalled;
  const attempts = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><text x="40" y="80">PROV</text></svg>';
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/screen/picture":
        return lost ? route.fulfill({ status: 503 }) : route.fulfill({ json: picture });
      case "/api/deltagare/wifi.svg":
        attempts.push(url.searchParams.get("v"));
        if (stalled) {
          stalled();
          stalled = null;
          return;
        }
        if (fail) return route.fulfill({ status: 503 });
        return route.fulfill({ contentType: "image/svg+xml", body: svg });
      case "/api/deltagare/traffen.svg":
        return route.fulfill({ contentType: "image/svg+xml", body: svg });
      default:
        errors.push(url.pathname);
        return route.abort();
    }
  });
  const wifi = page.locator('#qr-koder img[src*="wifi.svg"]');
  const next = async () => {
    const reply = page.waitForResponse("**/api/screen/picture");
    await page.clock.fastForward(2500);
    await (await reply).finished();
  };
  await page.goto(base, { timeout: 30000 });
  await page.getByText("Väntar på kod").waitFor();
  await page.clock.fastForward(1000);
  assert.deepEqual(attempts, ["a1"], "A clock tick cannot authorise another attempt");
  fail = false;
  await next();
  await wifi.waitFor();
  await page.waitForFunction(() => document.querySelector('#qr-koder img[src*="wifi.svg"]')?.naturalWidth > 0);
  await next();
  assert.deepEqual(attempts, ["a1", "a1"]);

  // Hold a decoded response past abort. The next connection has no Wi-Fi.
  await page.evaluate(() => {
    const read = window.fetch;
    window.fetch = async (url, init) => {
      if (url !== "/api/screen/picture") return read(url, init);
      window.fetch = read;
      const response = await read(url, init);
      const data = await response.json();
      response.json = () => new Promise(resolve => { window.releasePicture = () => resolve(data); });
      return response;
    };
  });
  await next();
  await page.waitForFunction(() => !!window.releasePicture);
  share.wifi = false;
  await page.evaluate(() => {
    const network = navigator.connection;
    if (network) network.dispatchEvent(new Event("change"));
    else window.dispatchEvent(new Event("online"));
  });
  await wifi.waitFor({ state: "detached" });
  await page.evaluate(() => window.releasePicture());
  await page.waitForLoadState("networkidle");
  assert.equal(await wifi.count(), 0);
  assert.equal(await page.locator("#qr-koder img").count(), 1);
  assert.deepEqual(attempts, ["a1", "a1"]);

  share.wifi = true;
  share.wifi_qr_revision = "b2";
  await next();
  await wifi.waitFor();
  assert.match(await wifi.getAttribute("src"), /\?v=b2$/);
  lost = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await wifi.waitFor({ state: "detached" });
  await page.clock.fastForward(9000);
  await page.getByText(/Kontakt saknas/).waitFor();
  lost = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await wifi.waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await wifi.waitFor({ state: "detached" });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await wifi.waitFor();
  // A request can stall without ever returning a status. Reusing the
  // original URL here leaves the replacement image waiting on it too.
  share.wifi_qr_revision = "c3";
  const first = new Promise(resolve => { stalled = resolve; });
  await next();
  await first;
  for (let i = 0; i < 5; i++) await next();
  await page.waitForFunction(() => document.querySelector('#qr-koder img[src*="wifi.svg"]')?.naturalWidth > 0);
  assert.deepEqual(attempts.slice(-2), ["c3", "c3"]);
  assert.deepEqual(errors, []);
  console.log("Skärmens Wi-Fi, 503, uteblivet svar, nytt besked, sent svar, nätbyte, avbrott och återkomst OK");
  await page.close();
}
