import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

// #481. Serve the built app locally when not using ID's own CI image. No real account.
const server = process.env.PROV_ADRESS ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const origin = new URL(process.env.PROV_ADRESS ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(origin.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "sv-SE" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const C = "44444444-4444-4444-8444-444444444444";
  let fleets = [
    { owner: { kind: "fleet", id: A }, title: "Vagnparken · Västby MJK", role: "viewer", club: true },
    { owner: { kind: "fleet", id: C }, title: "Vagnparken · Sara Holm", role: "editor", club: false },
  ];
  const kim = { id: "33333333-3333-4333-8333-333333333333", name: "Kim Ek", email: "kim@example.org", initials: "KE" };
  const club = id => ({ id, name: id === A ? "Klubb A" : "Klubb B", role: "admin" });
  const autumn = { id: B, club: A, club_name: "Västby MJK", name: "Höstträffen", starts_on: "2026-11-13", ends_on: "2026-11-15", roles: ["organizer", "dispatcher"], club_admin: false };
  const shared = { month: "2026-11", reserved: 0, own_ai: null, ai_revision: "test" };
  const balances = [
    { ...shared, owner: { kind: "person", id: kim.id }, title: kim.name, available: 1240, free_left: 64, free_monthly: 100, bought: 1176 },
    { ...shared, owner: { kind: "club", id: A }, title: autumn.club_name, available: 310, free_left: 300, free_monthly: 300, bought: 10 },
  ];
  const shop = { mode: "off", packages: [{ tokens: 500, price_sek: 49 }, { tokens: 1500, price_sek: 129 }, { tokens: 5000, price_sek: 399 }] };
  const own = { owner: { kind: "person", id: kim.id }, title: kim.name }, clubs = { owner: { kind: "club", id: A }, title: autumn.club_name };
  const use = {
    draws: [
      { ...own, at: "2026-11-11T06:42:00Z", app: "cad", what: "Fotokontroll av en modul i CAD", drawn: 12 },
      { ...clubs, at: "2026-11-08T18:05:00Z", app: "hub", what: "4 sidor i importen", drawn: 48 },
    ],
    caps: [{ ...own, used_today: 12, daily_cap: 240 }, { ...clubs, used_today: 0, daily_cap: 1200 }],
  };
  const sara = { id: C, name: "Sara Holm", initials: "SH" };
  // A club with members to show, where Kim is the administrator.
  let members = [];
  const sent = [];
  // A module and a station others have shared with Kim, or that Kim shares (KONTO-36).
  let things = [];
  const thing = (kind, id, title, role) => ({ resource: { kind, id }, title, role, owner_name: role === "owner" ? kim.name : sara.name, link: "https://app.example.org/" });
  const reply = (path, method) => {
    const [resource, id] = path.split("/");
    const letter = id === A ? "A" : "B";
    switch (resource) {
      case "session": return { account: method === "GET" ? kim : null, logout_url: null, owner: false, apps: method === "GET" ? ["hub", "catalog", "driver", "id"] : [] };
      case "invitations": return [];
      case "account": return { clubs_removed: [{ id: A, name: "Klubb A" }], clubs_blocking: [] };
      case "tokens": return id === "shop" ? shop : id === "use" ? use : id === "purchases" ? { url: new URL("/tokens?kop=klart", origin).href } : balances;
      case "clubs":
        if (method === "POST") return club(A);
        return id ? { club: club(id), invitations: [], members, meets: members.length ? [autumn] : [] } : [
          { id: A, name: autumn.club_name, role: members.length || fleets[0]?.role === "owner" ? "admin" : "member" },
        ];
      case "fleets": return id ? { title: "Ägare " + letter, owner: { kind: "fleet", id }, invitations: [], grants: [] } : fleets;
      case "resources": return id ? { ...thing(id, path.split("/")[2], "Stationen Åsen", "owner"), invitations: sent.length
        ? [{ id: C, resource: { kind: id, id: "asn" }, title: "Stationen Åsen", role: "editor", sent_to: "m***@example.org", from_name: kim.name, at: "2026-11-09T10:00:00Z" }] : [],
        grants: [{ id: B, person: sara, role: "viewer", resource: { kind: id, id: "asn" }, at: "2026-10-02T10:00:00Z" }] } : things;
      case "meets": return !id ? [autumn, { ...autumn, id: A, name: "Utan roll", roles: [] }] : {
        meet: { id, name: "Träff " + letter, club: A, club_name: "MJK", starts_on: "2026-11-13", ends_on: "2026-11-15", roles: [] },
        grants: members.map(({ person }, i) => ({ id: "5555555" + i + B.slice(8), person, role: ["organizer", "loco_lead"][i], resource: { kind: "meet", id }, at: "2026-10-02T10:00:00Z" })),
        members: members.map(({ person }) => person), may_give: members.length ? ["dispatcher", "loco_lead"] : [], may_change: false, may_remove: false,
      };
      case "owner": return id ? [] : {
        settings: { ai_factor: 2, storage_factor: 10, monthly_budget_sek: 1000, daily_cap_person: 240, daily_cap_club: 1200, usd_sek: 9.7, price_in_usd: 2, price_out_usd: 10 },
        page_tokens: 12, cost_per_page_sek: 0.43, factor_page_tokens: 11, search_tokens: 24, cost_per_search_sek: null, factor_search_tokens: null, budget_used: 85,
        months: [{ month: "2026-11", revenue_sek: 49, test_revenue_sek: 129, cost_sek: 1.29, pages: 3, searches: 0, free_used: 36 }],
      };
      default: errors.push(path); return {};
    }
  };
  const requests = [];
  let pending;
  await page.route("**/api/id/1/**", async route => {
    const path = new URL(route.request().url()).pathname.slice("/api/id/1/".length);
    const method = route.request().method();
    const key = method + " " + path;
    requests.push(key);
    if (method !== "GET" && route.request().postData()) sent.push([key, route.request().postDataJSON()]);
    if (pending?.key === key) {
      const current = pending;
      pending = undefined;
      const snapshot = reply(path, method);
      current.arrived.resolve();
      const status = await current.answer.promise;
      await route.fulfill({ status, json: status === 200 ? snapshot : { message: "Provfel" } });
    } else await route.fulfill({ json: reply(path, method) });
  });
  const hold = key => {
    const arrived = Promise.withResolvers(), answer = Promise.withResolvers();
    pending = { key, arrived, answer };
    return {
      arrived: arrived.promise,
      async release(status) {
        const finished = page.waitForEvent("requestfinished", req =>
          req.method() + " " + new URL(req.url()).pathname.slice("/api/id/1/".length) === key);
        answer.resolve(status);
        await finished;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      },
    };
  };
  const visit = path => page.evaluate(path => {
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  const shown = name => page.locator("main").getByText(name, { exact: true }).waitFor();
  await page.goto(new URL("/klubbar", origin).href);
  await page.locator("#klubbnamn").waitFor();
  for (const [path, resource, label] of [["klubbar", "clubs", "Klubb"], ["traffar", "meets", "Träff"], ["vagnparker", "fleets", "Ägare"]]) {
    const first = "/" + path + "/" + A, second = "/" + path + "/" + B;
    for (const status of [200, 401, 404, 503]) {
      const older = hold("GET " + resource + "/" + A);
      await visit(first);
      await older.arrived;
      if (status !== 200) assert.equal(await page.locator("main").getByText(label + " B").count(), 0);
      await visit(second);
      await shown(label + " B");
      await older.release(status);
      assert.equal(new URL(page.url()).pathname, second);
      assert.ok(await page.locator("main").getByText(label + " B", { exact: true }).isVisible(), resource + " after " + status);
    }
    console.log(label, "A → B, sena 200, 401, 404 och 503");
  }
  // Coming back to A must not revive the first A's session error.
  const firstVisit = hold("GET clubs/" + A);
  await visit("/klubbar/" + A);
  await firstVisit.arrived;
  await visit("/klubbar/" + B);
  await shown("Klubb B");
  await visit("/klubbar/" + A);
  await shown("Klubb A");
  await firstVisit.release(401);
  assert.ok(await page.getByRole("heading", { name: "Klubb A" }).isVisible());

  for (const next of ["sidbyte", "utloggning", "stanna"]) {
    await page.goto(new URL("/klubbar", origin).href);
    const save = hold("POST clubs");
    await page.locator("#klubbnamn").fill("Klubb A");
    await page.locator("#klubbnamn").press("Enter");
    await save.arrived;
    if (next === "sidbyte") {
      await visit("/klubbar/" + B);
      await shown("Klubb B");
    } else if (next === "utloggning") {
      await page.getByRole("button", { name: "Kontomenyn, Kim Ek" }).click();
      await page.getByRole("button", { name: "Logga ut" }).click();
      await page.locator(".id-inloggning").waitFor();
    }
    const before = requests.length;
    await save.release(200);
    if (next === "stanna") {
      await shown("Klubb A");
      // The club, and its balance beside the members (bild Klubb).
      assert.deepEqual(requests.slice(before), ["GET clubs/" + A, "GET tokens"]);
    } else {
      assert.deepEqual(requests.slice(before), []);
      assert.equal(new URL(page.url()).pathname, next === "sidbyte" ? "/klubbar/" + B : "/klubbar");
    }
  }
  const expired = hold("GET clubs/" + B);
  await visit("/klubbar/" + B);
  await expired.arrived;
  await expired.release(401);
  await page.locator(".id-inloggning").waitFor();
  await page.goto(origin.href);
  const main = page.locator("main");
  await main.getByText("Trafikledare", { exact: true }).waitFor();
  await main.getByText("Arrangör", { exact: true }).waitFor();
  assert.equal(await main.getByText("Utan roll").count(), 0);
  const roles = main.locator(".id-roller");
  assert.equal(await roles.locator("li").count(), 4);
  await roles.locator("li").filter({ hasText: "Klubbens vagnpark" }).getByText("Titta", { exact: true }).waitFor();
  await roles.locator("li").filter({ hasText: "Sara Holm" }).getByText("Redigera", { exact: true }).waitFor();
  assert.equal(await roles.locator('a[href^="/vagnparker/"]').count(), 0);
  assert.deepEqual(await main.locator(".id-saldo b").allTextContents(), ["1\u00a0240", "310"]);
  const apps = main.locator(".id-appar a");
  assert.deepEqual(await apps.locator("svg").evaluateAll(icons => icons.map(icon => icon.getAttribute("aria-label"))), ["TrainMeet Hub", "TrainMeet Catalog", "Lokföraren"]);
  assert.equal(await apps.last().getAttribute("href"), "https://hub.trainmeet.se/lokforaren/");
  const destinations = links => links.evaluateAll(items => items.map(link => link.href));
  assert.deepEqual(await destinations(apps), await destinations(page.locator(".tm-vaxlare a")));
  for (const width of [1440, 900, 800, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 934 : 844 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const columns = await main.locator(".id-kolumn").evaluateAll(cols => cols.map(col => col.offsetLeft));
    assert.equal(columns[0] !== columns[1], width > 860);
    if (process.env.PROV_BILDER) {
      mkdirSync(process.env.PROV_BILDER, { recursive: true });
      await page.screenshot({ path: process.env.PROV_BILDER + "/konto-" + width + ".png", fullPage: true });
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Konto för brett vid " + width);
  }
  await main.getByRole("link", { name: "Visa tokens" }).press("Enter");
  await main.getByText("310 tokens", { exact: true }).waitFor();
  // The club (bild Klubb): the forms open from the headings, and Ändra what the admin can do.
  const picture = async name => {
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 934 : 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " för bred vid " + width);
      if (process.env.PROV_BILDER && width !== 320) await page.screenshot({ path: `${process.env.PROV_BILDER}/${name}-${width}.png`, fullPage: true });
    }
  };
  members = [{ person: kim, role: "admin", since: "2026-11-09T10:00:00Z" }, { person: sara, role: "member", since: "2024-01-02T10:00:00Z" }];
  await visit("/klubbar/" + A);
  await main.getByText("310 tokens", { exact: true }).waitFor();
  const email = main.getByLabel("E-post");
  assert.equal(await email.isVisible(), false);
  assert.equal(await main.getByRole("button", { name: "Ta bort Sara Holm" }).isVisible(), false);
  await picture("klubb");
  await main.getByRole("button", { name: "Bjud in", exact: true }).press("Enter");
  await email.fill("maja@example.org");
  await main.getByRole("button", { name: "Ny träff" }).press("Enter");
  await main.getByLabel("Träffens namn").waitFor();
  await main.getByRole("button", { name: "Ändra Sara Holm" }).press("Enter");
  await main.getByRole("button", { name: "Gör till administratör: Sara Holm" }).waitFor();
  await picture("klubb-oppen");
  await email.press("Enter");
  await page.waitForFunction(() => document.querySelector("#inbjudan-epost").value === "");
  assert.equal(sent.at(-1)[1].email, "maja@example.org");
  // Köp on the club's page: Tokens with the club chosen, one package, and the price on the button.
  shop.mode = "test";
  await main.getByRole("link", { name: "Köp tokens till Klubb A" }).press("Enter");
  assert.equal(await main.getByLabel("Till").inputValue(), "club:" + A);
  await main.getByRole("button", { name: "Köp 1\u00a0500 för 129 kr" }).waitFor();
  await main.getByRole("radio", { name: /^5\s000/ }).press("Space");
  await picture("tokens");
  await main.getByRole("button", { name: "Köp 5\u00a0000 för 399 kr" }).press("Enter");
  await main.getByText("Tack! De köpta tokens kommer så snart betalningen är klar.").waitFor();
  assert.deepEqual(sent.at(-1), ["POST tokens/purchases", { owner: { kind: "club", id: A }, tokens: 5000 }]);
  assert.deepEqual(await main.locator(".id-dragningar b").allTextContents(), ["\u221212", "\u221248"]);
  // The meet, Hjälp och fel and the owner's page, as the club.
  await visit("/traffar/" + B);
  await main.getByRole("button", { name: "Lägg till person" }).press("Enter");
  assert.ok(await main.getByLabel("Person", { exact: true }).evaluate(field => field === document.activeElement));
  await main.getByRole("button", { name: "Ändra rollerna för Sara Holm" }).press("Enter");
  await main.getByRole("button", { name: "Ta bort lokledare, Sara Holm" }).waitFor();
  await picture("traff");
  await visit("/hjalp?app=tkl&sida=%2Fstallverk");
  await main.getByText("Bra att veta").waitFor();
  await picture("hjalp");
  await visit("/agare");
  await main.getByText("85 % använt").waitFor();
  await picture("agarsidan");
  // Ta bort mitt konto (KONTO-31): what goes in each app, and the button waits for the word.
  await visit("/konto/ta-bort");
  await main.getByText(/sin vagnpark och sina moduler: Klubb A\./).waitFor();
  assert.deepEqual(await main.locator(".id-appruta .id-namn").allTextContents(),
    ["TrainMeet ID", "TrainMeet Catalog", "TrainMeet CAD", "TrainMeet TKL", "TrainMeet Hub"]);
  const gone = main.getByRole("button", { name: "Ta bort mitt konto" });
  assert.ok(await gone.isDisabled());
  await main.getByLabel("Skriv TA BORT för att bekräfta").fill("ta bort");
  assert.ok(await gone.isEnabled());
  await picture("ta-bort");
  members = [];
  // Dela en station (KONTO-36): from the person's roles to its page, and an invitation from there.
  things = [thing("station", "asn", "Stationen Åsen", "owner"), thing("module", A, "Modulen Kurvan", "editor")];
  await visit("/");
  await roles.locator("li").filter({ hasText: "Kurvan" }).getByText("Redigera", { exact: true }).waitFor();
  await picture("konto-delade");
  await roles.locator('a[href="/dela/station/asn"]').press("Enter");
  await main.getByRole("heading", { level: 1 }).waitFor();
  await main.getByText("Sara Holm", { exact: true }).waitFor();
  await main.getByLabel("E-post").fill("maja@example.org");
  await main.getByRole("radio", { name: "Redigera" }).press("Space");
  await main.getByLabel("E-post").press("Enter");
  await main.getByText("m***@example.org").first().waitFor();
  assert.deepEqual(sent.at(-1), ["POST resources/station/asn/invitations", { email: "maja@example.org", role: "editor" }]);
  await picture("dela-station");
  things = [];
  await visit("/");
  await main.getByRole("link", { name: "Visa tokens" }).press("Enter");
  await main.getByText("310 tokens", { exact: true }).waitFor();
  // A missing list must not turn an earlier result into a present right.
  const missing = hold("GET fleets");
  await page.goBack();
  await missing.arrived;
  await missing.release(503);
  await roles.getByText(/Det gick inte att hämta vagnparkerna/).waitFor();
  assert.equal(await roles.getByText("Sara Holm").count(), 0);
  await main.getByText("Trafikledare").waitFor();
  // A late answer from the first visit must not restore a revoked grant.
  const old = hold("GET fleets");
  await visit("/");
  await old.arrived;
  fleets = fleets.slice(0, 1);
  await visit("/klubbar");
  await page.locator("#klubbnamn").waitFor();
  await visit("/");
  await roles.getByText("Titta").waitFor();
  await old.release(200);
  assert.equal(await roles.getByText("Sara Holm").count(), 0);
  if (process.env.PROV_BILDER) {
    await page.setViewportSize({ width: 1440, height: 934 });
    await page.screenshot({ path: process.env.PROV_BILDER + "/aterkallad.png", fullPage: true });
    await page.setViewportSize({ width: 320, height: 844 });
  }
  fleets = [{ ...fleets[0], role: "owner" }];
  await page.reload();
  const share = roles.locator('a[href="/vagnparker/' + A + '"]');
  await share.press("Enter");
  await shown("Ägare A");
  await page.goBack();
  await roles.getByText("Ägarrätt").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".id-fot button").press("Enter");
  await main.getByText("This browser").waitFor();
  await roles.getByText("Club fleet · Catalog").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await main.getByRole("button", { name: "Log out" }).press("Enter");
  await page.locator(".id-inloggning").waitFor();
  assert.equal(await main.locator(".id-konto").count(), 0);
  const signedOut = hold("GET fleets");
  await page.goto(origin.href);
  await signedOut.arrived;
  await signedOut.release(401);
  await page.locator(".id-inloggning").waitFor();
  assert.equal(await main.locator(".id-konto").count(), 0);
  await picture("logga-in");
  assert.deepEqual(errors, []);
  console.log("Skapa klubb, sidbyte, utloggning och aktuell 401. Konto, roller, saldon och appväxlare vid 320–1 440 pixlar.");
} finally {
  await browser.close();
  await server?.close();
}
