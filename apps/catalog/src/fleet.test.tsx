import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { qrAddress, statusFor, workIn, type Vehicle, type VehicleList } from "./api";
import type { Ctx } from "./common";
import { title } from "./common";
import { text } from "./i18n";
import { LendView } from "./LendPage";
import { PlacesView } from "./PlacesPage";
import { CardView, evnLine, eventText } from "./VehicleCard";
import { EMPTY, FormView, outgoing } from "./VehicleForm";
import { VehiclesView } from "./VehiclesPage";

const ctx = (language: "sv" | "en" = "sv"): Ctx => ({ t: (key, vars) => text(language, key, vars), language });
const account = { id: "8a3e1f0c-1111-5222-8333-944455556666", name: "Provkonto A", initials: "PA" };
const NOW = "2026-11-15T12:00:00Z";

function vehicle(change: Partial<Vehicle> = {}): Vehicle {
  return {
    id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
    version: 1,
    status: "ready",
    kind: "freight_wagon",
    litt: "Hbis",
    number: "21 74 245 2 253-0",
    operator: "Green Cargo",
    epoch: "V",
    scale: "H0",
    maker: "",
    article_number: "",
    note: "",
    dcc_address: "",
    functions: [],
    place: "5f0c7a2e-0000-4000-8000-000000000001",
    place_name: "Låda 3",
    state: "home",
    lending: null,
    evn: { text: "21 74 245 2 253-0", interop: "21", country: "74", country_letters: "S", serial: "245 2 253", check: 0, given: 0, valid: true },
    field_sources: { litt: "owner" },
    tagged: false,
    picture: null,
    prototype: null,
    legacy: {},
    created_at: NOW,
    updated_at: NOW,
    ...change,
  };
}

function list(vehicles: Vehicle[]): VehicleList {
  const counts = { home: 0, packed: 0, at_meet: 0, lent: 0 };
  for (const v of vehicles) counts[v.state] += 1;
  return { vehicles, counts, total: vehicles.length };
}

const t = ctx().t;

