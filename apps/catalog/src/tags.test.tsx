import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Vehicle } from "./api";
import type { Ctx } from "./common";
import { text } from "./i18n";
import { linkable, MiniCardView, slotOf, UnknownView } from "./TagPage";
import { TagSection } from "./VehicleCard";

const ctx: Ctx = { t: (key, vars) => text("sv", key, vars), language: "sv" };
const NOW = "2026-11-15T12:00:00Z";
const account = { id: "8a3e1f0c-1111-5222-8333-944455556666", name: "Provkonto A", initials: "PA" };
const card = { litt: "Hbis", number: "2253", kind: "freight_wagon" as const, operator: "Green Cargo", scale: "H0", thumbnail: null };

function vehicle(change: Partial<Vehicle> = {}): Vehicle {
  return {
    id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
    version: 1,
    status: "ready",
    kind: "freight_wagon",
    litt: "Hbis",
    number: "2253",
    operator: "",
    epoch: "",
    scale: "",
    maker: "",
    article_number: "",
    note: "Privat anteckning",
    dcc_address: "",
    functions: [],
    place: null,
    place_name: null,
    state: "home",
    lending: null,
    evn: null,
    field_sources: {},
    tags: [],
    tagged: false,
    picture: null,
    prototype: null,
    trip: null,
    created_at: NOW,
    updated_at: NOW,
    ...change,
  };
}

describe("someone else's vehicle", () => {
  it("shows exactly the mini card, without the owner", () => {
    const html = renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "private", card }} />);
    expect(html).toContain("Blippat · inte ditt");
    expect(html).toContain("<h1>Hbis 2253</h1>");
    expect(html).toContain("Minikortet: det alla ser. Ägaren visas inte.");
    expect(html).toContain("<dt>Bolag</dt><dd>Green Cargo</dd>");
    expect(html).toContain("<dt>Slag</dt><dd>Godsvagn</dd>");
    expect(html).toContain("<dt>Skala</dt><dd>H0</dd>");
    expect(html).not.toContain("<dt>Nummer</dt>");
    expect(html).not.toContain("<dt>Ägare</dt>");
    expect(html).not.toContain("<img");
  });

  it("has the whole number in its own row when the name is short", () => {
    const html = renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "private", card: { ...card, number: "21 74 245 2 253-0" } }} />);
    expect(html).toContain("<h1>Hbis 2253</h1>");
    expect(html).toContain('<dt>Nummer</dt><dd class="tm-mono">21 74 245 2 253-0</dd>');
  });

  it("shows the thumbnail when the vehicle has a picture (CAT-100)", () => {
    const html = renderToStaticMarkup(
      <MiniCardView t={ctx.t} found={{ outcome: "private", card: { ...card, thumbnail: "/api/catalog/1/tags/04a1b2c3d4e5f6/miniatyr" } }} />,
    );
    expect(html).toContain('src="/api/catalog/1/tags/04a1b2c3d4e5f6/miniatyr"');
    expect(html).not.toContain("Privat");
  });

  it("shows the owner's name when the owner shows it", () => {
    const html = renderToStaticMarkup(<MiniCardView t={ctx.t} found={{ outcome: "shared", owner_name: "Provkonto A", card }} />);
    expect(html).toContain("<dt>Ägare</dt><dd>Provkonto A</dd>");
    expect(html).toContain("Ägaren har valt att visa sitt namn.");
  });
});

