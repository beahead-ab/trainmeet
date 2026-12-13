// Two independent browser profiles like the Pi's two outputs. Only synthetic replies.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, root: "apps/skarmar", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const errors = [];
  const output = async (number) => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    const time = new Date("2026-12-13T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const state = { logouts: 0, logins: 0, view: null, wait: null, fail: false };
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      switch (path) {
        case "/api/hub": return route.fulfill({ json: { set_up: true } });
        case "/api/screen/output":
          assert.equal(req.postDataJSON().output, number);
          return route.fulfill({ status: 201, json: { session_key: "test-output-" + number } });
        case "/api/screen/picture":
          assert.equal(req.headers().authorization, "Bearer test-output-" + number);
          return route.fulfill({ json: { name: "Pi:ns skärm " + number, view: state.view, meet: "Provbanan",
            clock: { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false },
            traffic_day: "sat", package: null, now: null } });
        case "/api/screen/clock": return route.fulfill({ json: { style: "analog" } });
        case "/api/hub/login":
          state.logins++;
          if (state.wait) await state.wait;
          if (state.fail) return route.fulfill({ status: 401, json: { detail: "Tidigare svar" } });
          return route.fulfill({ json: { logged_in: true } });
        case "/api/hub/logout":
          state.logouts++;
          return route.fulfill({ json: { logged_in: false } });
        default: throw Error(path);
      }
    });
    await page.goto(server.resolvedUrls.local[0] + "?utgang=" + number);
    await page.locator("#waiting").waitFor();
    assert.equal(await page.locator("#screen-name").textContent(), "Pi:ns skärm " + number);
    return { page, state };
  };
  const [{ page, state }, other] = await Promise.all([output(1), output(2)]);
  state.view = "clock";
  other.state.view = "clock_digital";
  await page.clock.fastForward(2500);
  await other.page.clock.fastForward(2500);
  await page.locator(".urtavla").waitFor();
  await other.page.getByText("14:32").waitFor();

  const submit = async (click = false) => {
    await page.keyboard.press("Space");
    await page.locator("#unlock-pin").fill("482915");
    if (click) await page.getByRole("button", { name: "Lås upp" }).click();
    else await page.locator("#unlock-pin").press("Enter");
  };
  for (const cancel of ["Escape", "click", "timeout", "reopen", "late-error"]) {
    state.fail = cancel === "late-error";
    let finish;
    state.wait = new Promise((ok) => { finish = ok; });
    const sending = page.waitForRequest("**/api/hub/login");
    await submit(cancel === "click");
    await sending;
    if (cancel !== "timeout") await page.keyboard.press("Escape");
    else await page.clock.fastForward(31000);
    await page.locator("#lock-dialog").waitFor({ state: "detached" });
    const reopen = cancel === "reopen" || state.fail;
    if (reopen) {
      await page.keyboard.press("Space");
      await page.locator("#lock-dialog").waitFor();
      assert.equal(await page.locator("#unlock-pin").isEditable(), false);
    }
    const response = page.waitForResponse("**/api/hub/login");
    const logout = state.fail ? null : page.waitForResponse("**/api/hub/logout");
    finish();
    await (await response).finished();
    if (logout) assert.equal((await logout).status(), 200);
    if (reopen) await page.locator("#unlock-pin:not([readonly])").waitFor();
    assert.equal(await page.locator("#lock-open").count(), 0, cancel + " must keep the display locked");
    assert.equal(state.logouts, state.logins - Number(state.fail), "end the cancelled login's Hub session");
    if (reopen) {
      assert.equal(await page.locator("#unlock-message").textContent(), "");
      assert.equal(await page.locator("#unlock-pin").inputValue(), "");
      assert.equal(await page.locator("#unlock-pin").isEditable(), true);
      await page.keyboard.press("Escape");
      await page.locator("#lock-dialog").waitFor({ state: "detached" });
    }
    assert.equal(other.state.logins, 0);
    assert.equal(other.state.logouts, 0);
    assert.equal(await other.page.locator("#time").textContent(), "14:32");
  }
  state.wait = null;
  state.fail = false;
  await submit();
  await page.locator("#lock-open").waitFor();
  // networkidle can already be true before the relock timer sends the request.
  const relock = page.waitForResponse("**/api/hub/logout");
  await page.clock.fastForward(121000);
  await page.locator("#lock-open").waitFor({ state: "detached" });
  assert.equal((await relock).status(), 200);
  assert.equal(state.logouts, 5);
  assert.deepEqual(errors, []);
  console.log("Two outputs, waiting, analog and digital, Escape, timeout, normal unlock and relock OK");
} finally {
  await browser?.close();
  await server.close();
}
