import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClubPage, FleetPage, Invitation, Meet, MeetPage, ResourceAccess, ResourcePage, Session, TokenBalance } from "./api";
import { days, helpAbout, helpHref, Shell, switcherApps, type ShellProps } from "./App";
import { TEXTS } from "./i18n";
import { routeFor, tabOf } from "./routes";

const kim = { id: "8a3e1f0c-1111-4222-8333-944455556666", name: "Kim Ek", initials: "KE", email: "kim@example.com" };
const sara = { id: "1b2c3d4e-2222-4333-8444-955566667777", name: "Sara Holm", initials: "SH" };
const loggedIn: Session = { account: kim, logout_url: null, owner: false };
const club = { id: "0f0e0d0c-3333-4444-8555-966677778888", name: "Västby MJK", role: "admin" as const };
const at = "2026-11-09T10:00:00Z";

function render(overrides: Partial<ShellProps> = {}): string {
  return renderToStaticMarkup(
    <Shell route={{ page: "account" }} language="sv" host="id.trainmeet.se" session={loggedIn} offline={false} {...overrides} />,
  );
}

const invitation: Invitation = {
  id: "aaaaaaaa-4444-4555-8666-977788889999",
  resource: { kind: "club", id: club.id },
  role: "member",
  title: "Västby MJK",
  sent_to: "sara@example.com",
  sent_by: { id: kim.id, name: "Kim Ek", initials: "KE" },
  state: "waiting",
  at,
};

