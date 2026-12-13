// One real browser tab. A delayed key response, a new assignment, and an older picture.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, root: "apps/tmbox-webb", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const [width, rows, cols] of [[320, 2, 16], [390, 4, 20]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => sessionStorage.setItem("trainmeet-tmbox", JSON.stringify({
      client_id: "box1", session_key: "test", name: "Webbox",
    })));
    const lines = (first, last) => [first, ...Array(rows - 2).fill(""), last].map(line => line.padEnd(cols));
    const frame = (place, station, code, rev) => ({
      device_id: "box1", station, station_code: code, revision: 3, view_revision: rev, view_token: "v" + rev,
      lines: lines(station, code + " C/D"), status: "Översikt", requests: { count: 0 },
      attention: { epoch: "e", seq: 1, kind: null }, keys: { D: { label: "Nästa driftplats", acts: false } },
      entry: { context: "e:box1:" + place + ":" + rev, lines: lines("TÅG: _____", code + " #Sök"), labels: {} },
    });
    const first = frame("nby", "Norrby", "Nby", 1);
    const second = frame("asn", "Åsen", "Ån", 2);
    let current = first;
    const sent = [];
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    await page.route("**/api/**", async route => {
      const req = route.request();
      if (req.url().endsWith("/frame")) return route.fulfill({ json: current });
      if (req.url().endsWith("/events")) return route.fulfill({
        contentType: "text/event-stream", body: "event: frame\ndata: " + JSON.stringify(current) + "\n\n",
      });
      if (req.url().endsWith("/keys")) {
        sent.push(req.postDataJSON());
        await wait;
        return route.fulfill({ json: { status: "rejected", frame: first } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Webbox · Norrby").waitFor();
    const lcd = page.locator("#lcd");
    const outbound = page.waitForRequest(r => r.url().endsWith("/keys"));
    await page.keyboard.press("D");
    await outbound;
    await page.keyboard.type("101");
    assert.match(await lcd.getAttribute("aria-label"), /101__/);
    current = second;
    await page.getByText("Webbox · Åsen").waitFor();
    assert.doesNotMatch(await lcd.getAttribute("aria-label"), /101__/);
    await page.keyboard.press("Enter");
    const delayed = page.waitForResponse(r => r.url().endsWith("/keys"));
    release();
    await (await delayed).finished();
    await page.waitForTimeout(100);
    assert.deepEqual(sent.map(s => s.key), ["D"]);
    assert.equal(await page.locator("#box-name").innerText(), "Webbox · Åsen");
    await page.keyboard.type("701");
    await page.waitForResponse(r => r.url().endsWith("/events"));
    assert.match(await lcd.getAttribute("aria-label"), /701__/);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("#lcd").getAttribute("aria-label").includes("701__"));
    await page.waitForLoadState("networkidle");
    assert.equal(sent[1].entry_context, second.entry.context);
    assert.equal(sent[1].train_number, "701");
    console.log(width, "Ny plats, sökning, gammal bild, nytt tågnummer OK");
    // Same picture while two drivers exchange the duty. The stamp changes
    // with the meet's history even if nothing on this box has changed.
    const show = async next => {
      current = next;
      const event = await page.waitForResponse(r => r.url().endsWith("/events"));
      await event.finished();
      await page.waitForTimeout(70);
    };
    const incoming = {
      ...second, revision: 12, view_token: "12", lines: lines("Nby>101", "#In B:Sp"),
      keys: { "#": {label:"Rapportera ankomst", acts:true} },
    };
    const press = async () => {
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
    };
    await show(incoming);
    await press();
    assert.equal(sent.length, 2, "Ny bild ska vara låst");
    await show({...incoming, revision: 15, view_token: "15"});
    await press();
    assert.equal(sent.length, 3, "Byte av förare ska inte spärra en oförändrad bild");
    assert.equal(sent[2].view_token, "15");
    await show({...incoming, revision: 16, view_token:"16", lines:lines("Nby>201","#In B:Sp")});
    await press();
    assert.equal(sent.length, 3, "Ett nytt tåg ska alltid ha spärr");
    await page.waitForTimeout(520);
    await press();
    assert.equal(sent.length, 4);
    assert.equal(sent[3].view_token, "16");
    console.log(width, "Oförändrad bild, nytt tåg och ny stämpel OK");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
