// From the repository root, with CHROME_PATH set. No network access outside Vite.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage({ locale: "sv-SE" });
  const base = server.resolvedUrls.local[0];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(base + "api/deltagare/")) return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text x="50" y="52" text-anchor="middle">PROV</text></svg>',
    });
    return url.startsWith(base) ? route.continue() : route.abort();
  });
  const show = (options) => page.evaluate((o) => window.showClock(o), options);
  await page.goto(base + "apps/skarmar/e2e/bildprov.html");
  await page.locator("#clock-view").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const capture = async (label) => {
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, label + ".png") });
  };
  const state = page.getByRole("status");
  const why = state.locator(".stopporsak");
  for (const [width, height] of [[1920, 1080], [1366, 768], [1024, 768], [768, 768], [768, 1024], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    const check = async () => {
      const bad = await page.evaluate(() => {
        const qr = document.querySelector("#qr-koder").getBoundingClientRect();
        const results = [];
        for (const el of document.querySelectorAll("#state span, #qr-koder")) {
          const r = el.getBoundingClientRect();
          if (r.x < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight ||
              (el.closest("#state") && r.bottom > qr.y && r.right > qr.x) ||
              (el.closest(".stopp") && r.top < innerHeight / 2)) results.push([el.className, r.toJSON(), qr.toJSON()]);
        }
        return results;
      });
      assert.deepEqual(bad, [], "Text or QR overlap at " + width + " " + JSON.stringify(bad));
    };
    for (const view of ["clock", "clock_digital"]) {
      const theme = view === "clock" ? "morkt" : "ljust";
      await show({ view, theme });
      await check();
      assert.equal(await page.locator("#qr-koder img").count(), 2);
      assert.equal(await page.locator("#day").textContent(), "Lördag · dag 2 · ×4");
      if (view === "clock") assert.equal(await page.locator(".urtavla").getAttribute("aria-label"), "Klockan är 14 och 32");
      else assert.equal(await page.locator("#time").textContent(), "14:32");
      if (width === 1920) await capture(view);
      for (const reason of [undefined, "Lunch", "W".repeat(160), "Väntar på FastClock"]) {
        await show({ view, theme, running: false, reason });
        await check();
        assert.match(await state.textContent(), /Klockan står still/);
        if (view === "clock_digital") {
          const time = await page.locator("#time").boundingBox();
          const title = await page.locator(".klocka-rubrik").boundingBox();
          const stop = await state.boundingBox();
          assert.ok(time && title && stop);
          assert.equal(await page.locator("#time").textContent(), "14:32");
          assert.ok(time.x >= 0 && time.x + time.width <= width + 1);
          assert.ok(time.y >= title.y + title.height && time.y + time.height <= stop.y,
            "Stopped digits must clear the title and red lower half at " + width + " × " + height);
        }
        if (!reason) assert.equal(await why.count(), 0);
        else assert.equal(await why.textContent(), reason);
        if (width === 1920 || width === 390) {
          if (reason === "Lunch" || reason?.length === 160) await capture(view + "-" + width + "-" + reason.length);
        }
      }
      await show({ view, theme, silent: true, reason: "Lunch" });
      await check();
      assert.equal(await state.textContent(), "Inga nya besked · senast 14:32");
      assert.equal(await why.count(), 0);
      if (width === 1920 || width === 320) await capture(view + "-senast-" + width);
      await show({ view, theme, running: true, reason: "Lunch", wifi: false });
      await check();
      assert.equal(await state.textContent(), "Klockan går i 4×");
      assert.equal(await page.locator("#qr-koder img").count(), 1);
    }
    console.log(width, height, "analog, digital, pause, lost contact, resume OK");
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const view of ["tracks", "overview", "graph"]) {
    await page.evaluate((v) => window.showTraffic(v), view);
    await page.locator("#" + view + "-view").waitFor();
    await capture(view);
    assert.match(await page.locator("body").innerText(), /14:32/);
    if (view === "graph") continue;
    const names = await page.locator(".banoversikt .plats-namn").allTextContents();
    const numbers = await page.locator(".banoversikt .tagnummer").allTextContents();
    for (const place of ["Fy Norr", "Västby", "Mellby", "Östby", "Fy Syd", "Sjöhagen"]) assert.ok(names.includes(place), place);
    for (const number of ["8042", "116", "41", "6131"]) assert.ok(numbers.some(text => text.includes(number)), number);
    assert.match(await page.locator(".banoversikt desc").textContent(), /Tåg 8042 från Östby mot Mellby, mellan Östby och Torp/);
    if (view === "tracks") {
      const board = page.locator("#tracks-view");
      // H41 and H47. The time belongs to the field at the destination.
      // No automatic time for 6131 until Drift supplies one.
      const inbound = board.locator(".spartid.kommer[data-plats]");
      const end = board.locator(".spartid.slutar[data-plats]");
      assert.equal(await inbound.textContent(), "på väg hit · 14:40");
      assert.equal(await end.textContent(), "slutar här");
      await page.evaluate(() => window.showTraffic("tracks", 0, { stabling: "14:35" }));
      assert.equal(await end.textContent(), "slutar här · ställs undan 14:35");
      assert.ok(await board.locator(".spartid[data-plats]").evaluateAll(labels =>
        labels.length === 2 && labels.every(label => {
          const note = label.getBoundingClientRect();
          const field = label.parentElement.querySelector(".falt").getBoundingClientRect();
          const obstacles = label.closest("svg").querySelectorAll(".ruta, .hallplats, .strecka .falt, .pratbubbla");
          return getComputedStyle(label).visibility === "visible" && note.left > field.right &&
            note.top < field.bottom && note.bottom > field.top && [...obstacles].every(el => {
              const r = el.getBoundingClientRect();
              return note.right < r.left || note.left > r.right || note.top > r.bottom || note.bottom < r.top;
            });
        })), "Readable times beside the tracks in Mellby and Östby");
      await capture("tracks-times");
      await page.evaluate(() => window.showTraffic("tracks"));
      assert.equal(await end.textContent(), "slutar här");
      const key = board.locator(".bantecken");
      for (const [name, style] of [["kommer", "dashed"], ["slutar", "dotted"]]) {
        const sample = key.locator("." + name);
        assert.equal(await sample.evaluate(el => getComputedStyle(el, "::before").borderBottomStyle), style);
        assert.ok(await sample.evaluate(el => parseFloat(getComputedStyle(el, "::before").height) >= 10));
      }
      const line = board.getByRole("region", { name: "Banöversikt", exact: true });
      const left = board.locator(".bana-vanster button").first();
      const right = board.locator(".bana-hoger button").first();
      for (const [width, height] of [[390, 844], [320, 568], [844, 390], [912, 1368]]) {
        await page.setViewportSize({ width, height });
        await line.waitFor({ timeout: 3000 });
        await line.evaluate(el => el.scrollLeft = 0);
        await board.evaluate(el => el.scrollTop = 0);
        await left.waitFor({ state: "hidden" });
        await right.waitFor();
        assert.equal(await board.evaluate(el => el.scrollWidth <= el.clientWidth && el.tabIndex === 0), true);
        assert.ok(await board.evaluate(el => {
          const bottom = el.querySelector(".bana-grannar").getBoundingClientRect().bottom;
          return bottom <= el.querySelector(".remsa").getBoundingClientRect().top;
        }), "The train lists must never cover the neighbours at " + width);
        assert.ok(await line.locator(".tagnummer").evaluateAll(nodes =>
          nodes.length > 0 && nodes.every(el => el.getBoundingClientRect().height >= 14)));
        await capture("tracks-" + width);
        await right.press("Enter");
        await left.waitFor();
        assert.ok(await line.evaluate(el => el.scrollLeft > 0 && el === document.activeElement));
        const x = await line.evaluate(el => el.scrollLeft);
        await page.evaluate(() => window.showTraffic("tracks", 60000, { silent: true }));
        assert.equal(await line.evaluate(el => el.scrollLeft), x);
        assert.equal(await board.locator(".tid-liten").innerText(), "14:32");
        assert.match(await board.locator(".banoversikt desc").textContent(), /8042.*Torp/);
        await left.press("Enter");
        assert.ok(await line.evaluate((el, x) => el.scrollLeft < x && el === document.activeElement, x));
        await board.press("End");
        await page.waitForFunction(() => document.querySelector("#tracks-view footer").getBoundingClientRect().bottom <= innerHeight + 1);
        await capture("tracks-listor-" + width);
        await page.evaluate(() => window.showTraffic("tracks"));
      }
      await page.setViewportSize({ width: 1920, height: 1080 });
      await line.waitFor({ state: "detached" });
      assert.ok(await board.evaluate(el => el.tabIndex === -1 && el.scrollHeight <= el.clientHeight));
      assert.equal(await board.locator(".banoversikt").count(), 1);
    }
    if (view === "overview") {
      const overview = page.locator("#overview-view");
      assert.deepEqual(await overview.locator(".tal").allTextContents(), ["1", "9", "1", "1"]);
      assert.match(await overview.locator(".vantar-svar").innerText(), /väntar på svar/);
      assert.equal(await overview.locator("#next li").count(), 4);
      assert.match(await overview.locator("#online").textContent(), /8042.*Östby → Mellby/);
      assert.equal(await page.locator("#qr-koder").count(), 0);
      for (const [width, height] of [[1920, 1080], [1366, 768], [1280, 1024], [1024, 960], [768, 1024], [390, 844], [320, 568]]) {
        await page.setViewportSize({ width, height });
        const narrow = width < height;
        const pan = overview.locator(".bana-svep");
        await pan.waitFor({ state: narrow ? "visible" : "detached" });
        if (narrow) await pan.evaluate(el => el.scrollLeft = 0);
        await overview.evaluate(el => el.scrollTop = 0);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const fits = await overview.evaluate((el, narrow) => {
          const box = selector => el.querySelector(selector).getBoundingClientRect();
          const map = box(".oversikt-bana");
          return el.scrollWidth <= el.clientWidth && (narrow || el.scrollHeight <= el.clientHeight)
            && box(".oversikt-topp").bottom <= map.top && map.bottom <= box(".oversikt-botten").top
            && box(".oversikt-ritning").height >= 200;
        }, narrow);
        assert.ok(fits, "Overview layout at " + width);
        const clockFits = () => overview.locator(".tid-stor").evaluate(clock => {
          const digits = document.createRange();
          digits.selectNodeContents(clock);
          const name = clock.nextElementSibling;
          return digits.getClientRects().length === 1
            && digits.getBoundingClientRect().right <= name.getBoundingClientRect().left
            && name.scrollWidth <= name.clientWidth + 1;
        });
        assert.ok(await clockFits(), "The whole time next to the meet at " + width + "×" + height);
        const label = overview.locator(".tal-kort p").filter({ hasText: "driftplatserna" });
        assert.ok(await label.evaluate(p => {
          const word = document.createRange();
          word.selectNodeContents(p);
          word.setStart(p.firstChild, p.textContent.indexOf("driftplatserna"));
          return word.getClientRects().length === 1 && p.scrollWidth <= p.clientWidth + 1;
        }), "No single letter on its own below the number of trains at " + width);
        await capture("overview-" + width);
        await page.evaluate(() => window.showTraffic("overview", 60000, { silent: true }));
        assert.ok(await clockFits(), "Last known time and status at " + width);
        assert.equal(await overview.locator(".tid-stor").textContent(), "14:32");
        assert.match(await overview.locator("#next").innerText(), /Visas när kontakten är tillbaka/);
        assert.match(await overview.locator("#online").innerText(), /8042.*C · Östby → Mellby/s);
        assert.doesNotMatch(await overview.innerText(), /just nu|om \d+ min|Klockan går/);
        await capture("overview-senast-" + width);
        await page.evaluate(() => window.showTraffic("overview"));
        assert.equal(await overview.locator("#next li").count(), 4);
        assert.equal(await overview.locator("#online .vad").first().textContent(), "C · Östby → Mellby");
        if (width === 1280 || width === 320) {
          await page.evaluate(() => window.showTraffic("overview", 60000, {
            meet:"Vinterträffen i Charlottendal 2027", running:false,
          }));
          assert.match(await overview.locator(".klock-kort").innerText(), /Klockan står still/);
          assert.equal(await overview.locator(".tid-stor").textContent(), "14:32");
          assert.ok(await clockFits(), "Whole time, long name and stopped clock at " + width);
          await capture("overview-still-" + width);
          await page.evaluate(() => window.showTraffic("overview"));
        }
        if (!narrow) continue;
        const left = overview.locator(".bana-vanster button").first();
        await left.waitFor({ state: "hidden" });
        await overview.locator(".bana-hoger button").first().press("Enter");
        await left.waitFor();
        assert.ok(await pan.evaluate(el => el.scrollLeft > 0 && el === document.activeElement));
        await overview.press("End");
        await page.waitForFunction(() => document.querySelector("#online").getBoundingClientRect().bottom <= innerHeight);
        await capture("overview-listor-" + width);
      }
      await page.setViewportSize({ width: 1920, height: 1080 });
    }
  }
  const ran = await page.locator("text.tagnr.kort").allTextContents();
  assert.equal(await page.locator("text.tagnr").count(), 8, "all main-line trains should have a number");
  const collisions = await page.locator("text.tagnr").evaluateAll((texts) => {
    const hits = [];
    for (let i = 0; i < texts.length; i++) {
      const a = texts[i].getBoundingClientRect();
      for (const other of texts.slice(i + 1)) {
        const b = other.getBoundingClientRect();
        const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (dx > 0 && dy > 0) hits.push([texts[i].textContent, other.textContent, dx, dy]);
      }
    }
    return hits;
  });
  await page.evaluate(() => window.showTraffic("graph", 9000));
  assert.deepEqual(ran.sort(), ["6131", "8042"]);
  assert.deepEqual(collisions, []);
  assert.equal(await page.locator(".nu-text").textContent(), "14:32", "14:32:56 is still 14:32");
  await page.evaluate(() => window.showTraffic("graph", 10000));
  assert.equal(await page.locator(".nu-text").textContent(), "14:33");
  for (const view of ["tracks", "graph"]) {
    await page.evaluate(v => window.showTraffic(v, 60000, { silent: true }), view);
    assert.match(await state.innerText(), /Inga nya besked/);
    assert.equal(await page.locator(view === "tracks" ? ".tid-liten" : ".nu-text").textContent(), "14:32");
    const labels = await page.locator(view === "tracks" ? ".banoversikt .tagnummer" : ".diagram text").allTextContents();
    assert.ok(labels.some(text => text.includes("8042")));
    if (view === "graph") assert.equal(await page.locator(".nu-teckning").innerText(), "senast");
    await capture(view + "-senast");
  }
  console.log("Four views, Grimslöv 14:32, 8 train numbers, 2 started, no overlap, 14:33 OK");
  assert.deepEqual(errors, []);
  const graph = page.locator("#graph-view");
  const times = graph.getByRole("region", { name: "Tidsaxel", exact: true });
  const digits = graph.locator(".nu-text");
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.showTraffic("graph"));
    await times.waitFor({ timeout: 3000 });
    await graph.evaluate(el => el.scrollTop = 0);
    assert.ok(await graph.evaluate(el => el.scrollWidth <= el.clientWidth));
    const visibleTime = () => digits.evaluate(text => {
      const r = text.getBoundingClientRect();
      const names = document.querySelector(".diagram-platser").getBoundingClientRect();
      return r.left >= names.right && r.right <= innerWidth && r.height >= 12;
    });
    assert.ok(await visibleTime());
    assert.equal(await digits.textContent(), "14:32");
    assert.ok((await graph.locator("text.tagnr").allTextContents()).includes("8042"));
    const clipped = () => times.evaluate(el => {
      const left = el.querySelector(".diagram-platser").getBoundingClientRect().right;
      const right = el.getBoundingClientRect().right;
      return Array.from(el.querySelectorAll(".diagram text")).filter(node => {
        const r = node.getBoundingClientRect();
        return r.height < 12 || (r.left < right && r.right > left && (r.left < left || r.right > right));
      }).map(node => node.textContent);
    });
    assert.deepEqual(await clipped(), [], "Only whole train numbers and times");
    await capture("graph-" + width);
    await times.press("End");
    await page.waitForFunction(() => {
      const el = document.querySelector(".diagram-tid");
      return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    });
    const axis = graph.locator(".diagram-platser");
    assert.ok(await axis.evaluate(el => Math.abs(el.getBoundingClientRect().left) < 1));
    assert.match(await axis.textContent(), /Västby.*Ekudden.*Mellby.*Torp.*Östby/);
    const far = await times.evaluate(el => el.scrollLeft);
    assert.deepEqual(await clipped(), []);
    await page.evaluate(() => window.showTraffic("graph", 60000, { silent: true }));
    assert.equal(await times.evaluate(el => el.scrollLeft), far);
    assert.match(await graph.getByRole("status").innerText(), /senast 14:32/);
    await graph.getByRole("button", { name: "Visa senast kända tid" }).press("Enter");
    assert.equal(await digits.textContent(), "14:32");
    assert.ok(await visibleTime());
    assert.ok(await times.evaluate(el => el === document.activeElement));
    await capture("graph-senast-" + width);
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await times.waitFor({ state: "detached" });
  assert.equal(await graph.locator("text.tagnr").count(), 8);
  assert.equal(await graph.locator(".platslinje text").count(), 7);

  // Three hours must still be legible on a laptop and at 200% zoom.
  // Read the painted size, not the font size before fitting the SVG.
  for (const [width, height] of [[960, 540], [1024, 768], [1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await graph.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const chart = await graph.evaluate(el => {
      const printed = Array.from(el.querySelectorAll(".tagnr, .nu-text, .tidslinje text, tspan, .bana-rubrik p, .bana-fot span"));
      const sizes = printed.map(text => parseFloat(getComputedStyle(text).fontSize) * (text.getScreenCTM?.().d ?? 1));
      const boxes = printed.map(text => text.getBoundingClientRect());
      const overlaps = boxes.filter((a, i) => boxes.slice(i + 1).some(b =>
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1));
      const numbers = Array.from(el.querySelectorAll(".tagnr")).map(text => text.getBBox());
      const crossed = new Set();
      const clip = el.querySelector("#ruta rect").getBBox();
      for (const route of el.querySelectorAll(".tag.planerat")) {
        const length = route.getTotalLength();
        for (let distance = 0; distance <= length; distance += 2) {
          const { x, y } = route.getPointAtLength(distance);
          if (x < clip.x || x > clip.x + clip.width) continue;
          for (const box of numbers) {
            if (x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height) crossed.add(box);
          }
        }
      }
      return {
        readable: Math.min(...sizes) >= 12, overlaps: overlaps.length, crossed: crossed.size,
        inside: boxes.every(b => b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight),
        trains: el.querySelectorAll(".tagnr").length, names: el.querySelectorAll(".platslinje text").length,
      };
    });
    assert.deepEqual(chart, { readable: true, inside: true, overlaps: 0, crossed: 0, trains: 8, names: 7 }, `${width} × ${height}`);
    await capture("graph-oversikt-" + width);
  }

  // A full board still has to work from a distance. Measure painted sizes
  // after the SVG has fitted itself, including the long name and telephone.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.evaluate(() => window.showTraffic("overview", 0, { long: true, busy: true }));
  await page.locator("#online li").last().waitFor();
  assert.equal(await page.locator("#online li").count(), 8);
  assert.equal(await page.locator("#next li").count(), 4);
  const largeBoard = page.locator("#overview-view");
  await page.waitForFunction(() => {
    const label = document.querySelector("#overview-view .driftplats .plats-namn");
    return label && parseFloat(getComputedStyle(label).fontSize) * label.getScreenCTM().a >= 10.5;
  }, null, { timeout: 3000 });
  assert.ok(await largeBoard.evaluate(view => {
    const boxes = [...view.querySelectorAll(".driftplats")];
    const rect = (box, selector) => box.querySelector(selector).getBoundingClientRect();
    const station = boxes.find(box => box.querySelector(".plats-tel"));
    return view.scrollHeight <= view.clientHeight && view.scrollWidth <= view.clientWidth
      && boxes.length === 16 && boxes.every(box => rect(box, ".plats-namn").right <= rect(box, ".ruta").right)
      && station.querySelector(".plats-namn").textContent === "Ångbryggans västra"
      && rect(station, ".plats-namn").right < rect(station, ".plats-tel").left;
  }), "Room for all stations and both lists in Översikt");

  // Resize the same board, including a room in which a fold would shrink the numbers.
  await page.evaluate(() => window.showTraffic("tracks", 0, { long: true }));
  // The initial drawing already has the right arrows, as does the tablet
  // drawing when we return to full size. Wait for the measured layout of
  // this long line, whose viewBox changes at each of these resizes.
  let previousBox = null;
  for (const [width, height, folded] of [[1920, 1080, true], [1920, 675, false], [1024, 768, true], [1920, 1080, true]]) {
    await page.setViewportSize({ width, height });
    const numbers = page.locator(".banoversikt .strecka .tagnummer");
    const expected = folded ? ["◀ 54206", "102 ▶"] : ["54206 ▶", "◀ 102"];
    const minimum = folded && width === 1920 ? 13 : 9;
    await page.waitForFunction(({ text, previousBox }) => {
      const board = document.querySelector("#tracks-view .banoversikt[data-liten]");
      return board?.querySelector(".strecka .tagnummer")?.textContent === text
        && board.getAttribute("viewBox") !== previousBox;
    }, { text: expected[0], previousBox }, { timeout: 3000 });
    previousBox = await page.locator("#tracks-view .banoversikt").getAttribute("viewBox");
    assert.deepEqual(await numbers.allTextContents(), expected);
    assert.equal(await page.locator(".banoversikt .driftplats").count(), 16);
    const fits = await numbers.evaluateAll((labels, minimum) => labels.every(label => {
      const field = label.parentElement.querySelector("rect.falt").getBoundingClientRect();
      const box = label.getBoundingClientRect();
      return box.left >= field.left && box.right <= field.right && box.height >= minimum;
    }), minimum);
    assert.ok(fits, `Whole number and direction at ${width} × ${height}`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
