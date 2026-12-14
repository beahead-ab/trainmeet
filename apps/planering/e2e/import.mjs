import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1200 } });
    page.setDefaultTimeout(4500);
    page.on("pageerror", console.error);
    await page.goto(server.resolvedUrls.local[0] + "apps/planering/e2e/import.html");
    await page.locator("#add-source").click();
    const choose = async name => {
      await page.locator("#file").setInputFiles({name,mimeType:name.endsWith(".json")?"application/json":"image/png",buffer:Buffer.from("test")});
      await page.waitForFunction(n => window.ready(n), name);
    };
    const reply = (name,action) => page.evaluate(([n,a]) => window.finish(n,a),[name,action]);
    const old = "gammal.json", current = "grimslov-2027.json";
    await choose(old);
    await choose(current);
    assert.equal(await page.locator("#files .kalla").innerText(), "FIL");
    assert.doesNotMatch(await page.locator("#files").innerText(), /Tellurians plan/);
    await reply(current);
    await page.locator("#changes").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const shot = async label => {
      if(process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,label+"-"+width+".png")});
    };
    await shot("import");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    await reply(old);
    await settle();
    const files = page.locator("#files b");
    assert.equal(await page.locator("#files .kalla").innerText(), "JSON");
    assert.equal(await files.textContent(), current);
    await choose(old);
    await choose(current);
    await reply(current);
    await page.locator("#changes").waitFor();
    await reply(old, "error");
    await settle();
    assert.equal(await files.textContent(), current);
    assert.equal(await page.locator("#drawer-problem").count(), 0);
    await page.locator("#apply").click();
    await page.waitForFunction(() => window.applied);
    assert.equal(await page.evaluate(() => window.applied), current);
    assert.deepEqual(await page.evaluate(() => window.review), { revision: 3, fingerprint: "a".repeat(64) });
    assert.ok(await page.locator("#file").isDisabled());
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#drawer").isVisible());
    await page.evaluate(() => window.failApply());
    await page.locator("#drawer-problem").waitFor();
    // A replaced comparison must be read again even when its filename is unchanged.
    await page.locator("#apply").click();
    await page.waitForFunction(() => window.applyCount === 2);
    await page.evaluate(() => window.failApply(409));
    await page.locator("#drawer-problem").filter({ hasText: "väntar inte längre" }).waitFor();
    assert.ok(await page.locator("#apply").isDisabled());
    assert.equal(await page.locator("#preview").count(), 0);
    for (const [mode, label, by] of [
      ["ai", "TrainMeets AI", "trainmeet"],
      ["local", "Egen AI på hubben", "own"],
      ["account", "Egen AI på kontot", "trainmeet"],
      ["saved", "Sparad avskrift", "own"],
    ]) {
      const file = "banan.png";
      await choose(file);
      await reply(file, mode);
      if (by === "trainmeet") await page.locator('[value="trainmeet"]').check();
      if (mode === "ai") {
        assert.match(await page.locator("#trainmeet-ai").innerText(), /utanför EU.*144 tokens/);
        await shot("ai");
      }
      await page.locator("#transcribe-picture").click();
      assert.equal(await page.evaluate(() => window.lastRequest.quoteFor), "picture");
      assert.equal(await page.evaluate(() => window.lastRequest.kind), undefined);
      await reply(file, mode);
      if (by === "trainmeet") await page.locator('[value="trainmeet"]').check();
      if (mode === "ai") assert.match(await page.locator("#ai-count").innerText(), /1 sida att skriva av · 12 tokens/);
      await page.locator("#transcribe-picture").click();
      assert.equal(await page.evaluate(() => window.lastRequest.quote), "picture-"+mode);
      assert.ok(await page.locator("#file").isDisabled());
      if (mode === "account") {
        await reply(file, "ai");
        await page.locator("#drawer-problem").waitFor();
        assert.ok(await page.locator("#transcribe-picture").isDisabled());
        await page.locator('[value="trainmeet"]').check();
        await page.locator("#transcribe-picture").click();
        await reply(file, "account");
        await page.locator("#trainmeet-ai").filter({hasText:"kontomodell"}).waitFor();
        await page.locator('[value="trainmeet"]').check();
        await page.locator("#transcribe-picture").click();
      }
      await reply(file);
      await page.locator("#changes").waitFor();
      assert.equal(await page.evaluate(() => window.chosen), by);
      assert.equal(await page.locator("#preview .kostnad b").innerText(), label);
    }
    const pdf = "omtag.pdf";
    await choose(pdf);
    await reply(pdf, "saved");
    assert.equal(await page.locator("#files .kalla").innerText(), "FIL");
    assert.match(await page.locator("#ai-pages").innerText(), /Inget skickas till AI:n/);
    await page.locator("#rewrite-page").selectOption("7");
    await page.locator("#rewrite-price").click();
    assert.deepEqual(await page.evaluate(() => window.lastRequest.rewrite), [7]);
    assert.equal(await page.evaluate(() => window.lastRequest.kind), undefined);
    await reply(pdf, "ai");
    assert.match(await page.locator("#ai-count").innerText(), /12 tokens.*11 redan avskrivna/);
    assert.ok(await page.locator("#transcribe").isDisabled());
    await page.locator("#keep-transcript").click();
    await reply(pdf, "saved");
    await choose(pdf);
    await reply(pdf, "expired");
    assert.ok(await page.locator("#transcribe").isDisabled());
    assert.match(await page.locator("#ai-pages [role=alert]").innerText(), /Inget mer har dragits/);
    await page.locator("#rewrite-price").click();
    assert.deepEqual(await page.evaluate(() => window.lastRequest.rewrite), [2, 4]);
    await reply(pdf, "ai");
    assert.match(await page.locator("#ai-count").innerText(), /24 tokens/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('[value="trainmeet"]').check();
    await page.locator("#transcribe").click();
    assert.deepEqual(await page.evaluate(() => window.lastRequest.rewrite), [2, 4]);
    await reply(pdf);
    await page.locator("#changes").waitFor();
    await choose(old);
    await page.keyboard.press("Escape");
    await page.locator("#drawer").waitFor({state:"detached"});
    await page.locator("#add-source").click();
    await reply(old, "error");
    await settle();
    assert.equal(await page.locator("#drawer-problem").count(), 0);
    assert.ok(await page.locator("#apply").isDisabled());
    // A paid attempt was underway during an edit. Refresh only the draft.
    await choose(pdf);
    await reply(pdf, "ai");
    await page.locator('[value="trainmeet"]').check();
    await page.locator("#transcribe").click();
    await page.waitForFunction(n => window.ready(n), pdf);
    const reads = await page.evaluate(() => window.readCount);
    assert.equal(await page.evaluate(() => window.lastRequest.by), "trainmeet");
    await reply(pdf, "conflict");
    await page.locator("#source-review").filter({ hasText: "Granska revision 4" }).waitFor();
    await page.locator("#add-source:focus").waitFor();
    assert.ok(await page.locator("#drawer").count() === 0);
    await page.keyboard.press("Enter");
    await page.locator("#drawer").waitFor();
    assert.ok(await page.locator("#apply").isDisabled());
    assert.equal(await page.locator("#ai-pages").count(), 0);
    assert.equal(await page.evaluate(() => window.readCount), reads);
    assert.equal(await page.evaluate(() => window.applyCount), 2);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