describe("the fleet", () => {
  it("lists the vehicles with EVN and place, and counts per state", () => {
    const lent = vehicle({ id: "2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", litt: "Gbs", number: "3112", state: "lent", lending: { to: "Olle", since: NOW, until: null }, evn: null });
    const html = renderToStaticMarkup(
      <VehiclesView ctx={ctx()} account={account} list={list([vehicle(), lent])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain("Vagnparken · Provkonto A");
    expect(html).toContain("2 fordon.");
    expect(html).toContain("Hbis 21 74 245 2 253-0");
    expect(html).toContain("Godsvagn · Green Cargo · H0");
    expect(html).toContain("Låda 3");
    expect(html).toContain("Utlånad");
    expect(html).toContain("Olle");
    expect(html).toMatch(/Utlånade <span class="cat-antal">1<\/span>/);
    expect(html).toContain('href="/fordon/nytt"');
    expect(html).toContain('href="/platser"');
    expect(html).toContain('aria-label="Skala"');
    expect(html).toContain("Alla skalor");
    expect(html).toContain('aria-label="Plats"');
    expect(html).toContain("Alla platser");
    expect(html).toContain('aria-label="Tagg"');
    expect(html).toContain("Har tagg");
    expect(html).toContain("Ingen tagg");
  });

  it("says when nothing matches, and offers to move what is selected", () => {
    const selected = new Map([["x", { litt: "Hbis", number: "2253" }], ["y", { litt: "Zans", number: "0412" }]]);
    const html = renderToStaticMarkup(
      <VehiclesView ctx={ctx()} account={account} list={list([])} q="Rc6" state={null} group="engines" selected={selected} error={null} />,
    );
    expect(html).toContain("Inga fordon passar sökningen.");
    expect(html).toContain("Flytta 2 valda");
    expect(html).toContain("2 valda syns inte i listan.");
    expect(html).toContain("Avmarkera Hbis 2253");
    expect(html).toContain("Avmarkera Zans 0412");
    expect(html).toContain('href="/fordon/etiketter?fordon=x,y"');
    expect(html).toContain("Rensa urval");
    expect(html).toMatch(/aria-pressed="true"[^>]*>Lok</);
  });

  it("identifies a filtered vehicle only for its owner and keeps the number intact", () => {
    const selected = new Map([["x", { litt: "Zans", number: "0412" }]]);
    const render = (right: Ctx["right"]) => renderToStaticMarkup(
      <VehiclesView ctx={{ ...ctx("en"), right }} account={account} list={list([])} q="Rps" state={null} group="all" selected={selected} error={null} />,
    );
    expect(render("owner")).toContain("Deselect Zans 0412");
    expect(render("owner")).toContain("Move 1 selected vehicle");
    expect(render("owner")).toContain("Print label for 1 selected vehicle");
    for (const right of ["view", "edit"] as const) expect(render(right)).not.toMatch(/Zans|0412|Deselect|fordon=x/);
  });

  it("shows each active tag kind only to the owner, without tag identifiers or stale actions", () => {
    const tag = { assignment: "a", tag: "t", name: "Privat namn", uid: "privatuid", address: "https://trainmeet.app/t/privatuid", linked_at: NOW };
    const item = vehicle({ tagged: true, tags: [
      { ...tag, kind: "nfc" }, { ...tag, assignment: "b", kind: "qr" },
    ] });
    const render = (right: Ctx["right"]) => renderToStaticMarkup(
      <VehiclesView ctx={{ ...ctx(), right }} account={account} list={list([item])} q="" state={null} group="all" selected={new Map([[item.id, item]])} error={null} />,
    );
    const own = render("owner");
    expect(own).toContain("NFC-tagg");
    expect(own).toContain("QR-etikett");
    expect(own).not.toMatch(/privatuid|Privat namn|syns inte i listan/);
    for (const right of ["view", "edit"] as const) {
      const shared = render(right);
      expect(shared).toContain("Har tagg");
      expect(shared).not.toMatch(/NFC-tagg|QR-etikett|privatuid|Privat namn|Flytta 1 vald|Rensa urval|type="checkbox"/);
    }
  });

  it("names a draft without litt and number", () => {
    expect(title(t, { litt: "", number: "" })).toBe("Utkast utan namn");
    expect(title(t, { litt: "Rc6", number: "1340" })).toBe("Rc6 1340");
  });
});

describe("the card", () => {
  it("shows the core fields, the EVN with its check digit and where the vehicle is", () => {
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle()} events={[]} error={null} />);
    expect(html).toContain("Fordonskortet");
    expect(html).toContain("21 74 245 2 253-0");
    expect(html).toContain("kontrollsiffran stämmer");
    expect(html).toContain("Hemma i Låda 3");
    expect(html).toContain(">Låna ut<");
    expect(html).toContain("Ta bort fordonet");
    expect(html).not.toContain("DCC-adress");
  });

  it("reports a wrong painted check digit and never corrects the number", () => {
    const wrong = vehicle({ number: "21 74 245 2 253-9", evn: { ...vehicle().evn!, given: 9, valid: false } });
    expect(evnLine(t, wrong)).toEqual({ value: "21 74 245 2 253-0", note: "Kontrollsiffran stämmer inte. Den ska vara 0.", kind: "wrong" });
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={wrong} events={[]} error={null} />);
    expect(html).toContain("Hbis 21 74 245 2 253-9");
  });

  it("shows a lent vehicle with the borrower, the place it lives and Tillbaka", () => {
    const lent = vehicle({ state: "lent", lending: { to: "Olle", since: NOW, until: "2026-12-01" } });
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={lent} events={[]} error={null} />);
    expect(html).toContain("Till Olle sedan 15 november.");
    expect(html).toContain("Tillbaka senast 1 december.");
    expect(html).toContain("Bor annars i Låda 3.");
    expect(html).toContain(">Tillbaka<");
    expect(html).not.toContain(">Låna ut<");
  });

  it("shows the DCC address and functions for a locomotive", () => {
    const engine = vehicle({ kind: "locomotive", litt: "Rc6", number: "1340", dcc_address: "1340", functions: [{ number: 0, name: "Ljus" }], evn: null });
    const html = renderToStaticMarkup(<CardView ctx={ctx("en")} vehicle={engine} events={[]} error={null} />);
    expect(html).toContain("DCC address");
    expect(html).toContain("F0 Ljus");
    expect(html).toContain("No EVN in the number.");
  });

  it("shows the old fields from TrainCatalog read-only, and nothing for a vehicle made here", () => {
    const moved = vehicle({ legacy: { Benämning: "Hbis med skjutväggar", "L ö b": "14,5 m", RIV: "Ja" } });
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={moved} events={[]} error={null} />);
    expect(html).toContain("Från gamla TrainCatalog");
    expect(html).toContain("De går inte att ändra här.");
    expect(html).toMatch(/<th scope="row">L ö b<\/th><td>14,5 m<\/td>/);
    expect(html).toMatch(/<th scope="row">Benämning<\/th><td>Hbis med skjutväggar<\/td>/);
    expect(html).not.toMatch(/<input|<textarea/);
    expect(renderToStaticMarkup(<CardView ctx={ctx("en")} vehicle={moved} events={[]} error={null} />)).toContain("From the old TrainCatalog");
    for (const plain of [vehicle(), vehicle({ legacy: undefined })]) {
      expect(renderToStaticMarkup(<CardView ctx={ctx()} vehicle={plain} events={[]} error={null} />)).not.toContain("Från gamla TrainCatalog");
    }
  });

  it("tells the history in words", () => {
    expect(eventText(t, { at: NOW, state: "lent", place_name: "Låda 3", lent_to: "Olle", meet_name: null })).toBe("Utlånad till Olle");
    expect(eventText(t, { at: NOW, state: "home", place_name: "Låda 3", lent_to: null, meet_name: null })).toBe("Hemma i Låda 3");
    expect(eventText(t, { at: NOW, state: "home", place_name: null, lent_to: null, meet_name: null })).toBe("Hemma");
  });

  it("names the meet when the trip moved the vehicle (CAT-182)", () => {
    expect(eventText(t, { at: NOW, state: "packed", place_name: "Låda 3", lent_to: null, meet_name: "Höstträffen" })).toBe("Packad · Höstträffen");
    expect(eventText(t, { at: NOW, state: "home", place_name: "Låda 3", lent_to: null, meet_name: "Höstträffen" })).toBe("Hemma i Låda 3 · Höstträffen");
  });
});

