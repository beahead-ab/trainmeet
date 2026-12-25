// The tabs share the row with the account, clock and meet selector (#694).
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const dir = process.env.PROV_BILDER;
  if (dir) await mkdir(dir, { recursive: true });
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0] + "apps/hubben/e2e/byt-traff.html");
  // Vite can take longer to start cold. The controls still have five seconds.
  page.setDefaultTimeout(5000);
  const tabs = page.locator(".tm-flikar");
  await tabs.waitFor();
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        ),
    );
  const show = async (props) => {
    await page.evaluate((props) => window.showHeader(props), props);
    await settle();
  };
  const failed = [];
  const visible = async (label, at) => {
    const link = tabs.getByText(label, { exact: true });
    assert.equal(await link.getAttribute("aria-current"), "page");
    const result = await link.evaluate((a) => {
      const row = a.closest("nav").getBoundingClientRect();
      const cell = a.getBoundingClientRect();
      return {
        label: a.innerText,
        width: innerWidth,
        room: Math.round(row.width),
        clipped: Math.max(0, Math.ceil(row.left - cell.left - 1), Math.ceil(cell.right - row.right - 1)),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    if (result.overflow > 0 || result.clipped || result.room === 0) failed.push({ at, ...result });
  };
  const picture = async (name) => {
    if (dir) await page.locator(".hubbhuvud").screenshot({ path: join(dir, "flikar-" + name + ".png") });
  };
  // First render has Träffar. Then the six planning tabs take its place.
  await show({ current: "/drift/logg" });
  await show({ viewed: "grimslov" });
  assert.equal(await tabs.locator("a").count(), 10);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  assert.ok(await page.evaluate(() => document.fonts.check("600 14px Inter")));
  await settle();
  await visible("Logg", "öppnad träff");
  assert.ok(await page.locator("#change-meet").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await picture("logg-1440");
  assert.ok(await tabs.evaluate((nav) => nav.scrollWidth <= nav.clientWidth));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await show({ current: "/drift" });
  await picture("nu-1920");
  const controls = page.locator(".hubbhuvud .tm-hoger > #clock, .hubbhuvud .hubbknappar > *");
  const order = () => controls.evaluateAll((items) => items.map((item) => item.id || item.innerText));
  assert.deepEqual(await order(), ["clock", "connect", "waiting", "gear", "logout"]);
  assert.equal(await page.locator("#waiting-count").textContent(), "3");
  assert.equal(await page.locator("#gear").getAttribute("href"), "/installningar");
  await page.locator("#connect").focus();
  for (const id of ["waiting", "gear", "logout"]) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), id);
  }
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "gear");
  await page.evaluate(() => document.activeElement.blur());
  await page.addStyleTag({ path: "apps/planering/src/planering.css" });
  const planning = (active) => page.evaluate((active) => document.body.classList.toggle("biblioteket", active), active);
  await planning(true);
  await show({ current: "/planering/grimslov/data" });
  await visible("Data", "inloggad i Planering");
  await picture("data-1920");
  await show({ admin: false, owner: false, loggedIn: false, current: "/drift" });
  assert.deepEqual(await order(), ["clock", "gear", "Logga in"]);
  await picture("gast-1920");
  await planning(false);
  // The participant's English labels need room even at a change of type size.
  await show({ language: "en" });
  assert.equal(await tabs.getByText("For drivers", { exact: true }).getAttribute("href"), "/planering/grimslov/forarna");
  assert.equal(await tabs.getByText("Drivers", { exact: true }).getAttribute("href"), "/drift/forare");
  for (const width of [520, 536, 651, 821, 910, 960]) {
    await tabs.evaluate((nav, px) => { nav.style.flex = "0 0 " + px + "px"; }, width);
    await settle();
    const size = await tabs.evaluate(nav => [nav.clientWidth, nav.scrollWidth]);
    assert.deepEqual(size, [width, width]);
  }
  await tabs.evaluate(nav => nav.style.removeProperty("flex"));
  await show({ language: "sv" });
  await show({ admin: true, owner: true, loggedIn: true });
  await show({ current: "/drift/logg" });

  await page.evaluate(() => window.updateNow({ name: "Västra stationens modulträff i Grimslöv" }));
  await settle();
  await visible("Logg", "längre träffnamn");
  for (const width of [1920, 1481, 1440, 1281, 1280, 1181, 1081, 1024, 844, 761]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 844 });
    await settle();
    await visible("Logg", "vid ändrad bredd");
    for (const [label, current] of [
      ["Förare", "/drift/forare"],
      ...[
        ["Data", "data"],
        ["Bana", "bana"],
        ["Graf", "graf"],
        ["Versioner", "versioner"],
        ["Förarna", "forarna"],
        ["Klockan", "klockan"],
      ].map(([label, slug]) => [label, "/planering/grimslov/" + slug]),
      ["Nu", "/drift"],
      ["Klienter", "/drift/klienter"],
      ["Logg", "/drift/logg"],
    ]) {
      await show({ current });
      await visible(label, "sidbyte");
    }
    if ([1920, 1081, 761].includes(width)) await picture("logg-" + width);
  }
  await page.setViewportSize({ width: 1081, height: 844 });
  await show({ person: "Inloggad provperson med dubbelt efternamn", tokens: 125000, tokensUrl: "/konto" });
  await visible("Logg", "med konto");
  await picture("konto-1081");
  for (const width of [1281, 1420, 1440, 1920]) {
    await page.setViewportSize({ width, height: 844 });
    await settle();
    await visible("Logg", "namn och saldo");
    if (width === 1440) await picture("konto-1440");
  }
  await show({ person: null, tokens: null, tokensUrl: null });
  await page.setViewportSize({ width: 1281, height: 844 });
  await settle();
  console.log("Skymda flikar eller sidledsrullning", failed.length, failed.slice(0, 7));
  assert.deepEqual(failed, []);
  assert.ok(await tabs.evaluate((nav) => nav.scrollWidth > nav.clientWidth && nav.scrollLeft > 0));
  // Polling should not undo the operator's own scroll or move focus or the page.
  await page.evaluate(() => {
    document.body.style.minHeight = "3000px";
    window.scrollTo(0, 500);
    document.querySelector(".tm-flikar").scrollLeft = 0;
    window.updateNow({ game_day: 2 });
  });
  await settle();
  assert.equal(await tabs.evaluate((nav) => nav.scrollLeft), 0);
  await show({ current: "/drift/forare" });
  await visible("Förare", "utan att rulla sidan");
  assert.equal(await page.evaluate(() => window.scrollY), 500);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "BODY");
  const data = tabs.getByText("Data", { exact: true });
  await data.focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Bana");
  await page.setViewportSize({ width: 761, height: 844 });
  await settle();
  assert.ok(
    await tabs.evaluate((nav) => {
      const r = nav.getBoundingClientRect(),
        a = document.activeElement.getBoundingClientRect();
      return a.left >= r.left - 1 && a.right <= r.right + 1;
    }),
  );
  // Planering keeps the scrollable row on a phone. Drift has its own bottom menu.
  await page.evaluate(() => {
    document.activeElement.blur();
    document.body.classList.add("biblioteket");
  });
  // #861. The title of a button is not visible on touch. Keep the running
  // version and the meet picker visible even when the name is much too long.
  const running = async (owner, number) => {
    const meet = page.locator(owner ? "#change-meet" : "#meet-name");
    assert.equal(await meet.getByText("version " + number, { exact: true }).isVisible(), true);
    assert.equal(await meet.locator('[aria-hidden="true"]').count(), Number(owner));
    assert.ok(await meet.evaluate((el) => {
      // isVisible alone also sees text hidden by overflow or under the arrow.
      const button = el.getBoundingClientRect();
      const arrow = el.querySelector('[aria-hidden="true"]')?.getBoundingClientRect();
      const range = new Range();
      range.selectNodeContents(el.querySelector(".traff-version"));
      const text = range.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && text.top >= button.top && text.bottom <= button.bottom &&
        text.left >= button.left && text.right <= (arrow?.left ?? button.right) &&
        (!arrow || (arrow.width > 0 && arrow.right <= button.right));
    }), "Läsbar version " + number + " på " + page.viewportSize().width + " px");
  };
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    for (const owner of [true, false]) {
      await show({ owner, admin: owner, loggedIn: owner, viewed: "mellby", current: "/planering/mellby/graf" });
      await running(owner, 4);
      if (owner) {
        assert.ok(await page.locator(".hubbhuvud").evaluate(el => el.offsetHeight <= 160));
        const actions = await page.locator("#connect, #waiting, #gear, #logout").evaluateAll(els =>
          els.map(el => Math.round(el.getBoundingClientRect().top)));
        assert.equal(actions.length, 4);
        assert.equal(new Set(actions).size, 1);
      }
      await visible("Graf", "annan plan än i Drift");
    }
  }
  await page.evaluate(() => window.updateNow({ name: "Provbanan", meet_id: "provbanan", version: 1 }));
  await show({ owner: true, admin: true, loggedIn: true, viewed: "grimslov" });
  assert.equal(await page.locator("#change-meet").getAttribute("title"), "Provbanan");
  assert.equal(await page.locator("#change-meet .traff-version").count(), 0);
  await page.evaluate(() => window.updateNow({ name: "Grimslöv 2027", meet_id: "grimslov", version: 4 }));
  await settle();
  for (const width of [760, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [label, slug] of [
      ["Klockan", "klockan"],
      ["Data", "data"],
      ["Förarna", "forarna"],
    ]) {
      await show({ current: "/planering/grimslov/" + slug });
      await visible(label, "Planering i telefon");
    }
    await picture("planering-" + width);
  }
  assert.deepEqual(failed, []);
  // Text zoom in a narrow layout. Freeze the computed sizes first, so that
  // a nested label is doubled once even if the outer button uses the same font.
  await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll(".hubbhuvud *")).filter((el) =>
      Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim()),
    );
    const sizes = labels.map((el) => parseFloat(getComputedStyle(el).fontSize));
    labels.forEach((el, i) => (el.style.fontSize = 2 * sizes[i] + "px"));
  });
  for (const width of [320, 761, 1281, 1440, 1481, 1761, 1920]) {
    await page.setViewportSize({ width, height: 844 });
    await settle();
    await show({ current: "/planering/grimslov/versioner" });
    await running(true, 4);
    await visible("Versioner", "dubbel textstorlek");
    await show({ current: "/planering/grimslov/forarna" });
    await visible("Förarna", "dubbel textstorlek");
    await picture("stor-" + width);
  }
  await page.evaluate(() => window.updateNow({ name: "Västra stationens modulträff i Grimslöv", version: 2037 }));
  await show({ person: "Långt efternamn på kontot", tokens: 125000, tokensUrl: "/konto" });
  for (const width of [320, 761, 1281]) {
    await page.setViewportSize({ width, height: 844 });
    await settle();
    await running(true, 2037);
    await visible("Förarna", "uppdaterad version");
  }
  assert.deepEqual(failed, []);
  // ST13. At double text size a two-line skip link can cover the logo
  // even after focus has moved on. Keep the link in the tab order.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.reload();
  await page.locator(".tm-marke").waitFor();
  await page.locator("#innehall").evaluate(async (main) => {
    document.documentElement.style.fontSize = "200%";
    document.body.style.fontSize = "30px";
    main.style.minHeight = "150vh";
    main.appendChild(document.createElement("button")).textContent = "Öppna träff";
    await document.fonts.ready;
  });
  const skip = page.locator(".tm-hoppa");
  await page.keyboard.press("Tab");
  assert.ok(await skip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el === document.activeElement && r.top >= 5 && r.right <= innerWidth - 5 && r.bottom <= innerHeight - 5;
  }), "Hoppa till innehållet och fokusramen ska få plats");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".tm-marke").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el === document.activeElement && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), "Märket ska gå att välja när fokus lämnar hopplänken");
  assert.ok(await skip.evaluate((el) => el.getBoundingClientRect().bottom <= 0));
  await page.keyboard.press("Shift+Tab");
  assert.ok(await skip.evaluate((el) => el === document.activeElement && el.getBoundingClientRect().top >= 5));
  await page.keyboard.press("Enter");
  await settle();
  assert.ok(await page.locator("#innehall h1").evaluate((h) => {
    const header = document.querySelector(".tm-sidhuvud").getBoundingClientRect();
    const title = h.getBoundingClientRect();
    return location.hash === "#innehall" && title.top >= header.bottom && title.bottom <= innerHeight;
  }), "Rubriken ska synas under sidhuvudet efter hoppet");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#innehall button").evaluate((el) => el === document.activeElement));
  assert.deepEqual(errors, []);
  console.log("Tio flikar, fördröjd läsning av träff, sidbyte, bredd och tangentbord.");
} finally {
  await browser?.close();
  await server.close();
}
