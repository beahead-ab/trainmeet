// #69, #314. Use the same published plan again, before the first departure.
// Two browser tabs share a hub. Follow the three choices through to the running version.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function versionChange({ nu, planning, get, path, api, trip, pkg, snap, stage }) {
  const now = () => get(api + "/now");
  const writing = (page, endpoint) =>
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint);
  const send = async (selector, endpoint) => {
    const [response] = await Promise.all([writing(nu, api + endpoint), nu.locator(selector).click()]);
    assert.ok(response.ok(), endpoint + " " + response.status());
  };
  const publish = async () => {
    const [response] = await Promise.all([writing(planning, path + "/versions"), planning.locator("#publish:enabled").click()]);
    return response;
  };
  const other = pkg.trains.find((t) => t.number === "7123" && t.days.includes("fri"));
  const text = "Invänta besked i Rotebro";
  await nu.goto("/drift");
  const initial = await now();
  assert.equal(initial.version, 1);
  assert.equal(initial.clock.time, "05:00");
  assert.equal(initial.clock.running, false);
  assert.deepEqual(initial.changes, []);
  await nu.getByRole("button", { name: /^Ändringar/ }).first().click();
  const begin = async (name) => {
    await nu.locator("#new-change").click();
    await nu.getByRole("button", { name }).first().click();
  };
  stage("Ställ in 7123");
  await begin(/^Ställ in tåg/);
  await nu.locator("#change-train").selectOption(other.id);
  // #748. The POST can finish before Nu sees the cancellation. If we
  // intercept its package, the form for the next change disappears.
  const isPackage = request => new URL(request.url()).pathname === api + "/package";
  const [cancelled] = await Promise.all([
    nu.waitForResponse(isPackage),
    send("#make-change", "/changes"),
  ]);
  assert.ok(cancelled.ok());
  await nu.locator("#change-list").getByText("Inställt tåg 7123", { exact: true }).waitFor();
  const afterCancel = await now();
  assert.deepEqual(afterCancel.changes.map(item => item.change.kind), ["cancel"]);
  assert.equal(await cancelled.headerValue("X-TrainMeet-Revision"), afterCancel.switch_revision);

  stage("Extratåg 90123 med fördröjt paket");
  await begin(/^Extratåg/);
  await nu.locator("#change-number").fill("90123");
  await nu.locator("#change-copy").selectOption(trip.id);
  await nu.locator("#change-departure").fill("18:20");
  // #722. The new package can be slower than the change. The dispatcher
  // must already see the template's number, even before the next package.
  const packageRoute = "**" + api + "/package";
  const { promise: waiting, resolve: release } = Promise.withResolvers();
  await nu.route(packageRoute, async (route) => {
    await waiting;
    await route.continue();
  });
  let held;
  try {
    [held] = await Promise.all([nu.waitForRequest(isPackage), send("#make-change", "/changes")]);
    const extra = nu.locator("#change-list li").filter({ hasText: "90123" });
    await extra.waitFor();
    assert.match(await extra.innerText(), /Extratåg 90123, kopia av 4103/);
  } finally {
    release();
    // This page was opened for the version exercise. Finish its interception
    // even if an assertion failed before the response.
    await nu.unrouteAll({ behavior: "wait" });
  }
  const reply = await held.response();
  assert.ok(reply?.ok());
  const afterCopy = await now();
  assert.notEqual(afterCopy.switch_revision, afterCancel.switch_revision);
  assert.equal(await reply.headerValue("X-TrainMeet-Revision"), afterCopy.switch_revision);
  stage("Anmärkning och förslag");
  await begin(/^Anmärkning/);
  await nu.locator("#change-train").selectOption(trip.id);
  await nu.locator("#change-text").fill(text);
  await send("#make-change", "/changes");
  const changes = async () =>
    (await now()).changes.map(({ change, status }) => [change.kind, change.number ?? change.train, status]);
  assert.deepEqual(await changes(), [
    ["cancel", other.id, "applied"],
    ["extra", "90123", "applied"],
    ["note", trip.id, "applied"],
  ]);

  await planning.bringToFront();
  await planning.reload();
  const count = planning.locator("#proposal-count");
  await count.filter({ hasText: "3 väntar" }).waitFor();
  assert.match(await planning.locator("#proposals").innerText(), /Extratåg 90123, kopia av 4103/);
  // Waiting proposals alone must not create another version.
  stage("Ta med förslag i version 2");
  const comparison = planning.locator(".jamforelse");
  await comparison.locator("dl").waitFor();
  assert.deepEqual(await comparison.locator("dd").allTextContents(), Array(6).fill("0"));
  const message = "Tåg 4103 inväntar besked i Rotebro. Extratåget ligger kvar i Drift.";
  const note = planning.getByLabel("Vad har ändrats?");
  await note.fill("Enbart en text skapar ingen ny version.");
  const same = await publish();
  assert.equal(same.status(), 409);
  assert.match((await same.json()).detail, /detsamma som version 1/);
  assert.equal((await get(path + "/versions")).length, 1);
  const remark = planning.locator("#proposals li").filter({ hasText: text });
  // After the 409 Planering checks the draft again before enabling actions.
  const take = remark.locator("button:enabled").filter({ hasText: /Ta med/ });
  await take.waitFor();
  const [taken] = await Promise.all([
    planning.waitForResponse((response) => {
      const target = new URL(response.url()).pathname;
      return target.startsWith(path + "/proposals/") && target.endsWith("/take");
    }),
    take.press("Enter"),
  ]);
  assert.ok(taken.ok());
  await count.filter({ hasText: "2 väntar" }).waitFor();
  await comparison.getByText("4103", { exact: true }).waitFor();
  assert.doesNotMatch(await comparison.innerText(), /90123|7123/);
  assert.equal(await note.inputValue(), "", "A message never crosses draft revisions");
  await note.fill(message);
  await snap(planning, "utkast");
  const published = await publish();
  const receipt = (await published.json()).publication;
  assert.equal(receipt.change_note, message);
  assert.equal(receipt.author, "Administratör");
  assert.ok(published.ok());
  const next = planning.locator("#versions tr").filter({ hasText: "Version 2" });
  await next.waitFor();
  assert.equal(await note.inputValue(), "", "New publication starts empty");
  await next.locator(".utgivare").filter({ hasText: "Administratör" }).waitFor();
  assert.deepEqual(await next.locator(".utgivare").allTextContents(), ["AvAdministratör", "Var" + receipt.hub_name]);
  await next.locator("summary").click();
  assert.equal(await next.locator(".versionshistorik p").innerText(), message);
  await next.locator("summary").click();
  const second = await get(path + "/versions/2");
  assert.equal(second.trains.find((t) => t.id === trip.id).note, text);
  assert.deepEqual(second.trains.find((t) => t.id === other.id), other);
  assert.ok(!second.trains.some((t) => t.number === "90123"));

  await nu.bringToFront();
  stage("Byt till version 2");
  assert.equal(await nu.locator("#switch .versionsmeddelande").innerText(), message);
  await nu.locator("#switch-open").click();
  const switching = nu.locator("#switch-changes");
  const included = switching.locator("li").filter({ hasText: text });
  await included.getByText(/Med i version 2/).waitFor();
  assert.equal(await included.getByRole("button").count(), 0);
  const keep = switching.locator("li").filter({ hasText: "90123" });
  assert.match(await keep.innerText(), /Extratåg 90123, kopia av 4103/);
  const drop = switching.locator("li").filter({ hasText: other.number });
  const kept = (row) => row.getByRole("button", { name: "Behåll" }).getAttribute("aria-pressed");
  assert.equal(await kept(keep), "true");
  assert.equal(await kept(drop), "true");
  await drop.getByRole("button", { name: "Släpp" }).click();
  assert.equal(await kept(keep), "true");
  assert.equal(await kept(drop), "false");
  await nu.locator("#switch-go:enabled").waitFor();
  await switching.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await snap(nu, "tre-val");
  await send("#switch-go", "/switch");
  await nu.getByText("v2 körs", { exact: true }).first().waitFor();
  assert.equal((await now()).version, 2);
  await nu.locator("#running-note").waitFor();
  assert.equal(await nu.locator("#nu-sida .versionsmeddelande").innerText(), message);
  await nu.locator("#running-note").evaluate(el => el.scrollIntoView({ block: "center" }));
  await snap(nu, "versionsnotis");
  assert.deepEqual(await changes(), [
    ["cancel", other.id, "dropped"],
    ["extra", "90123", "applied"],
    ["note", trip.id, "dropped"],
  ]);

  stage("Tidshopp och Ångra");
  await nu.locator("#jump-time").fill("16:55");
  await nu.locator("#jump").filter({ hasText: "16:55" }).waitFor();
  await send("#jump", "/clock");
  assert.equal((await now()).clock.time, "16:55");
  await nu.locator("#jump-undo").filter({ hasText: "16:55" }).waitFor();
  await send("#undo-jump", "/clock");
  assert.equal((await now()).clock.time, initial.clock.time);

  await planning.bringToFront();
  await planning.reload();
  await next.waitFor();
  await planning.locator(".versionsnummer h3").filter({ hasText: "v2 som körs" }).waitFor();
  await comparison.locator("dl").waitFor();
  assert.deepEqual(await comparison.locator("dd").allTextContents(), Array(6).fill("0"));
  stage("Dra tillbaka version 2");
  await next.getByRole("button", { name: /Dra tillbaka/ }).click();
  await planning.locator("#withdraw-confirm").click();
  await next.getByText(/^Tillbakadragen/).waitFor();
  await nu.bringToFront();
  await nu.locator("#withdrawn").waitFor();
  const live = await now();
  assert.equal(live.version, 2);
  assert.equal(live.withdrawn, true);
  assert.equal(live.run_key, initial.run_key);
  assert.deepEqual(await get(path + "/versions/1"), pkg);
  await nu.locator("#clock:not(.avbrott)").waitFor();
  await snap(nu, "tillbakadragen");
  // TRAFIK-06 and TRAFIK-20. Change a game number, without rewriting either plan.
  const place = trip.calls[1].place;
  const phone = async () => (await get(api + "/phones")).find((item) => item.place === place).phone;
  const number = (await phone()) === "317" ? "318" : "317";
  await planning.close();
  stage("Byt leknummer och läs om");
  await nu.locator("#gear").click();
  const input = nu.locator("#phone-" + place);
  await input.fill(number);
  await send("#phone-save", "/phones");
  await nu.locator("#phone-state").filter({ hasText: "Inget ändrat" }).waitFor();
  await nu.reload();
  await input.waitFor();
  assert.equal(await input.inputValue(), number);
  assert.equal(await phone(), number);
  assert.deepEqual(await get(path + "/versions/2"), second);

  stage("Läs och exportera Logg");
  await nu.locator("a[href='/drift/logg']:visible").first().click();
  await nu.locator("#log-train option").filter({ hasText: /^7123$/ }).waitFor({ state: "attached" });
  const phoneRow = nu.locator("#log tr").filter({ hasText: "Telefonnumret " + number });
  await phoneRow.getByText("Rotebro", { exact: true }).waitFor();
  await nu.locator("#clock:not(.avbrott)").filter({ hasText: "05:00" }).waitFor();
  await nu.getByText("CSV och JSON för hela träffen", { exact: true }).click();
  const download = async (format, selection = false) => {
    const name = (selection ? "Exportera " : "Hela träffen som ") + format;
    const button = nu.getByRole("button", { name, exact: true });
    await button.waitFor();
    const [file] = await Promise.all([
      nu.waitForEvent("download"),
      button.click(),
    ]);
    return readFile(await file.path(), "utf8");
  };
  const journal = JSON.parse(await download("JSON"));
  const events = (kind) => journal.filter((event) => event.kind === kind);
  const made = events("change.made");
  assert.equal(made.length, 3);
  const extraEvent = made.find((event) => event.data.change.kind === "extra");
  assert.equal(extraEvent.data.copied_number, "4103");
  assert.equal(extraEvent.data.change.number, "90123");
  assert.equal(events("version.switched").length, 1);
  assert.equal(events("clock.jump").length, 1);
  assert.equal(events("clock.jump_undone").length, 1);
  const changed = events("place.phone");
  assert.equal(changed.length, 1);
  assert.equal(changed[0].place, place);
  assert.equal(changed[0].data.phone, number);
  // Three completed transitions have a pair of internal markers each (DRIFT-47).
  const recorded = (await get(api + "/log")).reverse();
  assert.equal(recorded.filter((event) => event.kind.startsWith("transition.")).length, 6);
  assert.deepEqual(journal, recorded.filter((event) => !event.kind.startsWith("transition.")));
  assert.equal(await nu.locator("#log tr").count(), journal.length);
  const csv = await download("CSV");
  for (const word of ["Rotebro", "Telefonnumret " + number, "Extratåg 90123, kopia av 4103", "7123", text]) {
    assert.ok(csv.includes(word), "Saknas i CSV: " + word);
  }
  for (const [label, expected] of [[text, "4103"], ["Inställt tåg 7123", "7123"], ["Extratåg 90123", "90123"]]) {
    const row = nu.locator("#log tr").filter({ hasText: label });
    const cell = row.locator("td").nth(3);
    assert.equal(await cell.innerText(), expected);
    assert.equal(await cell.evaluate((td) => {
      const digits = document.createRange();
      digits.selectNodeContents(td);
      return digits.getClientRects().length;
    }), 1, "Tågnumret ska få plats på en rad");
  }
  assert.equal((await now()).run_key, initial.run_key);
  await nu.getByText("CSV och JSON för hela träffen", { exact: true }).click();
  await nu.locator("#log-heading").evaluate((h) => h.scrollIntoView({ block: "center" }));
  await snap(nu, "spelnummer");
  // A text search also finds the template in the description of the copy.
  // Choosing a train number, below, only finds that train's own changes.
  const search = nu.getByRole("searchbox", { name: "Sök i loggen" });
  stage("Filtrera på tåg och exportera urval");
  await search.fill("4103");
  await nu.getByText("Visar 2 av 2", { exact: true }).waitFor();
  assert.deepEqual(await nu.locator("#log tr td:nth-child(4)").allTextContents(), ["4103", "90123"]);
  const selection = async (rows, numbers) => {
    await nu.getByText("Exportera urvalet", { exact: true }).click();
    assert.deepEqual(JSON.parse(await download("JSON", true)), rows);
    const file = await download("CSV", true);
    // No quoted separators in this exercise.
    const lines = file.trim().split(/\r?\n/).slice(1).map((line) => line.split(";"));
    assert.deepEqual(lines.map((line) => line[4]), numbers);
    assert.deepEqual(lines.map((line) => Number(line[0])), rows.map((row) => row.seq));
  };
  await selection(made.filter((row) => row.data.change.kind !== "cancel"), ["90123", "4103"]);
  await search.clear();
  await nu.getByText("Visar 8 av 8", { exact: true }).waitFor();
  const trains = nu.locator("#log-train");
  for (const [number, kind] of [["7123", "cancel"], ["4103", "note"], ["90123", "extra"]]) {
    const [filtered] = await Promise.all([
      nu.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === api + "/log" && url.searchParams.get("number") === number;
      }),
      trains.selectOption({ label: number }),
    ]);
    const data = await filtered.json();
    assert.deepEqual(data, journal.filter((event) => event.data?.change?.kind === kind));
    assert.equal(data.length, 1);
    const only = nu.locator("#log tr");
    await only.locator("td:nth-child(4)").filter({ hasText: number }).first().waitFor();
    assert.equal(await only.count(), 1);
    await nu.getByText("Visar 1 av 1", { exact: true }).waitFor();
    await selection(data, [number]);
  }
  console.log("Rotebro " + number + " efter omladdning, " + journal.length + " rader från samma körning i Logg");
  console.log("Tre förslag, en anmärkning i v2, extratåget kvar, tidshopp ångrat och v2 körs med varning");
}