describe("adding and changing", () => {
  it("is ready only with a kind and a litt or number, otherwise a draft", () => {
    expect(statusFor(EMPTY)).toBe("draft");
    expect(statusFor({ ...EMPTY, kind: "other" })).toBe("draft");
    expect(statusFor({ ...EMPTY, kind: "other", number: " 7 " })).toBe("ready");
    expect(statusFor({ ...EMPTY, litt: "Hbis" })).toBe("draft");
  });

  it("sends no DCC for a wagon, and no function without a name", () => {
    const sent = outgoing({ ...EMPTY, kind: "freight_wagon", litt: "Hbis", dcc_address: "3", functions: [{ number: 0, name: "Ljus" }] });
    expect(sent).toMatchObject({ status: "ready", dcc_address: "", functions: [] });
    const engine = outgoing({ ...EMPTY, kind: "locomotive", litt: "Rc6", dcc_address: "1340", functions: [{ number: 0, name: "Ljus" }, { number: 1, name: " " }] });
    expect(engine.functions).toEqual([{ number: 0, name: "Ljus" }]);
  });

  it("has a label for every field and the draft hint", () => {
    const html = renderToStaticMarkup(
      <FormView ctx={ctx()} fields={EMPTY} places={[]} heading="Lägg till fordon" crumb="Lägg till fordon" busy={false} error={null} backHref="/fordon" />,
    );
    for (const label of ["Slag", "Littera", "Nummer", "Bolag", "Epok", "Skala", "Tillverkare", "Artikelnummer", "Plats", "Anteckning"]) {
      expect(html).toMatch(new RegExp(`<label for="[^"]+">${label}</label>`));
    }
    expect(html).toContain("sparas som utkast");
    expect(html).not.toContain("DCC-adress");
    const engine = renderToStaticMarkup(
      <FormView ctx={ctx()} fields={{ ...EMPTY, kind: "locomotive" }} places={[]} heading="x" crumb="x" busy={false} error={null} backHref="/fordon" />,
    );
    expect(engine).toContain("DCC-adress");
    expect(engine).toContain("Lägg till funktion");
  });
});

