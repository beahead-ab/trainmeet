import assert from "node:assert/strict";
import { join } from "node:path";

// The sketch just before C is added. Use the keyboard and prove that a new
// review is needed after 412 or a reply that never reached the planner.
export async function routes(browser, root) {
  const errors = [];
  for (const [width,height] of [[1920,1281], [390,844], [320,640], [740,360]]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: {width,height} });
    page.setDefaultTimeout(7000);
    page.setDefaultNavigationTimeout(30000);
    page.on("pageerror", error => errors.push(error.message));
    const go = async mode => {
      await page.goto(root + "apps/planering/e2e/bana.html?mode=" + mode);
      await page.locator("#map-count").waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
    };
    const button = name => page.getByRole("button", {name, exact:true});
    const box = page.locator("dialog.strackval");
    const start = button("Lägg till sträcka");
    const pick = (name, value) => box.getByLabel(name, {exact:true}).selectOption(value);
    const sent = () => page.evaluate(() => window.sent);
    const shot = async name => {
      await box.locator(".strackval-innehall").evaluate(el => { el.scrollTop = 0; });
      assert.ok(await box.evaluate(el => [el, ...el.querySelectorAll("header, footer, .strackval-innehall")].every(e =>
        e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= window.innerHeight + 1)));
      if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,name+"-"+width+".png")});
    };
    if (width === 390) await page.clock.install();
    await go("reader");
    assert.equal(await start.count(), 0);
    for (const mode of width === 390 ? ["route","differentRoute","lateRoute","lostRoute","lateRouteOffline","lostRouteOffline","silentRoute","silentRouteOffline"] : ["route"]) {
      await go(mode);
      await start.press("Enter");
      await box.waitFor();
      await page.keyboard.press("Escape");
      await box.waitFor({state:"hidden"});
      assert.ok(await start.evaluate(el => el === document.activeElement));
      await start.press("Enter");
      await pick("Från", "Mly");
      assert.equal(await box.locator("select").last().locator('[value="Trp"]').count(),0);
      assert.ok(await box.locator("select").last().locator('[value="Mly"]').isDisabled());
      await pick("Till", "Sjö");
      await box.getByText(/finns redan/).waitFor();
      assert.ok(await button("Granska").isDisabled());
      await button("Lägg till mellanplats").press("Enter");
      await pick("Mellanplats 1","Öby");
      await button("Lägg till mellanplats").press("Enter");
      await pick("Mellanplats 2","Trp");
      await button("Flytta upp mellanplats 2").press("Enter");
      assert.equal(await box.getByLabel("Mellanplats 1",{exact:true}).inputValue(),"Trp");
      await button("Lägg till mellanplats").press("Enter");
      await button("Ta bort mellanplats 3").press("Enter");
      await shot("vagen");
      await button("Granska").press("Enter");
      const cards = box.locator(".granska-strackor > li");
      assert.deepEqual(await cards.locator("h3").allTextContents(), ["Mellby – Östby","Östby – Sjöhagen"]);
      assert.deepEqual(await cards.locator("ul li").allTextContents(), ["Mellby – Torp","Torp – Östby","Östby – Sjöhagen"]);
      await cards.first().getByRole("button",{name:"Dubbelspår"}).press("Enter");
      await button("Ändra väg").press("Enter");
      await button("Granska").press("Enter");
      assert.deepEqual(await cards.locator('[aria-pressed="true"]').allTextContents(), ["Dubbelspår","Enkelspår"]);
      await shot("granska");
      assert.ok(await box.locator(".granska-strackor").evaluate(el =>
        el.getBoundingClientRect().bottom <= el.closest("dialog").querySelector("footer").getBoundingClientRect().top));
      assert.deepEqual(await sent(), []);
      const silent = mode.startsWith("silentRoute");
      if (silent) await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000));
      await button("Spara i utkastet").evaluate(el => { el.click(); el.click(); });
      if (silent) {
        await page.keyboard.press("Escape");
        await page.clock.fastForward(14999);
        assert.ok(await button("Sparar …").isDisabled());
        assert.equal((await sent()).length, 1);
        await page.clock.fastForward(1);
        if (mode.endsWith("Offline")) {
          await button("Läser om …").waitFor();
          await page.clock.fastForward(14999);
          assert.ok(await button("Läser om …").isDisabled());
          await page.clock.fastForward(1);
        }
        await page.clock.resume();
      }
      await box.waitFor({state:"hidden"});
      assert.deepEqual(await sent(), [{meet:"grimslov", given:{
        revision:4, places:["Mly","Trp","Öby","Sjö"], tracks:["double","single"],
      }}]);
      if (mode === "differentRoute") assert.equal(await page.locator("#bana-review").count(), 1, "Never confirm a different second section");
      if (mode !== "route") {
        const notice = page.locator("#bana-review:focus");
        await notice.waitFor();
        const text = await notice.innerText();
        assert.match(text, mode.startsWith("late") ? /Ditt val sparades inte/ : /Sparningen kunde inte bekräftas/);
        assert.ok(await notice.evaluate(el => {
          const box = el.getBoundingClientRect();
          return box.top >= document.querySelector(".hubbhuvud").getBoundingClientRect().bottom && box.bottom <= window.innerHeight;
        }));
        await page.keyboard.press("Enter");
        assert.equal(await box.count(), 0, "Holding Enter never starts another edit");
        if (mode.endsWith("Offline")) {
          assert.match(text, /Ladda om/);
          assert.equal(await page.locator(".ny-stracka, #confirm-all, #choice select, #choice button").count(), 0);
          // Leaving the tab must not let a stale plan become editable again.
          const visit = tab => page.evaluate(name => {
            history.pushState(null,"","/planering/grimslov/" + name);
            dispatchEvent(new PopStateEvent("popstate"));
          }, tab);
          await visit("versioner");
          await page.locator(".versionssida").waitFor();
          assert.equal(await page.locator("#publish").count(), 0);
          await page.getByText(/Ladda om sidan/).first().waitFor();
          await visit("bana");
          await page.locator("#map-count").waitFor();
          assert.equal(await start.count(), 0);
          await page.getByText(/Ladda om sidan/).first().waitFor();
          assert.equal((await sent()).length, 1);
          continue;
        }
        assert.ok(await start.isVisible());
        const matches = notice.getByRole("button");
        if (mode === "lostRoute" || silent) {
          assert.match(text, /samma väg och spårval/);
          assert.deepEqual(await matches.allTextContents(), ["Mellby – Östby · Dubbelspår", "Östby – Sjöhagen · Enkelspår"]);
          if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"omlast-"+width+".png")});
          for (const [i, leg] of ["Mellby – Torp", "Östby – Sjöhagen"].entries()) {
            await page.locator("#bana-review button").nth(i).press("Enter");
            const detail = page.locator("#choice:focus");
            await detail.waitFor();
            assert.ok((await detail.innerText()).includes(leg));
            await page.keyboard.press("Enter");
            assert.equal((await sent()).length, 1);
          }
        } else {
          assert.doesNotMatch(text, /samma väg och spårval/);
          assert.equal(await matches.count(), 0);
        }
      }
      if (mode === "lateRoute") {
        await page.locator(".sidrubrik").getByText(/Nytt underlag/).waitFor();
        await page.getByText(/Utkastet har ändrats/).first().waitFor();
        assert.ok(await page.locator("#message").evaluate(el => el.getBoundingClientRect().bottom < window.innerHeight));
        assert.match(await page.locator("#map-count").innerText(), /^4 sträckor/);
      } else {
        await page.locator("#map-count").filter({hasText:"6 sträckor"}).waitFor();
        if (silent || mode === "lostRoute" || mode === "differentRoute") await page.getByText(/kunde inte bekräftas/).first().waitFor();
        else {
          await page.locator("#choice h2").waitFor();
          assert.match(await page.locator("#choice").innerText(), /Mellby – Torp/);
          if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"sparat-"+width+".png")});
        }
      }
      assert.equal((await sent()).length, 1);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
}
