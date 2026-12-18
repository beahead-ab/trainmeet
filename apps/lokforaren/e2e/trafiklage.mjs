// LF5, LF6. A driver waiting for departure, on the line, and at Charlottendal.
// Based on lok/korplan-{plan,linjen,ljust,klart,vantar}.jpg in trainmeet-spec.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// LF10 and LF12. A clock redraw must not move focus back to the first option.
async function checkSheets(page, width) {
  for (const [label, name, count] of [["Säg till trafikledningen","meddela",4], ["Släpp tjänsten","slapp",3]]) {
    const open = page.getByRole("button", { name:label, exact:true });
    await open.press("Enter");
    const sheet = page.getByRole("dialog");
    await sheet.waitFor();
    const options = sheet.getByRole("radio");
    assert.equal(await options.count(), count);
    if (name === "meddela") {
      const icons = await options.locator('svg[aria-hidden="true"]').evaluateAll(items => items.map(item => item.innerHTML));
      assert.equal(new Set(icons).size, 4);
      assert.match(await sheet.locator(".lok-ark-under").textContent(), /Tjänst 20 · tåg 2231 · På linjen mellan Gårdsjö och Charlottendal/);
    }
    if (process.env.PROV_BILDER) {
      await page.screenshot({path:join(process.env.PROV_BILDER,"plan-"+width+"-"+name+".png")});
    }
    await page.keyboard.press("ArrowDown");
    const choice = options.nth(1);
    assert.equal(await choice.getAttribute("aria-checked"), "true");
    const active = el => el === document.activeElement;
    for (const language of ["da", "nb", "de", "en", "sv"]) {
      await page.evaluate(lang => window.lok.setLanguage(lang), language);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await choice.evaluate(active), name + " " + language);
      assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollTop === 0 && el.querySelector(".lok-avbryt").getBoundingClientRect().bottom <= innerHeight),
        "Hela valet på " + width + " " + name + " " + language);
      if (name === "meddela") {
        // Two equal columns, even when the phone spaces letters a little wider.
        const layout = await sheet.evaluate(el => {
          const group = el.querySelector(".lok-meddelanden");
          const labels = group.querySelectorAll("b, span");
          labels.forEach(item => { item.style.letterSpacing = "0.04em"; });
          const bounds = group.getBoundingClientRect();
          const buttons = [...group.querySelectorAll("button")].map(b => b.getBoundingClientRect());
          const fits = buttons.every(r => r.left >= bounds.left - 1 && r.right <= bounds.right + 1);
          const result = [fits, el.scrollWidth <= el.clientWidth + 1, Math.abs(buttons[0].width - buttons[1].width) <= 1];
          labels.forEach(item => item.style.removeProperty("letter-spacing"));
          return result;
        });
        assert.deepEqual(layout, [true, true, true], "Meddelandenas bredd " + width + " " + language);
      }
    }
    await page.keyboard.press("ArrowUp");
    assert.ok(await options.first().evaluate(active));
    await page.keyboard.press("Tab");
    assert.ok(await sheet.locator(".primar").evaluate(active));
    await page.keyboard.press("Tab");
    assert.ok(await sheet.locator(".lok-avbryt").evaluate(active));
    await page.keyboard.press("Escape");
    await sheet.waitFor({state:"detached"});
    assert.ok(await open.evaluate(active));
    if (name === "meddela" && width === 320) {
      await page.setViewportSize({width, height:568});
      await open.press("Enter");
      await sheet.waitFor();
      assert.ok(await sheet.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
      const large = await page.addStyleTag({content:".lok-meddelande { font-size: 32px }"});
      const single = await options.evaluateAll(choices => choices.every((button, i) =>
        button.scrollWidth <= button.clientWidth + 1 && (i === 0 ||
          button.getBoundingClientRect().top >= choices[i-1].getBoundingClientRect().bottom)));
      assert.ok(single, "Ett val per rad vid dubbel textstorlek på den korta telefonen");
      await page.keyboard.press("ArrowUp");
      assert.ok(await options.last().evaluate(active));
      await page.keyboard.press("Tab");
      assert.ok(await sheet.locator(".primar").evaluate(active));
      await page.keyboard.press("Tab");
      assert.ok(await sheet.locator(".lok-avbryt").evaluate(active));
      await page.keyboard.press("Escape");
      await sheet.waitFor({state:"detached"});
      await large.evaluate(el => el.remove());
      await page.setViewportSize({width, height:844});
    }
    if (name === "slapp" || width === 320) {
      await page.setViewportSize({width:844, height:320});
      await open.press("Enter");
      await sheet.waitFor();
      await sheet.locator(".lok-avbryt").click();
      await sheet.waitFor({state:"detached"});
      await page.setViewportSize({width, height:844});
    }
  }
}

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
let page;
let testCase;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 320]) {
    page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() !== "GET") errors.push(r.method()); });
    const panel = page.locator(".lok-nasta");
    for (const mode of ["plan","linjen","ljust","klart","vantar","nej"]) {
      testCase = width + " " + mode;
      await page.goto(server.resolvedUrls.local[0] + "apps/lokforaren/e2e/banbyte.html");
      // On this phone the fallback font took 340px, Inter 262px. Reproduce the
      // transition deterministically even when the browser already has the font.
      const fallback = width === 320 && mode === "ljust"
        ? await page.addStyleTag({content:".lok-nasta { min-height:340px }"}) : null;
      await page.evaluate(mode => {
        const lok = window.lok;
        const me = window.answer("a", "20");
        const reality = mode !== "plan";
        const line = mode === "linjen" || mode === "ljust";
        const first = mode === "klart";
        const seconds = first ? 18725 : line || !reality ? 19600 : 19990;
        const clock = { ...me.clock, seconds, time: first ? "05:12" : line || !reality ? "05:26" : "05:33" };
        const position = !reality ? null : {train:"r", train_number:"2231", state: line ? "on_the_way" : "at",
          from_place:line?"p1":null, to_place:line?"p3":null, place:line?null:first?"p0":"p3", delay:first||line?2:1};
        const stops = [
          ["Särö", null, "05:10", "1", "Före avgång: vänd loket på vändskivan och koppla på spår 1."],
          ["Gårdsjö", "05:21", "05:23", "2"],
          ["Väster", null, "05:29", null],
          ["Charlottendal", "05:32", "05:34", "3", "Möte med tåg 2236 här."],
          ["Träkvista", "05:48", null, "2", "Ställ upp på spår 2 och koppla loss loket."],
        ];
        const current = first ? 0 : line ? 1 : 3;
        const rows = stops.map(([place_name, arrival, departure, track, note], i) => ({
          place_name, place:"p"+i, call:"c"+i, place_code:"P"+i, train:"r", train_number:"2231",
          first_of_train:i===0, last:i===4, stops:i!==2, arrival, departure, track, note,
          real: reality ? {passed:i<current || (line && i===current), here:!line && i===current,
            departed:!first && i===0 ? "05:12" : !first && i===1 ? "05:25" : null,
            arrived:!first && i===1 ? "05:23" : !first && !line && i===3 ? "05:33" : null} : null,
          clearance: reality && i===current ? {status:first || line ? "approved" : mode==="nej" ? "rejected" : "waiting",
            to_place:first ? "p1" : line ? "p3" : "p4", track:line ? "3" : null} : null,
        }));
        const checkin = reality ? {place:"p"+current, place_name:rows[current].place_name, train:"r",
          model_time:first?"05:01":line?"05:23":"05:33"} : null;
        me.service.trains = ["2231"];
        me.clock = clock;
        const korplan = { service:me.service.service, number:"20", clock, settings:{reality,clearances:reality}, rows, position, checkin };
        document.documentElement.dataset.tema = mode === "ljust" ? "ljust" : "morkt";
        lok.clock.accept(clock);
        lok.clock.seconds = () => clock.seconds;
        lok.state = { ...lok.state, phase:"app", me, korplan, papers:{"duty:d1":"34"} };
        lok.navigate("korplan",true);
      },mode);
      await panel.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      if (fallback) {
        assert.equal(await panel.evaluate(el => getComputedStyle(el).position), "static");
        await fallback.evaluate(el => el.remove());
        await page.waitForFunction(() => getComputedStyle(document.querySelector(".lok-nasta")).position === "sticky");
      }
      // Let both the panel and the timeline finish their resize observations.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const info = await panel.innerText();
      if (mode === "plan") {
        assert.match(info,/Ankomst Charlottendal/);
        assert.match(info,/05:32/);
        assert.equal(await page.locator(".lok-verklighet,.lok-klarering").count(),0);
      } else if (mode === "klart") {
        assert.match(info,/Checka in · Särö/);
        assert.match(info,/Sträckan till Gårdsjö är klar/);
        assert.match(info,/Avgång får du av tågklareraren/);
        assert.match(info,/05:10/);
        assert.equal(await page.locator(".lok-nu-tid").textContent(),"05:12:05");
      } else if (mode === "linjen" || mode === "ljust") {
        assert.match(info,/Ankomst Charlottendal/);
        assert.match(info,/05:34/);
        assert.match(info,/tas in på spår 3/);
        assert.match(info,/Väster utan uppehåll/);
      } else {
        assert.match(info,/Checka in · Charlottendal/);
        assert.match(info, mode === "vantar" ? /väntar på svar/ : /fick nej/);
        assert.doesNotMatch(info,/är klar/);
      }
      const metrics = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector)?.getBoundingClientRect();
        const times = [...document.querySelectorAll(".lok-verklig")];
        return { width:document.documentElement.scrollWidth, top:Math.round(rect(".tm-sidhuvud").bottom),
          line:Math.round(rect(".lok-nu").top), panel:Math.round(rect(".lok-nasta").top),
          marker:Math.round(rect(".lok-verklighet")?.top ?? 0),
          left:Math.floor(Math.min(0,...times.map(t=>t.getBoundingClientRect().left))) };
      });
      console.log(width,mode,JSON.stringify(metrics));
      if (process.env.PROV_BILDER) {
        mkdirSync(process.env.PROV_BILDER, {recursive:true});
        await page.screenshot({path:join(process.env.PROV_BILDER,"plan-"+width+"-"+mode+".png")});
      }
      assert.equal(metrics.width,width);
      assert.equal(metrics.left,0,"Verkligt klockslag utanför telefonen");
      assert.ok(metrics.line>=metrics.top && metrics.line+36<=metrics.panel,"NU ska synas");
      if (mode === "linjen" || mode === "ljust") {
        const passage = await page.locator(".lok-passage .lok-innehall b").boundingBox();
        assert.ok(passage.y > metrics.line && passage.y + passage.height <= metrics.panel, "Väster får inte döljas av nästa stopp.");
        const wrapped = await page.locator(".lok-verklig").evaluateAll(items => items.filter(el => {
          const time = document.createRange();
          time.selectNodeContents(el);
          return time.getClientRects().length > 1;
        }).map(el => el.textContent));
        assert.deepEqual(wrapped, [], "De svenska tidsangivelserna ska rymmas på en rad var.");
      }
      if (mode === "linjen") await checkSheets(page, width);
      for (const language of ["sv", "da", "nb", "de", "en"]) {
        await page.evaluate(lang => window.lok.setLanguage(lang),language);
        const overlap = await page.evaluate(() => {
          const errors = [];
          for (const row of document.querySelectorAll(".lok-moment")) {
            const time = row.querySelector(".lok-tid");
            const point = row.querySelector(".lok-axel > *");
            if (!point || !time?.firstChild) continue;
            const r = document.createRange();
            r.selectNodeContents(time.firstChild);
            const rect = r.getBoundingClientRect();
            const marker = point.getBoundingClientRect();
            if (rect.left < 0 || rect.right > marker.left - 2) errors.push([time.textContent, Math.round(rect.right - marker.left)]);
            const real = time.querySelector("small");
            if (real && (real.getBoundingClientRect().left < 0 || real.getBoundingClientRect().right > marker.left - 2)) errors.push(real.textContent);
          }
          return errors;
        });
        assert.deepEqual(overlap, [], language + " " + mode);
      }
      if (mode === "linjen" || mode === "klart") {
        // The clock still responds, but the current plan does not. Keep
        // the timetable usable and distinguish it from a live clearance.
        for (const language of ["sv", "da", "nb", "de", "en"]) {
          await page.evaluate(lang => {
            window.lok.state.planUnavailable = true;
            window.lok.setLanguage(lang);
          }, language);
          await panel.locator(".lok-enligt-plan").waitFor();
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          const banner = page.locator(".lok-utan-besked");
          assert.ok(await banner.getByRole("button").isVisible());
          assert.equal(await page.locator(".lok-klarering, .lok-verklighet, .lok-verklig").count(),0);
          assert.equal(await page.locator(".lok-nu").count(),1);
          const fits = await banner.evaluate(el => {
            const label = document.querySelector(".lok-enligt-plan").getBoundingClientRect();
            const retry = el.querySelector("button").getBoundingClientRect();
            const next = document.querySelector(".lok-nasta");
            const nav = document.querySelector(".tm-bottenmeny").getBoundingClientRect();
            return document.documentElement.scrollWidth <= innerWidth && retry.left >= 0 &&
              retry.right <= innerWidth && label.left >= 0 && label.right <= innerWidth &&
              getComputedStyle(next).position === "sticky" && next.getBoundingClientRect().bottom <= nav.top + 1;
          });
          assert.ok(fits, language + " " + mode + " utan trafikbesked");
          if (language === "sv" && process.env.PROV_BILDER) {
            await page.screenshot({path:join(process.env.PROV_BILDER,"avbrott-"+width+"-"+mode+".png")});
          }
        }
        await page.evaluate(() => {
          window.lok.state.planUnavailable = false;
          window.lok.setLanguage("sv");
        });
        await panel.locator(".lok-klarering.approved").waitFor();
        assert.equal(await page.locator(".lok-utan-besked").count(),0);
      }
      if (fallback) {
        await page.mouse.move(190, 210);
        await page.mouse.wheel(0, -900);
        await page.waitForFunction(() => scrollY === 0);
        const tall = await page.addStyleTag({content:".lok-nasta { min-height:340px }"});
        await page.waitForFunction(() => getComputedStyle(document.querySelector(".lok-nasta")).position === "static");
        await tall.evaluate(el => el.remove());
        await page.waitForFunction(() => getComputedStyle(document.querySelector(".lok-nasta")).position === "sticky");
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.evaluate(() => scrollY), 0, "Låt föraren läsa vidare efter egen rullning");
      }
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
} catch (error) {
  // Report only synthetic geometry and focus. No browser content or user input.
  const details = page && await page.evaluate(() => {
    const panel = document.querySelector("dialog");
    const view = panel?.querySelector(".lok-meddelanden") ? "Säg till" : panel ? "Släpp" : "Körplan";
    const lang = String(window.lok.getState().language);
    const box = selector => document.querySelector(selector)?.getBoundingClientRect();
    const bounds = panel ?? document.documentElement;
    const positions = panel ? [box(".lok-avbryt")?.bottom] : [box(".tm-sidhuvud")?.bottom, box(".lok-nu")?.top,
      box(".lok-passage .lok-innehall b")?.bottom, box(".lok-nasta")?.top];
    return [view, ["sv","da","nb","de","en"].includes(lang) ? lang : "?", "bredd", bounds.scrollWidth,
      "rullning", bounds.scrollTop, "höjder", ...positions.map(Math.round),
      "val i fokus", document.activeElement?.getAttribute("role") === "radio"].join(" ");
  }).catch(() => "Sidan svarade inte");
  const source = error.stack?.match(/trafiklage\.mjs:(\d+):/);
  const line = source ? ",line=" + source[1] : "";
  console.log(`::error file=apps/lokforaren/e2e/trafiklage.mjs${line}::${testCase} · ${details}`);
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
