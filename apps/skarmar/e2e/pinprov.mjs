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
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1920, height: 1080 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    const time = new Date("2026-12-13T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const state = { logouts: 0, logins: 0, view: null, wait: null, fail: false, setUp: number === 2, checks: 0 };
    const join = Promise.withResolvers();
    const firstPicture = Promise.withResolvers();
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      switch (path) {
        case "/api/hub":
          state.checks++;
          if (state.setUp === null) return route.fulfill({ status: 503 });
          return route.fulfill({ json: { set_up: state.setUp } });
        case "/api/screen/session": return route.abort();
        case "/api/screen/output":
          assert.equal(req.postDataJSON().output, number);
          await join.promise;
          return route.fulfill({ status: 201, json: { session_key: "test-output-" + number } });
        case "/api/screen/picture":
          assert.equal(req.headers().authorization, "Bearer test-output-" + number);
          await firstPicture.promise;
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
    const joining = page.waitForRequest("**/api/screen/output");
    await page.goto(server.resolvedUrls.local[0] + "?utgang=" + number);
    await joining;
    assert.equal(await page.locator("#login").count(), 0, "A Pi output should not ask for a code while joining");
    await page.locator("#connecting").waitFor();
    if (number === 1) {
      // The installer started this display before the organiser chose
      // the Hub PIN from another device. Keep the join request pending.
      const notice = page.locator("#lock-none");
      await notice.waitFor();
      const refresh = async (setUp) => {
        state.setUp = setUp;
        const changed = page.waitForResponse("**/api/hub");
        await page.clock.fastForward(2500);
        await changed;
        await notice.waitFor({ state: setUp === false ? "visible" : "detached" });
      };
      await refresh(null); // Hub unavailable. Do not assume there is no PIN.
      await refresh(false);
      await refresh(true);
      await page.keyboard.press("Enter");
      await page.locator("#lock-dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#lock-dialog").waitFor({ state: "detached" });
    }
    const picture = page.waitForRequest("**/api/screen/picture");
    join.resolve();
    await picture;
    assert.equal(await page.locator("#login").count(), 0, "The key is valid, only the picture is late");
    await page.locator("#connecting").waitFor();
    firstPicture.resolve();
    await page.locator("#waiting").waitFor();
    assert.equal(await page.locator("#screen-name").textContent(), "Pi:ns skärm " + number);
    const heading = await page.locator("#waiting h1").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(heading >= 48, "The status should be readable across the room on a 1920 × 1080 screen");
    return { page, state };
  };
  const [{ page, state }, other] = await Promise.all([output(1), output(2)]);
  const checks = [state.checks, other.state.checks];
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
  // A deliberate reconnect from an unlocked output still gives the form. The
  // lock controls must leave room for both fields and Anslut on a short screen.
  await page.keyboard.press("Enter");
  await submit();
  await page.locator("#reconnect").click();
  await page.locator("#code").waitFor();
  await page.locator("#code").fill("123456");
  await page.locator("#login-form button").click();
  await page.locator("#message").filter({ hasText: "Klienter" }).waitFor();
  for (const [width, height] of [[568, 320], [640, 320], [320, 568], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      const bar = rect("#lock-open");
      return bar.left >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight + 1 &&
        ["#name", "#code", "#login-form button", "#message"].every(s => {
          const field = rect(s);
          return field.top >= 0 && field.bottom <= bar.top && field.left >= 0 && field.right <= innerWidth;
        });
    }), `Lock controls hide the login at ${width} × ${height}`);
  }
  assert.equal(await other.page.locator("#time").textContent(), "14:32");
  assert.deepEqual([state.checks, other.state.checks], checks, "Stop checking after first setup");
  // A fixed HDMI output reuses its row on the Hub. Its first reply never
  // comes. A separate screen using a code must wait for an explicit retry.
  for (const automatic of [true, false]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(7500);
    page.on("pageerror", e => errors.push(e.message));
    const time = new Date("2026-12-19T14:32:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(+time + 1000));
    const login = automatic ? "/api/screen/output" : "/api/screen/session";
    let posts = 0, pictures = 0;
    const stalled = page.waitForRequest("**" + login);
    await page.route("**/api/**", route => {
      const req = route.request();
      switch (new URL(req.url()).pathname) {
        case "/api/hub": return route.fulfill({ json: { set_up: true } });
        case login:
          if (automatic) assert.equal(req.postDataJSON().output, 2);
          if (++posts === 1) return;
          return route.fulfill({ status: 201, json: { session_key: "test-screen" } });
        case "/api/screen/picture":
          assert.equal(req.headers().authorization, "Bearer test-screen");
          if (++pictures === 1) return;
          return route.fulfill({ json: { name: "Torget", view: null, meet: "Provbanan",
            clock: { time: "14:32", seconds: 52320, speed: 4, game_day: 2, running: false } } });
        default: throw Error(req.url());
      }
    });
    await page.goto(server.resolvedUrls.local[0] + (automatic ? "?utgang=2" : ""));
    const enter = page.locator("#login-form button");
    if (!automatic) {
      await page.setViewportSize({ width: 320, height: 568 });
      await page.locator("#login").evaluate(el => { el.style.fontSize = "32px"; });
      await page.locator("#name").fill("Torget");
      await page.locator("#code").fill("123456");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.locator("#login-form").evaluate(form => {
        for (let i = 0; i < 3; i++) form.requestSubmit();
      });
      assert.equal(await enter.isDisabled(), true);
      assert.equal(await page.locator("#code").isEditable(), false);
    }
    const held = await stalled;
    const aborted = page.waitForEvent("requestfailed", r => r === held);
    await page.clock.fastForward(7500);
    await page.clock.fastForward(600);
    await aborted;
    assert.equal(posts, 1);
    const first = page.waitForRequest("**/api/screen/picture");
    if (automatic) {
      await page.locator("#connecting #message").filter({ hasText: "svarar inte" }).waitFor();
      assert.equal(await page.locator("#login").count(), 0);
      await page.clock.fastForward(2500);
    } else {
      await page.locator("#message").filter({ hasText: "Klienter" }).waitFor();
      await page.clock.fastForward(9000);
      assert.equal(posts, 1);
      assert.equal(await page.locator("#name").inputValue(), "Torget");
      assert.equal(await page.locator("#code").inputValue(), "123456");
      assert.ok(await enter.evaluate(button => {
        const reply = document.querySelector("#message").getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return button === document.activeElement && rect.top >= 6 && rect.bottom + 6 <= reply.top &&
          reply.bottom <= innerHeight && document.querySelector("#login").scrollWidth <= innerWidth;
      }), "Both the keyboard focus and the reply should be visible at double text size");
      await page.keyboard.press("Enter");
    }
    // The registration worked but the picture never arrived. Only repeat
    // the read, with the same session, even on an automatic output.
    await first;
    await page.clock.fastForward(8100);
    await page.locator("#connecting #message").filter({ hasText: "första bilden" }).waitFor();
    assert.equal(await page.locator("#connecting button").count(), automatic ? 0 : 1);
    await page.clock.fastForward(2100);
    await page.locator("#waiting").waitFor();
    assert.equal(pictures, 2);
    assert.equal(posts, 2);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Two outputs, delayed join, repeated clicks, waiting, analog and digital, Escape, timeout, normal unlock and relock OK");
} finally {
  await browser?.close();
  await server.close();
}