describe("lending and the places", () => {
  it("lends to a typed name, and only a ready vehicle at home", () => {
    const html = renderToStaticMarkup(<LendView ctx={ctx()} vehicle={vehicle()} name="Olle" until="" busy={false} error={null} />);
    expect(html).toContain("Låna ut till Olle");
    expect(html).toContain("låntagaren får inget i Catalog");
    const draft = renderToStaticMarkup(<LendView ctx={ctx()} vehicle={vehicle({ status: "draft" })} name="Olle" until="" busy={false} error={null} />);
    expect(draft).toContain("Bara ett klart fordon som är hemma kan lånas ut.");
  });

  it("shows the places with how many are at home, and what is lent out", () => {
    const places = [{ id: "5f0c7a2e-0000-4000-8000-000000000001", name: "Låda 3", vehicles_home: 0, vehicles: 3 }];
    const lent = [vehicle({ litt: "Gbs", number: "3112", state: "lent", lending: { to: "Olle", since: NOW, until: null } })];
    const html = renderToStaticMarkup(<PlacesView ctx={ctx()} places={places} lent={lent} error={null} />);
    expect(html).toContain("Var fordonen bor");
    expect(html).toContain("Låda 3");
    expect(html).toContain("0 av 3");
    expect(html).toContain("Gbs 3112");
    expect(html).toContain("Till Olle sedan 15 november.");
    expect(html).toContain("Ny plats");
  });
});

describe("a fleet shared with someone (#49)", () => {
  const shared = (right: "view" | "edit"): Ctx => ({ ...ctx(), right, fleetTitle: "Vagnparken · Provkonto A" });

  it("shows the owner the button to share the fleet in ID, and the places", () => {
    const html = renderToStaticMarkup(
      <VehiclesView ctx={{ ...ctx(), shareUrl: "https://test.id.trainmeet.app/vagnparker/a" }} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain('href="https://test.id.trainmeet.app/vagnparker/a"');
    expect(html).toContain("Dela vagnparken");
    expect(html).toContain('type="checkbox"');
  });

  it("to look: whose fleet it is, and nothing to add, move or share", () => {
    const html = renderToStaticMarkup(
      <VehiclesView ctx={{ ...shared("view"), shareUrl: "https://x" }} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain("Vagnparken · Provkonto A");
    expect(html).not.toContain("Dela vagnparken");
    expect(html).not.toContain("Lägg till");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain(">Platser<");
  });

  it("to edit: add a vehicle, but the card keeps the owner's things to the owner", () => {
    const html = renderToStaticMarkup(
      <VehiclesView ctx={shared("edit")} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain(">Lägg till för hand<");
    expect(html).not.toContain("Lägg till med foto"); // the AI reading is the owner's (CAT-46)
    const card = renderToStaticMarkup(<CardView ctx={shared("edit")} vehicle={vehicle({ tagged: true, tags: [] })} events={[]} error={null} />);
    expect(card).toContain(">Ändra<");
    expect(card).toContain("Fordonet har en tagg. Bara ägaren ser den."); // CAT-47
    for (const owners of ["Låna ut", "Flytta", "Ta bort fordonet", "Händelser"]) expect(card).not.toContain(owners);
    const looking = renderToStaticMarkup(<CardView ctx={shared("view")} vehicle={vehicle()} events={[]} error={null} />);
    expect(looking).not.toContain(">Ändra<");
  });

  it("a club's fleet: the administrators do the owner's things and share it (C39)", () => {
    const club: Ctx = { ...ctx(), right: "owner", fleetTitle: "Vagnparken · Västby MJK", shareUrl: "https://id.example/vagnparker/k" };
    const html = renderToStaticMarkup(
      <VehiclesView ctx={club} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain('href="https://id.example/vagnparker/k"');
    expect(html).toContain('type="checkbox"');
    const card = renderToStaticMarkup(<CardView ctx={club} vehicle={vehicle()} events={[]} error={null} />);
    for (const owners of [">Låna ut<", "Ta bort fordonet"]) expect(card).toContain(owners);
  });

  it("asks the club's fleet with the tag's work too", () => {
    workIn("0f0e0d0c-3333-4444-8555-966677778888");
    expect(qrAddress("04A1B2")).toBe("/api/catalog/1/tags/04A1B2/qr.svg?fleet=0f0e0d0c-3333-4444-8555-966677778888");
    workIn(null);
    expect(qrAddress("04A1B2")).toBe("/api/catalog/1/tags/04A1B2/qr.svg");
  });

  it("a new vehicle in someone else's fleet, or in one's own", () => {
    const html = renderToStaticMarkup(<FormView ctx={shared("edit")} fields={EMPTY} places={[]} heading="Nytt" crumb="Nytt" busy={false} error={null} backHref="/fordon" addTo={<p>Lägg fordonet i</p>} />);
    expect(html).toContain("Lägg fordonet i");
    expect(html).not.toContain(text("sv", "fPlace")); // the places are the owner's
  });
});