describe("TrainMeet ID's web app", () => {
  it("asks the person to log in with the code, and comes back to the same page", () => {
    const html = render({ session: { account: null, logout_url: null, owner: false }, route: { page: "club", id: club.id }, path: `/klubbar/${club.id}` });
    expect(html).toContain("Logga in");
    expect(html).toContain(`href="/api/id/1/login?next=%2Fklubbar%2F${club.id}&amp;lang=sv"`);
    expect(html).not.toContain("Klubbar</a>"); // no tabs before logging in
    // As the login itself (bild Logga in): one account, and the apps it is for.
    expect(html).toContain("Ett konto.");
    expect(html).toContain("Hela familjen.");
    expect(html.split("<main")[1]).toContain('aria-label="TrainMeet Catalog"');
  });

  it("says so when the login did not go through", () => {
    const html = render({ session: { account: null, logout_url: null, owner: false }, search: "?inloggning=fel" });
    expect(html).toContain('role="alert"');
  });

  it("shows the account with its verified address, the clubs and the waiting invitations", () => {
    const html = render({ data: { clubs: [club], invitations: [invitation] } });
    for (const tab of ["Konto", "Klubbar", "Träffar", "Tokens"]) expect(html).toContain(`>${tab}</a>`); // KONTO-38
    expect(html).toContain("kim@example.com · verifierad");
    expect(html).toContain(`href="/klubbar/${club.id}"`);
    expect(html).toContain("Administratör");
    expect(html).toContain("Klubb: Västby MJK");
    expect(html).toContain("från Kim Ek");
    expect(html).toContain("Ja, gå med");
    expect(html).toContain("Tokens betalar AI och lagring i hela TrainMeet.");
  });

  it("shows the person's balance and the club's, with the free quota and the bought tokens (#79)", () => {
    const tokens: TokenBalance[] = [
      { owner: { kind: "person", id: kim.id }, title: "Kim Ek", free_left: 64, free_monthly: 100, bought: 1500, reserved: 12, available: 1564, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
      { owner: { kind: "club", id: club.id }, title: "Västby MJK", free_left: 300, free_monthly: 300, bought: 0, reserved: 0, available: 300, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
    ];
    const html = render({ route: { page: "tokens" }, data: { tokens } });
    expect(html).toContain("Ditt saldo");
    expect(html).toContain("<b>1\u00a0564</b> tokens");
    expect(html).toContain("64 av 100 gratis kvar den här månaden");
    expect(html).toContain("1\u00a0500 köpta, som inte förfaller");
    expect(html).toContain("12 reserverade just nu");
    expect(html).toContain("Klubben Västby MJK");
    expect(html).toContain("<b>300</b> tokens");
    expect(html.match(/reserverade/g)?.length).toBe(1);
  });

  it("keeps unavailable apps and missing balances off the account overview", () => {
    const account = (session: Session) => render({ session, data: { clubs: [], tokens: [] } }).split("<main")[1]!.split("</main>")[0]!;
    const onlyCatalog = account({ ...loggedIn, apps: ["catalog", "id"] });
    expect(onlyCatalog).toContain("Den här webbläsaren");
    expect(onlyCatalog).toContain('aria-label="TrainMeet Catalog"');
    expect(onlyCatalog).not.toMatch(/TrainMeet Hub|TrainMeet CAD|id-saldo"|Köp |kommer snart/);
    expect(account(loggedIn)).not.toContain("id-appar");
    expect(account({ ...loggedIn, account: null })).not.toMatch(/Den här webbläsaren|id-appar|Visa tokens/);
  });

  it("sells the packages in Stripe's test mode, for one's own balance and as the club's admin (TOKEN-02)", () => {
    const member = { id: "2f2e2d2c-3333-4444-8555-966677778888", name: "Grannklubben", role: "member" as const };
    const tokens: TokenBalance[] = [
      { owner: { kind: "person", id: kim.id }, title: "Kim Ek", free_left: 100, free_monthly: 100, bought: 0, reserved: 0, available: 100, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
      { owner: { kind: "club", id: club.id }, title: "Västby MJK", free_left: 300, free_monthly: 300, bought: 0, reserved: 0, available: 300, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
      { owner: { kind: "club", id: member.id }, title: "Grannklubben", free_left: 300, free_monthly: 300, bought: 0, reserved: 0, available: 300, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
    ];
    const shop = { mode: "test" as const, packages: [{ tokens: 500 as const, price_sek: 49 }, { tokens: 1500 as const, price_sek: 129 }, { tokens: 5000 as const, price_sek: 399 }] };
    const html = render({ route: { page: "tokens" }, data: { tokens, shop, clubs: [club, member] }, actions: { buy: async () => null }, search: "?kop=klart" });
    // One package is chosen, and the button says what it costs before Stripe's page opens.
    expect([...html.matchAll(/name="paket"[^>]*value="(\d+)"/g)].map((found) => found[1])).toEqual(["500", "1500", "5000"]);
    expect(html).toContain("<strong>399 kr</strong>");
    expect(html).toMatch(/<input[^>]*name="paket"[^>]*checked=""[^>]*value="1500"/);
    expect(html).toContain(">Köp 1\u00a0500 för 129 kr</button>");
    // Kim's own and Västby MJK, where Kim is admin; not the club where Kim is a member.
    const buyers = html.match(/<select id="kop-till">.*?<\/select>/)?.[0] ?? "";
    expect([...buyers.matchAll(/<option[^>]*>([^<]*)/g)].map((found) => found[1])).toEqual(["Ditt saldo", "Klubben Västby MJK"]);
    // Köp on the club's page opens Tokens with the club chosen.
    const forClub = render({ route: { page: "tokens" }, data: { tokens, shop, clubs: [club, member] }, actions: { buy: async () => null }, search: `?klubb=${club.id}` });
    expect(forClub).toContain(`<option value="club:${club.id}" selected="">Klubben Västby MJK</option>`);
    expect(html).toContain("Testläge: inga riktiga pengar dras.");
    expect(html).toContain("Tack! De köpta tokens kommer så snart betalningen är klar.");
    const closed = render({ route: { page: "tokens" }, data: { tokens, shop: { ...shop, mode: "off" }, clubs: [club] }, actions: { buy: async () => null } });
    expect(closed).not.toContain('name="paket"');
    expect(closed).toContain("Att köpa fler kommer snart.");
  });

  it("shows the latest draws and today's use of the caps per day (TOKEN-18)", () => {
    const mine = { kind: "person" as const, id: kim.id };
    const clubs = { kind: "club" as const, id: club.id };
    const use = {
      draws: [
        { at, owner: mine, title: "Kim Ek", app: "cad", what: "Fotokontroll av en modul i CAD", drawn: 12 },
        { at, owner: clubs, title: "Västby MJK", app: "hub", what: "Import av Höstträffen", drawn: 1200 },
      ],
      caps: [
        { owner: mine, title: "Kim Ek", used_today: 12, daily_cap: 240 },
        { owner: clubs, title: "Västby MJK", used_today: 1200, daily_cap: 1200 },
      ],
    };
    const html = render({ route: { page: "tokens" }, data: { tokens: [], use } });
    expect(html).toContain("Senaste dragningarna");
    expect(html).toContain("Fotokontroll av en modul i CAD");
    expect(html).toContain(">jag<");
    expect(html).toContain("\u22121\u00a0200");
    expect(html).toContain("Tak per dygn");
    expect(html).toContain("12 av 240 tokens i dag");
    expect(html).toContain("1\u00a0200 av 1\u00a0200 tokens i dag");
    expect(render({ route: { page: "tokens" }, data: { tokens: [], use: { draws: [], caps: [] } } })).toContain("Inget är draget än.");
    // The rest of the page stands without them.
    const without = render({ route: { page: "tokens" }, data: { tokens: [], use: null } });
    expect(without).toContain("TrainMeet tokens");
    expect(without).not.toContain("Senaste dragningarna");
  });

  it("connects the account's own AI, the first choice, for one's own balance and the club's admin (TOKEN-03)", () => {
    const tokens: TokenBalance[] = [
      { owner: { kind: "person", id: kim.id }, title: "Kim Ek", free_left: 100, free_monthly: 100, bought: 0, reserved: 0, available: 100, month: "2026-11", own_ai: "en-modell", ai_revision: "egen-a" },
      { owner: { kind: "club", id: club.id }, title: "Västby MJK", free_left: 300, free_monthly: 300, bought: 0, reserved: 0, available: 300, month: "2026-11", own_ai: null, ai_revision: "anthropic-tk18-12" },
    ];
    const html = render({ route: { page: "tokens" }, data: { tokens, clubs: [{ ...club, role: "member" }] }, actions: { connectOwnAi: async () => null, removeOwnAi: async () => null } });
    expect(html).toContain("Egen AI: en-modell");
    expect(html).toContain(">Koppla ur</button>");
    expect(html).toContain("Ändra egen AI");
    expect(html).toContain("Lämna tom för att behålla nyckeln");
    // A member does not change the club's own AI.
    expect(html).not.toContain("Koppla in egen AI");
    const admin = render({ route: { page: "tokens" }, data: { tokens, clubs: [club] }, actions: { connectOwnAi: async () => null, removeOwnAi: async () => null } });
    expect(admin).toContain("Koppla in egen AI");
    expect(admin).toContain("Claudes eget API");
    // Använd egen AI from another app opens the person's own form (TOKEN-04), not the club's.
    expect(admin).not.toContain("<details open");
    const asked = render({ route: { page: "tokens" }, search: "?egen-ai=1", data: { tokens, clubs: [club] }, actions: { connectOwnAi: async () => null, removeOwnAi: async () => null } });
    expect(asked.match(/<details open=""/g)).toHaveLength(1);
    expect(asked).toMatch(/<details open=""><summary>Ändra egen AI/);
  });

  it("shows the owner the budget, the cost and the revenue, and the settings to change (TOKEN-05)", () => {
    const page = {
      settings: { ai_factor: 2, storage_factor: 10, monthly_budget_sek: 1000, daily_cap_person: 240, daily_cap_club: 1200, usd_sek: 9.7, price_in_usd: 2, price_out_usd: 10 },
      page_tokens: 12,
      cost_per_page_sek: 0.43,
      factor_page_tokens: 11,
      search_tokens: 24,
      cost_per_search_sek: null,
      factor_search_tokens: null,
      budget_used: 85,
      months: [
        { month: "2026-11", revenue_sek: 49, test_revenue_sek: 129, cost_sek: 1.29, pages: 3, searches: 0, free_used: 36 },
        { month: "2026-10", revenue_sek: 0, test_revenue_sek: 0, cost_sek: 0, pages: 0, searches: 0, free_used: 0 },
      ],
    };
    const html = render({ route: { page: "owner" }, data: { owner: page }, actions: { changeOwner: async () => null } });
    expect(html).toContain("Ägarsidan");
    expect(html).toContain("85 % använt");
    expect(html).toContain("AI kostade 1,29 kr för 3 sidor · köp 49 kr · i testläge 129 kr");
    // The month in three figures, and the budget with its two marks (TK15).
    for (const figure of ["1,29 kr", "49 kr", "36 tokens"]) expect(html).toContain(`<p class="id-tal">${figure}</p>`);
    expect(html).toContain("80 % · larm");
    expect(html).toContain("100 % · stopp");
    expect(html).toContain("Den som har egen AI fortsätter.");
    expect(html).toContain("En sida har kostat 0,43 kr de senaste 30 dagarna. Med faktorn ×2 blir det 11 tokens per sida; nu kostar den 12.");
    expect(html).toContain("Tak per dygn för en klubb, tokens");
    // The web search (TOKEN-30, CAT-172): nothing about it before one is made, then its cost.
    expect(html).not.toContain("webbsökning");
    const searched = { ...page, cost_per_search_sek: 0.69, factor_search_tokens: 18, months: [{ ...page.months[0]!, searches: 2 }] };
    const withSearches = render({ route: { page: "owner" }, data: { owner: searched }, actions: { changeOwner: async () => null } });
    expect(withSearches).toContain("i testläge 129 kr · 2 webbsökningar");
    expect(withSearches).toContain("En webbsökning har kostat 0,69 kr de senaste 30 dagarna, med sökavgiften. Med faktorn ×2 blir det 18 tokens per sökning; nu kostar den 24.");
    expect(routeFor("/agare")).toEqual({ page: "owner" });
    const tokens = render({ route: { page: "tokens" }, session: { ...loggedIn, owner: true }, data: { tokens: [] } });
    expect(tokens).toContain('href="/agare"');
    expect(render({ route: { page: "tokens" }, data: { tokens: [] } })).not.toContain('href="/agare"');
  });

  it("lets the owner give and take the reviewer role in Catalog (KONTO-30, ID6)", () => {
    const page = {
      settings: { ai_factor: 2, storage_factor: 10, monthly_budget_sek: 1000, daily_cap_person: 240, daily_cap_club: 1200, usd_sek: 9.7, price_in_usd: 2, price_out_usd: 10 },
      page_tokens: 12,
      cost_per_page_sek: null,
      factor_page_tokens: null,
      search_tokens: 24,
      cost_per_search_sek: null,
      factor_search_tokens: null,
      budget_used: 0,
      months: [],
    };
    const reviewer = { id: "5d4c3b2a-4444-4555-8666-977788889999", person: sara, role: "reviewer" as const, resource: { kind: "catalog" as const, id: "prototypes" }, at };
    const actions = { giveReviewer: async () => null, takeReviewer: async () => null };
    const html = render({ route: { page: "owner" }, data: { owner: page, reviewers: [reviewer] }, actions });
    expect(html).toContain("Granskare i Catalog");
    expect(html).toContain("Sara Holm");
    expect(html).toContain('aria-label="Ta bort rollen som granskare från Sara Holm"');
    expect(html).toContain("Gör till granskare");
    const none = render({ route: { page: "owner" }, data: { owner: page, reviewers: [] }, actions, language: "en" });
    expect(none).toContain("Nobody is a reviewer yet.");
    expect(none).toContain("Make a reviewer");
  });

  it("shows the club's members, and only the admin may invite and remove", () => {
    const page: ClubPage = {
      club,
      members: [
        { person: { id: kim.id, name: "Kim Ek", initials: "KE" }, role: "admin", since: at },
        { person: sara, role: "member", since: at },
      ],
      invitations: [{ ...invitation, sent_to: "m***@example.com" }],
    };
    const admin = render({ route: { page: "club", id: club.id }, data: { club: page } });
    expect(admin).toContain("Medlemmar · 2");
    expect(admin).toContain('aria-label="Ta bort Sara Holm"');
    expect(admin).toContain("Gå ur klubben");
    expect(admin).toContain("m***@example.com");
    expect(admin).toContain("Skicka inbjudan");
    // Bjud in opens the form from the card's heading, and Ändra what can be done with a member.
    expect(admin).toMatch(/aria-expanded="false" aria-controls="bjud-in"[^>]*>Bjud in</);
    expect(admin).toMatch(/<div id="bjud-in" hidden="">/);
    expect(admin).toContain('aria-label="Ändra Sara Holm"');
    expect(admin).not.toContain("kim@example.com · verifierad");

    const member = render({
      route: { page: "club", id: club.id },
      session: { account: { ...kim, id: sara.id, name: "Sara Holm" }, logout_url: null, owner: false },
      data: { club: { ...page, club: { ...club, role: "member" }, invitations: [] } },
    });
    expect(member).not.toContain("Skicka inbjudan");
    expect(member).not.toContain("Ta bort Kim Ek");
    expect(member).not.toContain('aria-label="Ändra Kim Ek"');
    expect(member).toContain("Gå ur klubben");
  });

  it("shows the club's balance beside the members, and only the admin buys for it (TOKEN-01, TOKEN-02)", () => {
    const page: ClubPage = { club, members: [], invitations: [] };
    const shared = { month: "2026-11", reserved: 0, own_ai: null, ai_revision: "test" };
    const tokens: TokenBalance[] = [
      { ...shared, owner: { kind: "person", id: kim.id }, title: "Kim Ek", free_left: 100, free_monthly: 100, bought: 1140, available: 1240 },
      { ...shared, owner: { kind: "club", id: club.id }, title: "Västby MJK", free_left: 300, free_monthly: 300, bought: 10, available: 310 },
    ];
    const admin = render({ route: { page: "club", id: club.id }, data: { club: page, tokens } });
    expect(admin).toContain("Klubbens saldo");
    expect(admin).toContain("<b>310</b> tokens");
    expect(admin).not.toContain("1\u00a0240"); // the person's own is on Tokens
    expect(admin).toContain(`href="/tokens?klubb=${club.id}"`);
    const member = render({ route: { page: "club", id: club.id }, data: { club: { ...page, club: { ...club, role: "member" } }, tokens } });
    expect(member).toContain("<b>310</b> tokens");
    expect(member).not.toContain("/tokens?klubb=");
    expect(render({ route: { page: "club", id: club.id }, data: { club: page, tokens: null } })).not.toContain("Klubbens saldo");
  });

  it("lists only effective fleet rights and links sharing only for a club administrator", () => {
    const fleets = [
      { owner: { kind: "fleet", id: club.id }, title: "Vagnparken · Västby MJK", role: "owner", club: true },
      { owner: { kind: "fleet", id: sara.id }, title: "Vagnparken · Sara Holm", role: "editor", club: false },
    ] as const;
    const html = render({ data: { clubs: [club], fleets: [...fleets] } });
    expect(html).toContain(`href="/vagnparker/${club.id}"`);
    expect(html).toContain("Ägarrätt");
    expect(html).toContain("Sara Holm");
    expect(html).toContain("Redigera");
    expect(html).not.toContain(`/vagnparker/${sara.id}`);
    const viewer = render({ language: "en", data: { clubs: [], fleets: [{ ...fleets[0], role: "viewer" }] } });
    expect(viewer).toContain("Club fleet");
    expect(viewer).toContain(">View<");
    expect(viewer).not.toMatch(/Vagnparken|not in a club|vagnparker\//);
  });

  it("distinguishes unavailable fleet rights from no rights", () => {
    const html = render({ data: { clubs: [club], fleets: null } });
    expect(html).toContain(club.name);
    expect(html).toContain("Det gick inte att hämta vagnparkerna.");
    expect(render({ data: { clubs: [], fleets: [] } })).not.toContain("Det gick inte att hämta vagnparkerna.");
  });

  it("shares the fleet to look at or to edit, and stops sharing", () => {
    const fleet: FleetPage = {
      owner: { kind: "fleet", id: kim.id },
      title: "Vagnparken · Kim Ek",
      grants: [{ id: "bbbbbbbb-5555-4666-8777-988899990000", person: sara, role: "editor", resource: { kind: "fleet", id: kim.id }, at }],
      invitations: [],
    };
    const html = render({ route: { page: "fleet", id: kim.id }, data: { fleet } });
    expect(html).toContain("Dela vagnparken");
    expect(html).toContain("Vagnparken · Kim Ek");
    expect(html).toContain('aria-label="Sluta dela med Sara Holm"');
    const viewer = html.match(/<input[^>]*value="viewer"[^>]*>/)?.[0] ?? "";
    expect(viewer).toContain("checked"); // to look at is the default
    expect(html.match(/<input[^>]*value="editor"[^>]*>/)?.[0]).not.toContain("checked");
    expect(html).toContain(">Redigera<");
  });

  it("lists the modules and stations that are the person's or shared with them", () => {
    const module = "dddddddd-5555-4666-8777-988899990000";
    const resources: ResourceAccess[] = [
      { resource: { kind: "module", id: module }, title: "Modulen Kurvan", role: "owner", owner_name: "Kim Ek", link: "https://cad.test/m" },
      { resource: { kind: "station", id: "asn" }, title: "Stationen Åsen", role: "editor", owner_name: "Sara Holm", link: "https://tkl.test/" },
    ];
    const html = render({ data: { clubs: [], resources } });
    expect(html).toContain(`href="/dela/module/${module}"`);
    expect(html).toContain(">Kurvan</a>");
    expect(html).toContain("Modul · CAD");
    expect(html).toContain('href="https://tkl.test/"');
    expect(html).toContain("Station från Sara Holm · TKL");
    expect(html).not.toContain("Du är inte med i någon klubb än.");
    const english = render({ language: "en", data: { clubs: [], resources } });
    expect(english).toContain("Station from Sara Holm · TKL");
    expect(english).not.toMatch(/Modulen|Stationen/);
  });

  it("shares a module, shows who has it and leads back to CAD", () => {
    const id = "dddddddd-5555-4666-8777-988899990000";
    const resource = { kind: "module" as const, id };
    const shared: ResourcePage = {
      resource,
      title: "Modulen Kurvan",
      link: "https://cad.test/moduler/7",
      grants: [{ id: "bbbbbbbb-5555-4666-8777-988899990000", person: sara, role: "editor", resource, at }],
      invitations: [],
    };
    const route = routeFor(`/dela/module/${id}`);
    expect(route).toEqual({ page: "shared", kind: "module", id });
    expect(routeFor("/dela/station/Asn-1/")).toEqual({ page: "shared", kind: "station", id: "Asn-1" });
    expect(routeFor("/dela/vagn/1").page).toBe("missing");
    expect(tabOf("shared")).toBe("account");
    const html = render({ route, data: { shared } });
    expect(html).toContain("Dela modulen");
    expect(html).toContain("Kurvan");
    expect(html).toContain('href="https://cad.test/moduler/7"');
    expect(html).toContain("Tillbaka till CAD");
    expect(html).toContain('aria-label="Sluta dela med Sara Holm"');
    expect(html.match(/<input[^>]*value="viewer"[^>]*>/)?.[0]).toContain("checked");
    const alone = render({ route, data: { shared: { ...shared, grants: [] } } });
    expect(alone).toContain("Modulen är inte delad med någon.");
    expect(render({ language: "en", route, data: { shared } })).toContain("Share the module");
  });

  it("says what an invitation is to", () => {
    const invitation = (kind: "module" | "station", title: string): Invitation => ({
      id: "eeeeeeee-5555-4666-8777-988899990000", resource: { kind, id: "asn" }, role: "editor", title, sent_to: "kim@example.com", sent_by: sara, state: "waiting", at,
    });
    expect(render({ route: { page: "invitations" }, data: { invitations: [invitation("module", "Modulen Kurvan")] } })).toContain("Modul: Kurvan");
    expect(render({ route: { page: "invitations" }, data: { invitations: [invitation("station", "Stationen Åsen")] } })).toContain("Station: Åsen");
  });

  it("speaks English too", () => {
    const html = render({ language: "en", data: { clubs: [], invitations: [] } });
    expect(html).toContain("My account");
    expect(html).toContain("You are not in a club yet.");
    expect(html).toContain('lang="sv"');
  });

  it("has every text in both languages", () => {
    expect(Object.keys(TEXTS.en).sort()).toEqual(Object.keys(TEXTS.sv).sort());
  });

  it("finds the page from the address, also from a mail's link", () => {
    expect(routeFor("/")).toEqual({ page: "account" });
    expect(routeFor("/inbjudningar")).toEqual({ page: "invitations" });
    expect(routeFor(`/klubbar/${club.id}`)).toEqual({ page: "club", id: club.id });
    expect(routeFor(`/vagnparker/${kim.id}/`)).toEqual({ page: "fleet", id: kim.id });
    expect(routeFor("/klubbar/inte-ett-id")).toEqual({ page: "missing" });
    expect(routeFor(`/traffar/${club.id}`)).toEqual({ page: "meet", id: club.id });
  });
});

describe("the meets in ID (ID10)", () => {
  const autumn: Meet = { id: "cccccccc-6666-4777-8888-999900001111", club: club.id, club_name: "Västby MJK", name: "Höstträffen", starts_on: "2026-11-13", ends_on: "2026-11-15", roles: ["organizer"], club_admin: true };
  const jon = { id: "dddddddd-7777-4888-8999-000011112222", name: "Jon Eriksson", initials: "JE" };
  const grant = (id: string, person: typeof jon, role: string) => ({ id, person, role: role as "organizer", resource: { kind: "meet" as const, id: autumn.id }, at });
  const page = (change: Partial<MeetPage> = {}): MeetPage => ({
    meet: autumn,
    grants: [grant("eeeeeeee-0000-4000-8000-000000000001", { id: kim.id, name: "Kim Ek", initials: "KE" }, "organizer"), grant("eeeeeeee-0000-4000-8000-000000000002", jon, "loco_lead")],
    may_give: ["dispatcher", "loco_lead"],
    may_change: true,
    may_remove: false,
    members: [{ id: kim.id, name: "Kim Ek", initials: "KE" }, jon, sara],
    ...change,
  });

  it("does not render a different resource on the current page (#481)", () => {
    const data = {
      club: { club, members: [], invitations: [], meets: [] },
      meet: page(),
      fleet: { owner: { kind: "fleet" as const, id: kim.id }, title: "Kim Ek", grants: [], invitations: [] },
    };
    for (const resource of ["club", "meet", "fleet"] as const) {
      expect(render({ route: { page: resource, id: sara.id }, data })).not.toContain("<h1>");
    }
  });

  it("writes a meet's days as one stretch", () => {
    expect(days(autumn, "sv")).toBe("13–15 november 2026");
    expect(days(autumn, "en")).toMatch(/^13\s?–\s?15 November 2026$/); // ICU spaces it in English
    expect(days({ starts_on: "2026-10-31", ends_on: "2026-11-01" }, "sv")).toBe("31 oktober–1 november 2026");
    expect(days({ starts_on: "2026-11-14", ends_on: "2026-11-14" }, "sv")).toBe("14 november 2026");
  });

  it("lists the club's meets with the person's roles, and the admin makes a new one", () => {
    const clubPage: ClubPage = { club, members: [{ person: { id: kim.id, name: "Kim Ek", initials: "KE" }, role: "admin", since: at }], invitations: [], meets: [autumn] };
    const admin = render({ route: { page: "club", id: club.id }, data: { club: clubPage } });
    expect(admin).toContain("Klubbens träffar");
    expect(admin).toContain(`href="/traffar/${autumn.id}"`);
    expect(admin).toContain("13–15 november 2026");
    expect(admin).toContain(">Arrangör<");
    expect(admin).toContain("Ny träff");
    expect(admin).toContain('type="date"');
    const member = render({ route: { page: "club", id: club.id }, data: { club: { ...clubPage, club: { ...club, role: "member" } } } });
    expect(member).not.toContain("Ny träff");

    const tab = render({ route: { page: "meets" }, data: { meets: [autumn] } });
    expect(tab).toContain("Västby MJK · 13–15 november 2026");
    expect(render({ route: { page: "meets" }, data: { meets: [] } })).toContain("Inga träffar än. Klubbens administratör lägger till dem under Klubbar.");
  });

  it("lets the organizer hand out Trafikledare and Lokledare to the club's members", () => {
    const html = render({ route: { page: "meet", id: autumn.id }, data: { meet: page() } });
    expect(html).toContain("Träff · Västby MJK");
    expect(html).toContain("Roller på Höstträffen");
    expect(html).toContain(">Lokledare<");
    expect(html).toContain("Dela ut en roll");
    expect(html).toContain(">Jon Eriksson · Västby MJK</option>");
    expect(html.match(/<input[^>]*value="dispatcher"[^>]*>/)?.[0]).toContain("checked");
    expect(html).not.toContain('value="remote_clearer"');
    expect(html).toContain('aria-label="Ändra rollerna för Jon Eriksson"');
    expect(html).toMatch(/id-initialer liten nyans-\d" aria-hidden="true">JE</);
    expect(html).toContain("lokledare sedan 9 november 2026");
    expect(html).toContain(">Lägg till person</button>");
    expect(html).toContain("Nya på plats");
    expect(html).toContain("Ändra träffen");
    expect(html).not.toContain("Ta bort träffen"); // only the club's admin
  });

  it("shows a member the roles, and nothing to hand out", () => {
    const html = render({
      route: { page: "meet", id: autumn.id },
      session: { account: { ...kim, id: sara.id, name: "Sara Holm" }, logout_url: null, owner: false },
      data: { meet: page({ meet: { ...autumn, roles: [] }, may_give: [], may_change: false, members: [] }) },
    });
    expect(html).toContain("Roller på Höstträffen");
    expect(html).not.toContain("Dela ut en roll");
    expect(html).not.toContain("Ändra rollerna");
    expect(html).not.toContain("Ändra träffen");
    expect(html).toContain("Träffen i Hubben");
  });
});

describe("Hjälp och fel and the app switcher (KONTO-06, KONTO-38)", () => {
  const t = (key: keyof typeof TEXTS.sv) => TEXTS.sv[key];

  it("asks for the text, and says what goes with it and where the answer comes", () => {
    const html = render({ route: { page: "help" }, search: "?app=catalog&sida=%2Ffordon&version=0.1.0+%C2%B7+abcdef1" });
    expect(html).toContain("Hjälp och fel");
    expect(html).toContain("svaret kommer till kim@example.com");
    expect(html).toContain("Skickas med: TrainMeet Catalog · sidan /fordon · version 0.1.0 · abcdef1");
    expect(html).toContain("Jag behöver hjälp");
    expect(html).toContain("Något blev fel");
    expect(html).toContain('for="hjalp-text"');
    expect(html).toContain("Bra att veta");
    expect(html).toContain("säg till trafikledningen först");
    // How long a sign-in and a withdrawn role last on a Pi without internet (KONTO-37).
    expect(html).toContain("gäller inloggningen i 30 dagar");
    expect(html).toContain("En roll som tas bort i TrainMeet ID gäller där tills dess, eller tills Pi:n får internet.");
  });

  it("reads the app from the link, and never an app that does not exist", () => {
    expect(helpAbout("?app=catalog&sida=%2Ffordon&version=1")).toEqual({ app: "catalog", page: "/fordon", version: "1" });
    expect(helpAbout("?app=okand&version=fel", "abc1234")).toEqual({ app: "id", page: "", version: "abc1234" });
    expect(helpHref("/klubbar")).toBe("/hjalp?app=id&sida=%2Fklubbar");
  });

  it("links to Lokföraren on the Hub only with the role from ID (KONTO-38)", () => {
    const driver = (apps: ReturnType<typeof switcherApps>) => apps.find((a) => a.product === "LOKFÖRAREN");
    expect(driver(switcherApps(t, "id.trainmeet.se", ["driver"]))?.href).toBe("https://hub.trainmeet.se/lokforaren/");
    expect(driver(switcherApps(t, "id.trainmeet.se", ["catalog", "id"]))).toBeUndefined();
    expect(driver(switcherApps(t, "id.trainmeet.se", null))?.href).toBeUndefined();
    expect(driver(switcherApps(t, "private.example.org", ["driver"]))?.href).toBeUndefined();
  });

  it("shows only the apps the person has something in", () => {
    const shown = switcherApps(t, "id.trainmeet.se", ["catalog", "driver", "id"]).map((app) => app.product);
    expect(shown).toEqual(["CATALOG", "LOKFÖRAREN", "ID"]);
    expect(switcherApps(t, "id.trainmeet.se", ["hub"])[0]?.href).toBe("https://hub.trainmeet.se");
    expect(switcherApps(t, "id.trainmeet.se", [])).toHaveLength(6);
    expect(switcherApps(t, "id.trainmeet.se", ["tkl"])[0]?.href).toBe("https://tkl.trainmeet.se");
    expect(switcherApps(t, "id.trainmeet.se.example.org").every((a) => !a.href)).toBe(true);
  });
});

describe("removing the account (KONTO-31, ID7, ID13)", () => {
  const plan = { clubs_removed: [{ id: club.id, name: "Kims egen bana" }], clubs_blocking: [] };

  it("offers the file first, says what goes, and asks for the word", () => {
    const html = render({ route: { page: "remove" }, data: { removal: plan } });
    expect(html).toContain("Ta bort mitt konto");
    expect(html).toContain('href="/api/id/1/account/export" download=""');
    expect(html).toContain("Klubbarna där du är ensam tas också bort, med sina träffar, sin vagnpark och sina moduler: Kims egen bana.");
    expect(html).toContain("dina uppgifter från TrainMeet ID, Catalog och CAD");
    expect(html).toContain("dina stationer i TKL i molnet");
    expect(html).toContain("Foton och ritningar på dina moduler hämtar du i CAD.");
    expect(html).toContain("Dina moduler med foton och ritningar, och dina anläggningar.");
    expect(html).toContain("Dina stationer i molnet, med alla versioner.");
    expect(html).toContain("Du loggas ut från anslutna Hubbar");
    expect(html).toContain("Trafikhändelser finns kvar i körloggen");
    expect(html).toContain("Skriv TA BORT för att bekräfta");
    expect(html.match(/<button[^>]*type="submit"[^>]*>Ta bort mitt konto/)?.[0]).toContain("disabled");
  });

  it("stops while the person is a club's only administrator among others", () => {
    const html = render({ route: { page: "remove" }, data: { removal: { clubs_removed: [], clubs_blocking: [{ id: club.id, name: "Västby MJK" }] } } });
    expect(html).toContain("Ge administratörsrollen till någon annan först i: Västby MJK.");
    expect(html).toContain('role="alert"');
  });

  it("lets the admin give the role to a member, and says when the account is gone", () => {
    const page: ClubPage = {
      club,
      members: [
        { person: { id: kim.id, name: "Kim Ek", initials: "KE" }, role: "admin", since: at },
        { person: sara, role: "member", since: at },
      ],
      invitations: [],
    };
    const html = render({ route: { page: "club", id: club.id }, data: { club: page } });
    expect(html).toContain('aria-label="Gör till administratör: Sara Holm"');
    expect(html).not.toContain("Gör till medlem: Kim Ek");
    const gone = render({ session: { account: null, logout_url: null, apps: [], owner: false }, search: "?borttaget=1" });
    const pending = render({ session: { account: null, logout_url: null, apps: [], owner: false }, search: "?borttaget=vantar" });
    expect(pending).toContain("försöker igen automatiskt");
    expect(pending).not.toContain("har tagits bort");
    expect(gone).toContain("Ditt konto är borttaget");
  });
});
