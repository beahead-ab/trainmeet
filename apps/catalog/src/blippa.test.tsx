import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TripSummary, Vehicle } from "./api";
import type { Ctx } from "./common";
import { text } from "./i18n";
import { isIos, nfcAllowed } from "./nfc";
import { PlacesView } from "./PlacesPage";
import { afterLinking, isSerialNumber, MiniCardView } from "./TagPage";
import { lastTapped, TapView, tripStepNow } from "./TapPage";
import { Notices, WritePanel } from "./VehicleCard";

const ctx: Ctx = { t: (key, vars) => text("sv", key, vars), language: "sv" };
const account = { id: "8a3e1f0c-1111-5222-8333-944455556666", name: "Provkonto A", initials: "PA" };
const card = { litt: "Hbis", number: "2253", kind: "freight_wagon" as const, operator: "Green Cargo", scale: "H0", thumbnail: null };
const VEHICLE = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

describe("Blippa (CAT-114, CAT-117, CAT-119)", () => {
  const view = (reader: "nfc" | "ios" | "none", scanning = false, logged: typeof account | null = account) =>
    renderToStaticMarkup(<TapView ctx={ctx} account={logged} simulated={false} reader={reader} scanning={scanning} recent={[]} error={null} />);

  it("says to hold the phone to the tag, and starts reading on Android", () => {
    expect(view("nfc")).toContain("<h1>Håll telefonen mot taggen</h1>");
    expect(view("nfc")).toContain("På träffen bockas fordonet av i packlistan. Annars öppnas kortet.");
    expect(view("nfc")).toContain(">Börja blippa<");
    expect(view("nfc", true)).toContain("cat-ring laser");
    expect(view("nfc", true)).toContain("Läser …");
    expect(view("nfc", true)).toContain(">Sluta<");
  });

  it("explains the iPhone's own reader, and Safari's own login", () => {
    expect(view("ios")).toContain("iPhone läser bara taggar som redan bär adressen");
    expect(view("ios", false, null)).toContain("Safari och Catalog på hemskärmen har var sin inloggning.");
    expect(view("ios")).not.toContain("Börja blippa");
  });

  it("says when the browser cannot read NFC", () => {
    expect(view("none")).toContain("Den här webbläsaren kan inte läsa NFC-taggar.");
  });

  it("reads at once when the phone already lets Catalog read NFC", async () => {
    const permissions = (state: string) => ({ query: async () => ({ state }) });
    expect(await nfcAllowed(permissions("granted"))).toBe(true);
    expect(await nfcAllowed(permissions("prompt"))).toBe(false);
    expect(await nfcAllowed(undefined)).toBe(false);
    expect(await nfcAllowed({ query: async () => Promise.reject(new TypeError("nfc")) })).toBe(false);
  });

  it("offers the QR code instead: the phone's camera, or the address by hand (CAT-114)", () => {
    expect(view("nfc")).toMatch(/<summary[^>]*>Skanna QR-kod i stället<\/summary>/);
    expect(view("nfc")).toContain("Öppna telefonens kamera och rikta den mot QR-koden");
    expect(view("nfc")).toContain("Taggens adress eller serienummer");
  });

  it("lists the owner's own vehicles last tapped at the meet, with where they stand and when (CAT-182)", () => {
    const out = (id: string, at: string, tapped: boolean, spot = "") =>
      ({ id, litt: "Hbis", number: id, state: "at_meet", place_name: null, trip: { meet: "m1", name: "Gårdsjöträffen", spot, at, tapped } }) as unknown as Vehicle;
    const home = { id: "9", litt: "Rc6", number: "1391", state: "home", trip: null } as unknown as Vehicle;
    const list = [out("1", "2026-12-24T10:00:00Z", true), out("2", "2026-12-24T11:00:00Z", false), home, out("3", "2026-12-24T12:00:00Z", true, "Gårdsjö, spår 3")];
    expect(lastTapped(list).map((vehicle) => vehicle.id)).toEqual(["3", "1"]);
    const html = renderToStaticMarkup(<TapView ctx={ctx} account={account} simulated={false} reader="nfc" scanning={false} recent={lastTapped(list)} error={null} />);
    expect(html).toContain("Senast blippat");
    expect(html).toContain("På träffen · Gårdsjö, spår 3");
    expect(html).toContain('href="/fordon/3"');
    expect(view("nfc")).not.toContain("Senast blippat");
  });

  it("ticks in the meet under way, and opens the card otherwise (CAT-176)", () => {
    const now = new Date(2026, 11, 25, 12);
    const meet = (change: Partial<TripSummary>): TripSummary =>
      ({ id: "m1", name: "Julträffen", date: "2026-12-25", archived_at: null, created_at: "2026-12-01T00:00:00Z", template_of: null, vehicles: 2, done: { pack: 2, arrive: 0, home: 0 }, step: "arrive", ...change }) as TripSummary;
    expect(tripStepNow([meet({})], now)).toEqual({ trip: meet({}), step: "arrive" });
    expect(tripStepNow([meet({ date: "2026-12-26" })], now)).toBeNull();
    expect(tripStepNow([meet({ archived_at: "2026-12-25T08:00:00Z" })], now)).toBeNull();
    expect(tripStepNow([meet({ vehicles: 0 })], now)).toBeNull();
    // Everything stands on the layout and nobody has begun to go home: a tap looks at the card.
    expect(tripStepNow([meet({ step: "home", done: { pack: 2, arrive: 2, home: 0 } })], now)).toBeNull();
    expect(tripStepNow([meet({ date: "2026-12-24", step: "home", done: { pack: 2, arrive: 2, home: 1 } })], now)?.step).toBe("home");
    const later = meet({ id: "m2", date: "2026-12-25" });
    expect(tripStepNow([meet({ date: "2026-11-01" }), later], now)?.trip.id).toBe("m2");
  });

  it("says what was ticked, with the way to the card and the list", () => {
    const html = renderToStaticMarkup(
      <TapView ctx={ctx} account={account} simulated={false} reader="nfc" scanning recent={[]} error={null} ticked={{ id: VEHICLE, title: "Hbis 2253", step: "arrive", meet: "m1", name: "Julträffen" }} />,
    );
    expect(html).toContain("Hbis 2253 är bockat: På plats.");
    expect(html).toContain(`href="/fordon/${VEHICLE}"`);
    expect(html).toContain('href="/traffar/m1"');
    expect(html).toContain('role="status"');
  });

  it("knows an iPhone", () => {
    expect(isIos("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(true);
    expect(isIos("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140")).toBe(false);
  });
});

describe("writing the address on the tag (CAT-118)", () => {
  it("is offered on Android after linking a physical tag, not a simulated one or a QR label", () => {
    expect(afterLinking(VEHICLE, "04a1b2c3d4e5f6", true)).toBe(`/fordon/${VEHICLE}?skriv=04a1b2c3d4e5f6`);
    expect(afterLinking(VEHICLE, "04a1b2c3d4e5f6", false)).toBe(`/fordon/${VEHICLE}`);
    expect(afterLinking(VEHICLE, "6f1d2c1e-6a43-4b8e-9c5a-0c3a7d4f9b21", true)).toBe(`/fordon/${VEHICLE}`);
    expect(isSerialNumber("qabcdefghjk2")).toBe(false);
    expect(isSerialNumber("04:A1:B2:C3")).toBe(true);
  });

  it("asks to hold the tag to the phone again, and says when it is done", () => {
    const address = "https://trainmeet.app/t/04a1b2c3d4e5f6";
    expect(renderToStaticMarkup(<WritePanel t={ctx.t} address={address} state="ready" />)).toContain("Håll taggen mot telefonen igen");
    expect(renderToStaticMarkup(<WritePanel t={ctx.t} address={address} state="done" />)).toContain("Adressen är skriven på taggen.");
    expect(renderToStaticMarkup(<WritePanel t={ctx.t} address={address} state="failed" />)).toContain("Adressen gick inte att skriva.");
  });
});

describe("Säg till ägaren (CAT-113)", () => {
  it("lets someone logged in tell the owner, and asks others to log in", () => {
    const logged = renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "private", card }} loggedIn />);
    expect(logged).toContain("Står den kvar någonstans?");
    expect(logged).toContain("Var står fordonet?");
    expect(logged).toMatch(/<button type="submit" class="tm-knapp primar"[^>]*>Säg till ägaren</);
    expect(logged).toContain("du får inte veta vem ägaren är");
    expect(renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "private", card }} />)).toContain("Logga in för att säga till ägaren");
    expect(renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "private", card }} loggedIn told />)).toContain("Ägaren har fått beskedet.");
  });

  it("shows the owner what someone said, without who", () => {
    const vehicle = { notices: [{ id: "n1", text: "Står på spår 3", at: "2026-11-15T12:00:00Z" }] } as unknown as Vehicle;
    const html = renderToStaticMarkup(<Notices ctx={ctx} vehicle={vehicle} />);
    expect(html).toContain("Någon sa till");
    expect(html).toContain("«Står på spår 3»");
  });
});

describe("Visa mitt namn (CAT-101)", () => {
  it("is a switch, off from the start", () => {
    const html = renderToStaticMarkup(<PlacesView ctx={ctx} places={[]} vehicles={[]} error={null} settings={{ show_name: false, default_scale: "", label_mark: "" }} />);
    expect(html).toContain('role="switch"');
    expect(html).toContain("Visa mitt namn när någon blippar mina fordon");
    expect(html).not.toContain("checked");
  });
});
