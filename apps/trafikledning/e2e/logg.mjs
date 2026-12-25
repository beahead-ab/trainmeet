// Run from the repository root with CHROME_PATH set. Only the local API fixture is used.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodePDFRawStream, PDFDocument } from "pdf-lib";
import { example } from "./logg-exempel.mjs";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const events = Array.from({ length: 30 }, (_, i) => ({
  seq: 30 - i, meet_id: "test", version: i ? 1 : 2, game_day: 1, model_time: "14:32",
  ...(i === 1 ? { model_second: 4 } : i === 2 ? { model_second: 0 } : {}),
  wall_time: new Date(Date.UTC(2026, 11, 12, 16, 42, 59 - i)).toISOString(),
  place: i ? "mb" : "ob", train: i ? "a" : "b", kind: "clearance.reminded",
  data: i ? { count: 1, interval_seconds: 195, leg_at_event: {
    train_number: "41", departure: "Västby", from_place: "vb", arrival: "Mellby", to_place: "mb",
    section: "s1", label: "B", ends_here: false,
  } } : { count: 1, leg_at_event: {
    train_number: "116", departure: "Mellby", from_place: "mb", arrival: "Östby", to_place: "ob",
    section: "s2", ends_here: true,
  } }, actor: { kind: "system" },
}));
const refusal = { place: "mb", what: "Avgång", message: "Klarering saknas.", client_id: "box",
  model_time: "14:31", model_second: 52, wall_time: "2026-12-12T16:41:00Z" };

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  {
    // Both places have left the plan. One is recorded only on a refusal (#524).
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 320, height: 844 } });
    const old = events[1];
    const latest = { ...old, seq: 30, train: "b", data: { ...old.data, leg_at_event: {
      ...old.data.leg_at_event, train_number: "73", departure: "Västra",
    } } };
    const denied = { ...refusal, place: "hamn" };
    await page.route("**/api/drift/1/**", route => {
      const url = new URL(route.request().url());
      const number = url.searchParams.get("number");
      const json = url.pathname.endsWith("/refusals") ? [denied, refusal] :
        url.searchParams.get("place") === "hamn" ? [] :
        [latest, old].filter(row => !number || row.data.leg_at_event.train_number === number);
      return route.fulfill({ json, headers: { "X-TrainMeet-Run": "one" } });
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html");
    const train = page.getByRole("combobox", { name: "Tåg" });
    const station = page.getByRole("combobox", { name: "Driftplats" });
    await page.getByText("Visar 4 av 4").waitFor();
    assert.equal(await station.locator('option[value="hamn"]').count(), 1);
    await train.selectOption("41");
    await page.getByText("Visar 1 av 1").waitFor();
    assert.match(await page.locator("#log").innerText(), /Västby/);
    assert.equal(await station.locator('option[value="vb"]').innerText(), "Västra");
    await train.selectOption("");
    await page.getByText("Visar 4 av 4").waitFor();
    await station.selectOption("hamn");
    await page.getByText("Visar 1 av 1").waitFor();
    assert.match(await page.locator("#log").innerText(), /hamn/);
    await page.getByText("Exportera urvalet", { exact: true }).click();
    const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#export-json").click()]);
    assert.deepEqual(JSON.parse(await readFile(await file.path())), [denied]);
    await page.getByText("PDF per driftplats", { exact: true }).click();
    const [pdf] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Hämta PDF" }).click()]);
    assert.match((await PDFDocument.load(await readFile(await pdf.path()))).getTitle(), /hamn/);
    await page.close();
    console.log("Borttagna driftplatser, senaste belagda namn, JSON och PDF OK");
  }
  {
    // Drop contact while a read or a file is already on its way.
    const page = await browser.newPage({ locale: "sv-SE", viewport:{width:390,height:844}});
    page.setDefaultTimeout(5000);
    await page.clock.install({ time: new Date("2026-12-12T16:43:00Z") });
    await page.clock.pauseAt(new Date("2026-12-12T16:43:01Z"));
    let hold = false, denied = false, broken = false;
    const pending = [], files = [];
    let held;
    page.on("download", file => files.push(file.suggestedFilename()));
    await page.route("**/api/drift/1/**", async route => {
      const refused = route.request().url().includes("/refusals");
      if (broken && refused) return route.abort("connectionreset");
      const response = { json: refused ? [refusal] : events, headers:{"X-TrainMeet-Run":"one"} };
      if (denied && !refused) return route.fulfill({ status:403, json:{detail:"Åtkomst nekad."} });
      if (hold && !refused) {
        pending.push(() => route.fulfill(response));
        held();
      }
      else await route.fulfill(response);
    });
    const live = page.getByText("Live", {exact:true});
    const offline = page.getByText("Kontakt saknas", {exact:true});
    const save = page.getByRole("button",{name:"Hela träffen som CSV"});
    const start = () => new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Ingen väntande loggläsning")), 5000);
      held = () => { clearTimeout(deadline); resolve(); };
    });
    const release = async () => {
      const reply = page.waitForResponse(res => res.url().includes("/api/drift/1/log"));
      await pending.shift()();
      await (await reply).finished();
      await page.clock.runFor(250);
    };
    const tick = () => page.clock.runFor(5010);
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html");
    await live.waitFor();
    await page.getByText("CSV och JSON för hela träffen",{exact:true}).click();
    hold = true;
    await Promise.all([start(),tick()]);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await offline.waitFor();
    await release();
    assert.equal(await live.count(),0,"Svar från före avbrottet återställde Live");
    assert.equal(await page.locator("#log time").count(),13);
    assert.ok(await save.isDisabled());
    hold = false;
    await tick();
    await live.waitFor();
    // Losing just the connection to the hub need not fire a browser offline event.
    broken = true;
    await save.click();
    await page.locator(".log-panels [role=status]").waitFor({state:"detached"});
    assert.equal(await live.count(),0,"Live står kvar vid förlorad kontakt under filhämtning");
    await offline.waitFor();
    if (process.env.PROV_BILDER) {
      await page.evaluate(() => window.scrollTo(0,0));
      await page.screenshot({path:join(process.env.PROV_BILDER,"logg-avbrott.png")});
    }
    broken = false;
    await tick();
    await live.waitFor();
    hold = true;
    await Promise.all([start(),save.click()]);
    // Both periodic reads and file reads must time out, even with no offline event.
    await page.clock.runFor(10050);
    await offline.waitFor();
    assert.ok(await save.isDisabled());
    hold = false;
    while (pending.length) await release();
    assert.equal(await live.count(),0);
    assert.deepEqual(files,[]);
    await tick();
    await live.waitFor();
    await page.getByText("Exportera urvalet",{exact:true}).click();
    for (const button of [save,page.locator("#export-json")]) {
      hold = true;
      await Promise.all([start(),button.click()]);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await offline.waitFor();
      await release();
      assert.deepEqual(files,[],"Exporten måste avbrytas om kontakten bryts");
      hold = false;
      await tick();
      await live.waitFor();
    }
    // A previous poll must not put protected rows back after export has lost access.
    hold = true;
    await Promise.all([start(),tick()]);
    denied = true;
    await save.click();
    await page.getByText("Åtkomst nekad.",{exact:true}).waitFor();
    await release();
    assert.equal(await page.locator("#log time").count(),0,"Loggrader kvar efter nekad export");
    assert.equal(await live.count(),0);
    assert.deepEqual(files,[]);
    hold = denied = false;
    await tick();
    await live.waitFor();
    assert.equal(await page.locator("#log time").count(),13);
    await page.getByRole("combobox",{name:"Driftplats"}).selectOption("mb");
    await live.waitFor();
    await page.getByText("PDF per driftplats",{exact:true}).click();
    hold = true;
    await Promise.all([start(),page.getByRole("button",{name:"Hämta PDF"}).click()]);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await offline.waitFor();
    hold = false;
    await release();
    await tick();
    await live.waitFor();
    // Station export must remain usable after fresh contact.
    const file = page.waitForEvent("download");
    await page.getByRole("button",{name:"Hämta PDF"}).click();
    assert.match((await file).suggestedFilename(),/-mb\.pdf$/);
    assert.equal(files.length,1);
    console.log("Logg efter avbrott, export, nekad åtkomst, fördröjt svar och ny kontakt OK");
    await page.close();
  }
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 390 ? 844 : 1363 } });
    page.setDefaultTimeout(8000);
    const errors = [], files = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("download", (file) => files.push(file.suggestedFilename()));
    // Advance polling explicitly, so a scheduled read cannot consume a simulated change.
    await page.clock.install({ time: new Date("2026-12-12T16:43:00Z") });
    await page.clock.pauseAt(new Date("2026-12-12T16:43:01Z"));
    let run = "a", refusalRun = "a", empty = false, deny = false, revokeAfterRead = false, named = null;
    await page.route("**/api/drift/1/**", async (route) => {
      const url = new URL(route.request().url());
      const denied = url.pathname.endsWith("/refusals");
      if (deny && denied) return route.fulfill({ status: 403, json: { detail: "Åtkomst nekad." } });
      const number = url.searchParams.get("number");
      const json = denied ? [named ? { ...refusal, train_number: named } : refusal] : empty ? [] : events.filter((e) => !number || e.data.leg_at_event.train_number === number);
      const headers = { "X-TrainMeet-Run": denied ? refusalRun : run };
      if (denied && revokeAfterRead) deny = true;
      await route.fulfill({ json, headers });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const summary = (text) => page.getByText(text, { exact: true }).click();
    const download = async (name) => {
      const [file] = await Promise.all([page.waitForEvent("download"), button(name).click()]);
      return readFile(await file.path());
    };
    const live = () => page.getByText("Live", { exact: true }).waitFor();
    const tick = () => page.clock.runFor(5010);
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html");
    await live();
    await page.getByText("Visar 13 av 31").waitFor();
    const filter = page.getByRole("combobox", { name: "Tåg" });
    const stations = page.getByRole("combobox", { name: "Driftplats" });
    assert.deepEqual(await filter.locator("option").allTextContents(), ["Alla", "41", "116"]);
    assert.ok((await stations.locator("option").allTextContents()).includes("Västby"));
    assert.match(await page.locator("#log").innerText(), /3 min 15 s utan svar/);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "logg-" + width + ".png"), fullPage: true });
    await button("Visa fler").click();
    await page.getByText("Visar 26 av 31").waitFor();
    await filter.selectOption({ label: "116" });
    await page.getByText("Visar 1 av 1").waitFor();
    await page.getByText("Avvisade kommandon utan känt tåg visas när alla tåg är valda.").waitFor();
    // The hub knows which train a refused command was for (#372): it follows the train's filter.
    named = "116";
    await tick();
    await page.getByText("Visar 2 av 2").waitFor();
    const told = page.locator("#log tr").filter({ hasText: refusal.message }).locator("td");
    assert.deepEqual((await told.allTextContents()).slice(3, 5), ["116", "Avvisat"]);
    named = null;
    await tick();
    await page.getByText("Visar 1 av 1").waitFor();
    await filter.selectOption("");
    await page.getByRole("searchbox").fill(refusal.message);
    await page.getByText("Visar 1 av 1").waitFor();
    assert.equal(await told.nth(3).textContent(), "–");
    await page.getByRole("searchbox").fill("");
    await page.getByText("Visar 13 av 31").waitFor();
    await summary("PDF per driftplats");
    assert.ok(await button("Hämta PDF").isDisabled());
    await page.getByRole("combobox", { name: "Driftplats" }).selectOption("mb");
    await page.getByRole("combobox", { name: "Tåg" }).selectOption({ label: "41" });
    await page.getByRole("searchbox").fill("MELLBY påminnelse");
    await page.getByRole("button", { name: /^Klarering och/ }).click();
    await page.getByText("Visar 13 av 29").waitFor();
    await summary("Exportera urvalet");
    const filtered = JSON.parse(await download("Exportera JSON"));
    assert.deepEqual(filtered.map((row) => row.seq), events.slice(1).reverse().map((e) => e.seq));
    const csv = (await download("Exportera CSV")).toString();
    assert.ok(csv.includes("Mellby") && !csv.includes("Östby"));
    assert.match(csv, /;14:32;[\s\S]*;14:32:00;[\s\S]*;14:32:04;/);
    await summary("CSV och JSON för hela träffen");
    const whole = JSON.parse(await download("Hela träffen som JSON"));
    assert.deepEqual(whole, [refusal, ...events.slice().reverse()]);
    const allCsv = (await download("Hela träffen som CSV")).toString();
    assert.ok(allCsv.includes("Östby") && allCsv.includes(refusal.message));
    assert.ok(allCsv.includes(";14:31:52;") && allCsv.includes(";14:32:04;"));
    await summary("PDF per driftplats");
    const pdf = await PDFDocument.load(await download("Hämta PDF"));
    assert.match(pdf.getTitle(), /Mellby/);
    assert.ok(pdf.getPageCount() >= 1);
    // Read the printed field itself in the WinAnsi text streams of this station PDF.
    const printed = pdf.getPages().flatMap(p => {
      const streams = p.node.Contents();
      return Array.from({length:streams.size()}, (_, i) =>
        Buffer.from(decodePDFRawStream(streams.lookup(i)).decode()).toString("latin1"));
    }).join("");
    for (const stamp of ["14:31:52", "14:32:00", "14:32:04", "14:32 Dag"]) {
      assert.ok(printed.includes(Buffer.from(stamp).toString("hex").toUpperCase()), stamp);
    }

    // Revoked after reading the station but before the PDF can leave the browser.
    revokeAfterRead = true;
    await button("Hämta PDF").click();
    await page.getByText("Åtkomst nekad.", { exact: true }).waitFor();
    assert.equal(files.length, 5);
    await page.getByText("Kontakt saknas").waitFor();
    assert.equal(await page.locator("#log time").count(),0);
    assert.equal(await filter.inputValue(),"");
    assert.equal(await stations.inputValue(),"");
    assert.equal(await page.getByRole("searchbox").inputValue(),"");
    assert.deepEqual(await filter.locator("option").allTextContents(), ["Alla","116"]);
    revokeAfterRead = deny = false;
    await tick();
    await live();
    await summary("CSV och JSON för hela träffen");
    refusalRun = "b";
    await button("Hela träffen som CSV").click();
    await page.getByText(/Körningen har bytts eller kan inte verifieras/).waitFor();
    assert.equal(files.length, 5);
    assert.equal(await page.locator("#log time").count(),0);
    refusalRun = "a";
    await tick();
    await live();
    await filter.selectOption("41");
    await live();
    await summary("Exportera urvalet");
    // Both streams answer for the new run: the train's filter reads the refusals too (#372).
    refusalRun = run = "b";
    await button("Exportera JSON").click();
    await page.getByText(/Träffen har bytts/).waitFor();
    assert.equal(files.length, 5);
    await tick();
    await live();
    await page.getByRole("combobox", { name: "Tåg" }).selectOption("");
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: /^Allt/ }).click();
    await live();
    refusalRun = "a";
    await tick();
    await page.getByText("Kontakt saknas").waitFor();
    assert.equal(await page.locator("#log time").count(), 0);
    empty = true;
    refusalRun = run;
    await tick();
    await live();
    await page.getByText("Visar 1 av 1").waitFor();
    if (!await button("Exportera JSON").isVisible()) await summary("Exportera urvalet");
    assert.deepEqual(JSON.parse(await download("Exportera JSON")), [refusal]);
    assert.deepEqual(errors, []);
    console.log("Logg", width, "filter, export, återkallelse, byte och återhämtning OK");
    await page.close();
  }
  {
    // Both streams have to succeed before either position can advance.
    const page = await browser.newPage({ locale: "sv-SE" });
    page.setDefaultTimeout(7000);
    await page.clock.install({ time: new Date("2026-12-12T16:43:00Z") });
    await page.clock.pauseAt(new Date("2026-12-12T16:43:01Z"));
    let rows = events.slice(), refused = [refusal], run = "a", disconnect = false, deny = false;
    const requests = [];
    await page.route("**/api/drift/1/**", async route => {
      const url = new URL(route.request().url());
      const rejected = url.pathname.endsWith("/refusals");
      const cursor = url.searchParams.get("cursor");
      const number = url.searchParams.get("number");
      if (deny && !rejected) return route.fulfill({ status:403, json:{ detail:"Åtkomst nekad." } });
      if (disconnect && rejected) return route.abort("connectionreset");
      const prefix = run + "-" + (number || "all") + "-";
      const seq = cursor?.startsWith(prefix) ? Number(cursor.slice(prefix.length)) : 0;
      const marker = prefix + (rejected ? refused.length : rows[0].seq);
      const continued = rejected ? cursor === marker : !!seq;
      const json = rejected ? continued ? [] : refused :
        rows.filter(e => e.seq > seq && (!number || e.data.leg_at_event?.train_number === number));
      const headers = { "X-TrainMeet-Run":run, "X-TrainMeet-Cursor":marker };
      if (continued) headers["X-TrainMeet-After"] = cursor;
      requests.push({ rejected, cursor, size:Buffer.byteLength(JSON.stringify(json)) });
      await route.fulfill({ json, headers });
    });
    const count = total => page.getByText("Visar 13 av " + total, {exact:true}).waitFor();
    const tick = async () => {
      const response = page.waitForResponse(r => r.url().includes("/api/drift/1/log"));
      await page.clock.runFor(5010);
      return (await response).body();
    };
    const search = page.getByRole("searchbox");
    const trains = page.getByRole("combobox", { name: "Tåg" });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html");
    await count(31);
    assert.equal((await tick()).length, 2);
    assert.deepEqual(requests.slice(-2).map(r => r.size), [2,2]);
    const fresh = seq => ({...events[1], seq, model_second:seq, wall_time:"2026-12-12T16:43:" + seq + "Z"});
    rows.unshift(fresh(31));
    disconnect = true;
    await tick();
    await page.getByText("Kontakt saknas").waitFor();
    await count(31);
    rows.unshift(fresh(32));
    disconnect = false;
    assert.deepEqual(JSON.parse(await tick()).map(r => r.seq), [32,31]);
    await count(33);
    assert.deepEqual((await page.locator("#log td:first-child").allTextContents()).slice(0,2), ["14:32:32","14:32:31"]);
    refused = [{...refusal, message:"Stopp"}, refusal];
    await tick();
    await count(34);
    await trains.selectOption("41");
    await count(31);
    assert.equal(requests.at(-1).cursor, null);
    rows.unshift(fresh(33));
    const one = await tick();
    assert.deepEqual(JSON.parse(one).map(r => r.seq), [33]);
    await count(32);
    await search.fill("14:32:33");
    await page.getByText("Visar 1 av 1").waitFor();
    run = "b";
    rows = events.slice(0, 16);
    refused = [];
    await tick();
    await count(16);
    assert.equal(await search.inputValue(), "");
    assert.equal(await trains.inputValue(), "");
    await search.fill("Mellby");
    deny = true;
    await tick();
    await page.getByText("Kontakt saknas").waitFor();
    assert.equal(await search.inputValue(), "");
    assert.equal(await page.locator("#log time").count(), 0);
    assert.deepEqual(await trains.locator("option").allTextContents(), ["Alla","116"]);
    deny = false;
    await tick();
    await count(16);
    assert.ok(requests.slice(-2).every(r => r.cursor === null));
    console.log("Logg, två tomma svar på 2 byte, tappad kontakt, återanslutning, avvisat, filter, ny körning och indragen roll OK");
    await page.close();
  }
  for (const width of [1440,390,320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport:{width,height:width===1440?1000:844}});
    page.setDefaultTimeout(7500);
    await page.clock.install({ time:new Date("2026-12-12T16:43:00Z") });
    await page.clock.pauseAt(new Date("2026-12-12T16:43:01Z"));
    const old = {key:"a",meet_id:"old",name:"Höstträffen",version:3,started:"2026-12-11T12:15:00Z"};
    const past = {run:old,context:{meet_id:"old",version:3,game_day:1,name:old.name,jump:{seq:29},
      places:[{place:"mb",name:"Alvik"},{place:"vb",name:"Udden"}],
      legs:[{train:"a",train_number:"73"}]},
      events:events.slice(1).map((e,i)=>({...e,meet_id:"old",version:3,kind:i?"train.arrived":"clock.jump",
        data:i?{leg_at_event:{...e.data.leg_at_event,train_number:"73",departure:"Udden",arrival:"Alvik"}}:{seconds:125}})),
      refusals:[{...refusal,message:"Stopp i Alvik."}]};
    let revoked=false, blocked=false;
    const wrong=[],downloads=[];
    page.on("download",f=>downloads.push(f.suggestedFilename()));
    page.on("pageerror",e=>wrong.push(e.message));
    await page.route("**/api/**",route=>{
      const req=route.request(), url = new URL(req.url());
      if(req.method()!=="GET" || !["/api/drift/1/archives","/api/drift/1/archives/a"].includes(url.pathname)){
        wrong.push(req.method()+" "+url.pathname);
        return route.abort();
      }
      if(url.pathname.endsWith("/archives")) return route.fulfill({json:revoked?[]:[old]});
      if(blocked) return route.fulfill({status:404,json:{detail:"Behörighet saknas."}});
      return route.fulfill({json:url.searchParams.has("number")?{...past,refusals:[]}:past});
    });
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html?archive=1");
    const choose = page.getByRole("combobox",{name:"Körning"});
    await choose.selectOption("a");
    await page.getByText("Visar 13 av 30").waitFor();
    assert.equal(await page.getByRole("button",{name:"Ångra"}).count(),0);
    assert.equal(await page.getByText("Live",{exact:true}).count(),0);
    assert.doesNotMatch(await page.locator("body").innerText(),/Mellby|Östby|116|Grimslöv/);
    assert.match(await page.locator("body").innerText(),/Höstträffen · version 3/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    if(process.env.PROV_BILDER)await page.screenshot({path:join(process.env.PROV_BILDER,"arkiv-"+width+".png")});
    const download = async name=>{
      const [d] = await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name,exact:true}).click()]);
      return readFile(await d.path());
    };
    await page.getByText("CSV och JSON för hela träffen",{exact:true}).click();
    assert.deepEqual(JSON.parse(await download("Hela träffen som JSON")), [past.refusals[0],...past.events.slice().reverse()]);
    await page.getByRole("combobox",{name:"Driftplats"}).selectOption("mb");
    await page.getByText("Visar 13 av 30").waitFor();
    await page.getByRole("combobox",{name:"Tåg"}).selectOption("73");
    // The older response even includes a clock jump with the same train id.
    // Only the 28 arrivals have a recorded number.
    await page.getByText("Visar 13 av 28").waitFor();
    await page.getByRole("searchbox").fill("okänd station");
    await page.getByText("Visar 0 av 0").waitFor();
    await page.getByRole("searchbox").fill("Udden");
    await page.getByText("Visar 13 av 28").waitFor();
    await page.getByText("Exportera urvalet",{exact:true}).click();
    const csv=(await download("Exportera CSV")).toString();
    assert.match(csv,/Alvik/);
    assert.doesNotMatch(csv,/Grimslöv|Mellby|116|Stopp i Alvik/);
    assert.deepEqual(JSON.parse(await download("Exportera JSON")),past.events.slice(1).reverse());
    await page.getByText("PDF per driftplats",{exact:true}).click();
    assert.match((await PDFDocument.load(await download("Hämta PDF"))).getTitle(),/Alvik/);
    // Permission lost at download, before the next list refresh.
    blocked=true;
    await page.getByRole("button",{name:"Hämta PDF"}).click();
    await page.getByRole("alert").waitFor();
    assert.equal(downloads.length,4);
    assert.equal(await page.locator("#log").count(),0);
    blocked=false;
    await choose.selectOption("a");
    await page.getByText("Visar 13 av 30").waitFor();
    revoked=true;
    await page.clock.runFor(5010);
    await page.getByRole("alert").waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(),/Alvik|Höstträffen|Udden/);
    assert.deepEqual(wrong,[]);
    await page.close();
    console.log("Arkiv",width,"bara rätt körning, hela loggen, urval, PDF, återkallelse och borttagning OK");
  }
  for (const width of [1920, 1366, 390]) {
    const page = await browser.newPage({ locale: "sv-SE", timezoneId:"Europe/Stockholm", viewport:{width, height:width === 1920 ? 1363 : 844} });
    page.setDefaultTimeout(6000);
    const sample = example();
    const url = server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html";
    await page.route("**/api/drift/1/**", route => route.fulfill({
      json: route.request().url().includes("/refusals") ? sample.refusals : sample.events,
      headers: { "X-TrainMeet-Run": "example" },
    }));
    const counts = async numbers => {
      const counters = page.locator('[aria-label="Händelseslag"] .antal');
      await page.getByText("Live", {exact:true}).waitFor();
      assert.deepEqual((await counters.allTextContents()).map(Number), numbers);
    };
    const totals = [1087,412,598,6,14,43,5,9];
    await page.goto(url);
    await counts(totals);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const cells = page.locator("#log td:first-child");
    assert.deepEqual(await cells.allTextContents(), sample.times);
    if (width === 1920) {
      const time = await cells.first().boundingBox();
      const detail = await page.locator("#log td:nth-child(6)").first().boundingBox();
      assert.ok(time.width <= 120 && detail.width > 550);
    }
    assert.deepEqual((await page.locator("#log time").allTextContents()).slice(0,2), ["17:42:11","17:42:10"]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok(await cells.evaluateAll(items => items.every(td => {
      const range = document.createRange();
      range.selectNodeContents(td);
      return range.getClientRects().length === 1 && td.scrollWidth <= td.clientWidth;
    })));
    if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER, "sekunder-"+width+".png")});
    await page.getByRole("button", {name:"Visa fler"}).click();
    assert.equal(await cells.count(), 26);
    await counts(totals);
    await page.reload();
    await counts(totals);
    await page.getByRole("searchbox").fill("14:32:04");
    await counts([1,1,0,0,0,0,0,0]);
    await page.getByRole("searchbox").fill("");
    await counts(totals);
    sample.events.unshift({ ...sample.events[0], seq:1079, model_second:8, wall_time:"2026-12-12T16:42:12Z" });
    await page.getByText("14:32:08", {exact:true}).waitFor({timeout:12000});
    await counts([1088,413,598,6,14,43,5,9]);
    console.log("Logg", width, "13 tider, 1 087 rader, Visa fler, omläsning, fritext och nästa händelse OK");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