describe("an unknown tag", () => {
  const nfc = { assignment: "11111111-1111-4111-8111-111111111111", tag: "22222222-2222-4222-8222-222222222222", uid: "04d4e5f6", name: "NFC D4E5F6", kind: "nfc" as const, address: "https://trainmeet.app/t/04d4e5f6", linked_at: NOW };
  const view = (change: Partial<Parameters<typeof UnknownView>[0]> = {}) =>
    renderToStaticMarkup(<UnknownView ctx={ctx} uid="04a1b2c3" account={account} pending={null} vehicles={[]} chosen={null} ask={null} error={null} {...change} />);

  it("asks a visitor to log in and comes back to the tag (CAT-103, CAT-106)", () => {
    const html = view({ account: null });
    expect(html).toContain("Taggen är inte kopplad till något fordon.");
    expect(html).toContain('href="/logga-in?next=%2Ft%2F04a1b2c3"');
    expect(html).not.toContain("Nytt fordon");
  });

  it("offers the owner's vehicles without a tag, or a new vehicle (CAT-105)", () => {
    const zans = vehicle({ id: "2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", litt: "Zans", number: "0412" });
    const html = view({ vehicles: [vehicle(), zans], chosen: zans.id });
    expect(html).toContain("<h1>En ny tagg</h1>");
    expect(html).toContain("trainmeet.app/t/04a1b2c3");
    expect(html).toContain('href="/fordon/nytt?tagg=04a1b2c3"');
    expect(html).toContain("Nytt fordon med den här taggen");
    expect(html).toMatch(/<input type="radio"[^>]*checked=""[^>]*value="2b9d6bcd/);
    expect(html).toContain("utan tagg · koppla hit");
    expect(html).toContain("Koppla till Zans 0412");
  });

  it("starts with the vehicle that waits for a tag (CAT-94)", () => {
    const pending = { vehicle_id: vehicle().id, title: "Hbis 2253", replace: null, expires_at: NOW };
    const other = vehicle({ id: "2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", litt: "Zans", number: "0412" });
    expect(linkable([other, vehicle()], "04a1b2c3", pending).map((v) => v.litt)).toEqual(["Hbis", "Zans"]);
    expect(view({ pending, vehicles: [other, vehicle()], chosen: vehicle().id })).toContain("Koppla till Hbis 2253");
  });

  it("puts the vehicles without a tag of this kind first, and keeps the drafts out", () => {
    const tagged = vehicle({ id: "3", litt: "Rc6", number: "1391", tags: [nfc] });
    const draft = vehicle({ id: "4", status: "draft" });
    expect(linkable([tagged, draft, vehicle()], "04a1b2c3", null).map((v) => v.litt)).toEqual(["Hbis", "Rc6"]);
    // The QR label has a place of its own, so a vehicle with an NFC tag has none of this kind.
    expect(linkable([tagged], "qabcdefghjk2", null)).toHaveLength(1);
    const html = view({ vehicles: [tagged], chosen: "3" });
    expect(html).toContain("har NFC D4E5F6");
  });

  it("asks before it links (CAT-83)", () => {
    expect(view({ vehicles: [vehicle()], chosen: vehicle().id, ask: { vehicle: vehicle(), replace: nfc } })).toContain("Hbis 2253 har redan NFC D4E5F6. Ersätta den med den här taggen?");
  });

  it("has a search field when the vehicles are many", () => {
    const many = Array.from({ length: 9 }, (_, n) => vehicle({ id: `v${n}`, number: `100${n}` }));
    expect(view({ vehicles: many })).toContain('type="search"');
    expect(view({ vehicles: many }).match(/type="radio"/g)).toHaveLength(6);
    expect(view({ vehicles: many.slice(0, 3) })).not.toContain('type="search"');
  });

  it("never offers a hidden vehicle after a search is cleared (CAT-83)", () => {
    const many = Array.from({ length: 8 }, (_, n) => vehicle({ id: `v${n}`, number: `100${n}` }));
    const first = view({ vehicles: many, chosen: "v0" });
    expect(first).toContain("Koppla till Hbis 1000");
    const hidden = view({ vehicles: many, chosen: "v7" });
    expect(hidden).not.toContain("Koppla till");
    expect(hidden).not.toContain("1007");
    expect(hidden).not.toContain("checked=");
  });

  it("says so when there is no vehicle to link", () => {
    expect(view()).toContain("Du har inga klara fordon att koppla taggen till.");
  });

  it("knows a QR label's slot from an NFC tag's", () => {
    expect(slotOf("qabcdefghjk2")).toBe("qr");
    expect(slotOf("04a1b2c3d4e5f6")).toBe("nfc");
    expect(slotOf("6f1d2c1e-6a43-4b8e-9c5a-0c3a7d4f9b21")).toBe("nfc");
  });
});

describe("the tag on the card (CAT-97)", () => {
  const tag = {
    assignment: "11111111-1111-4111-8111-111111111111",
    tag: "22222222-2222-4222-8222-222222222222",
    uid: "04a1b2c3d4e5f6",
    name: "NFC D4E5F6",
    kind: "nfc" as const,
    address: "https://trainmeet.app/t/04a1b2c3d4e5f6",
    linked_at: NOW,
  };

  it("offers Koppla tagg and a QR label when there is none", () => {
    const html = renderToStaticMarkup(<TagSection ctx={ctx} vehicle={vehicle()} pending={null} />);
    expect(html).toContain("Ingen tagg än.");
    expect(html).toContain(">Koppla tagg<");
    expect(html).toContain(">Skapa QR-etikett<");
  });

  it("shows the tag's kind, name, address and date, with Ersätt and Koppla bort", () => {
    const html = renderToStaticMarkup(<TagSection ctx={ctx} vehicle={vehicle({ tags: [tag] })} pending={null} />);
    expect(html).toContain("NFC-tagg");
    expect(html).toContain("NFC D4E5F6");
    expect(html).toContain("trainmeet.app/t/04a1b2c3d4e5f6");
    expect(html).toContain("Kopplad 15 november.");
    expect(html).toContain(">Ersätt tagg<");
    expect(html).toContain(">Koppla bort<");
    expect(html).not.toContain(">Koppla tagg<");
  });

  it("says the vehicle waits for a tag, and a draft cannot get one", () => {
    const pending = { vehicle_id: vehicle().id, title: "Hbis 2253", replace: null, expires_at: NOW };
    expect(renderToStaticMarkup(<TagSection ctx={ctx} vehicle={vehicle()} pending={pending} />)).toContain("väntar på en tagg i 10 minuter");
    expect(renderToStaticMarkup(<TagSection ctx={ctx} vehicle={vehicle({ status: "draft" })} pending={null} />)).toContain("Spara fordonet som klart");
  });
});
