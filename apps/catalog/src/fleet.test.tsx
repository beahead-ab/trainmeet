import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { qrAddress, statusFor, workIn, type Place, type Vehicle, type VehicleList } from "./api";
import type { Ctx } from "./common";
import { fleetSummary, title, whenText } from "./common";
import { text } from "./i18n";
import { LendView } from "./LendPage";
import { PlacesView } from "./PlacesPage";
import { CardView, evnLine, eventText } from "./VehicleCard";
import { EMPTY, FormView, outgoing, startFields } from "./VehicleForm";
import { kindsFor, VehiclesView } from "./VehiclesPage";

const ctx = (language: "sv" | "en" = "sv"): Ctx => ({ t: (key, vars) => text(language, key, vars), language });
const account = { id: "8a3e1f0c-1111-5222-8333-944455556666", name: "Provkonto A", initials: "PA" };
const NOW = "2026-11-15T12:00:00Z";

it("filters by one kind without also requesting the whole group (CAT-65)", () => {
  expect(kindsFor("all")).toEqual([]);
  expect(kindsFor("wagons")).toEqual(["freight_wagon", "passenger_coach"]);
  expect(kindsFor("engines")).toEqual(["locomotive", "multiple_unit"]);
  for (const kind of ["locomotive", "multiple_unit", "freight_wagon", "passenger_coach", "other"] as const) {
    expect(kindsFor(kind)).toEqual([kind]);
  }
  const html = renderToStaticMarkup(
    <VehiclesView ctx={ctx("en")} account={account} list={list([])} q="" state={null} group="other" selected={new Map()} error={null} />,
  );
  expect(html).toContain('<option value="other" selected="">Other</option>');
  expect(html).toContain('<option value="passenger_coach">Passenger coach</option>');
  expect(html).not.toMatch(/<div id="fler-filter"[^>]* hidden=""/);
});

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
    trip: null,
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
    expect(html).toContain("2 fordon. Ett är utlånat.");
    expect(html).toContain("<b>Hbis 2253</b>");
    expect(html).toContain("21 74 245 2 253-0");
    expect(html).toContain("Godsvagn · Green Cargo · H0");
    // The phone's row has room for the place alone.
    expect(html).toContain('<span class="cat-hemma"><span class="cat-hemmaord">Hemma · </span>Låda 3</span>');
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

  const trip = { meet: "3c1e5f0a-2222-4333-8444-955566667777", name: "Höstträffen", spot: "Spår 3", at: NOW, tapped: true };

  it("says in words where the vehicles are, with the meet's name", () => {
    const say = (counts: VehicleList["counts"], meet: string | null, language: "sv" | "en" = "sv") =>
      fleetSummary(ctx(language).t, language, { counts, total: Object.values(counts).reduce<number>((sum, n) => sum + (n ?? 0), 0) }, meet);
    expect(say({ home: 2, packed: 1, at_meet: 3, lent: 1 }, "Höstträffen")).toBe("7 fordon. Tre är på Höstträffen, ett är packat och ett är utlånat.");
    expect(say({ home: 2, packed: 1, at_meet: 3, lent: 1 }, "Höstträffen", "en")).toBe("7 vehicles. Three are at Höstträffen, one is packed and one is lent.");
    expect(say({ home: 0, packed: 2, at_meet: 1, lent: 14 }, null)).toBe("17 fordon. Ett är på träffen, två är packade och 14 är utlånade.");
    expect(say({ home: 1, packed: 0, at_meet: 0, lent: 0 }, null)).toBe("1 fordon.");
    expect(say({ home: 4, packed: 0, at_meet: 0, lent: 0 }, null)).toBe("4 fordon. Alla är hemma.");
  });

  it("shows where a vehicle stands at the meet, and which meet it is packed for", () => {
    const html = renderToStaticMarkup(
      <VehiclesView
        ctx={ctx()}
        account={account}
        list={list([vehicle({ state: "at_meet", trip }), vehicle({ id: "x", state: "at_meet", trip: { ...trip, spot: "" } }), vehicle({ id: "y", state: "packed", trip: { ...trip, spot: "" } })])}
        q=""
        state={null}
        group="all"
        selected={new Map()}
        error={null}
      />,
    );
    expect(html).toContain("3 fordon. Två är på Höstträffen och ett är packat.");
    expect(html.match(/<span>Spår 3<\/span>/g)).toHaveLength(1);
    expect(html.match(/<span>Höstträffen<\/span>/g)).toHaveLength(2);
  });

  it("gathers the ways to add in one menu, and folds the filters used now and then", () => {
    const html = renderToStaticMarkup(
      <VehiclesView ctx={ctx()} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toMatch(/<summary class="tm-knapp primar cat-huvudknapp">Lägg till fordon<\/summary>/);
    for (const way of ["Lägg till med foto", "Lägg till flera", "Lägg till för hand"]) expect(html).toContain(`>${way}<`);
    expect(html).toContain('aria-expanded="false" aria-controls="fler-filter">Fler filter<');
    expect(html).toMatch(/<div id="fler-filter"[^>]* hidden="">/);
    const filtered = renderToStaticMarkup(
      <VehiclesView ctx={ctx()} account={account} list={list([vehicle()])} q="" state={null} group="all" scale="H0" selected={new Map()} error={null} />,
    );
    expect(filtered).not.toMatch(/<div id="fler-filter"[^>]* hidden="">/); // a filter in use is seen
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
    expect(html).toContain("Hbis 21 74 245 2 253-9"); // as painted, beside the name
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
    expect(html).toContain('<strong class="tm-mono cat-dccadress">1340</strong>');
    expect(html).toMatch(/<b class="tm-mono">F0<\/b> Ljus/);
    expect(html).toContain("No EVN in the number.");
  });

  it("shows a locomotive's DCC card also when nothing is filled in, and never a wagon's (CAT-66)", () => {
    const empty = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle({ kind: "locomotive" })} events={[]} error={null} />);
    expect(empty).toContain("Fordonskortet · Lok");
    expect(empty).toContain("Ingen DCC-adress ifylld.");
    expect(renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle()} events={[]} error={null} />)).not.toContain("DCC");
  });

  it("says which meet the vehicle is at, where it stands and when it was ticked (CAT-182)", () => {
    const at = "2026-11-14T19:12:00";
    const now = new Date("2026-11-15T12:00:00");
    const trip = { meet: "3c1e5f0a-2222-4333-8444-955566667777", name: "Höstträffen", spot: "Spår 3", at, tapped: true };
    const show = (change: Partial<Vehicle>) => renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle(change)} events={[]} error={null} now={now} />);
    const there = show({ state: "at_meet", trip });
    expect(there).toContain("Höstträffen · Spår 3");
    expect(there).toContain("Blippad in i går 19:12. Bor annars i Låda 3.");
    expect(show({ state: "at_meet", trip: { ...trip, spot: "", tapped: false } })).toContain("Bockad in i går 19:12.");
    const packed = show({ state: "packed", trip: { ...trip, spot: "" } });
    expect(packed).toContain("Packad i går 19:12. Bor annars i Låda 3.");
    expect(packed).toContain(">Höstträffen</h2>");
  });

  it("tells the time as people do: today, yesterday, or the day", () => {
    const now = new Date("2026-11-15T12:00:00");
    expect(whenText(t, "sv", "2026-11-15T09:05:00", now)).toBe("i dag 09:05");
    expect(whenText(t, "sv", "2026-11-14T19:12:00", now)).toBe("i går 19:12");
    expect(whenText(t, "sv", "2026-11-02T19:12:00", now)).toBe("2 nov. 19:12");
    expect(whenText(ctx("en").t, "en", "2026-11-14T19:12:00", now)).toBe("yesterday 19:12");
  });

  it("puts what is not filled in beside the field, not as its value", () => {
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle()} events={[]} error={null} />);
    expect(html).toMatch(/<th scope="row">Modell<\/th><td>tillverkare och artikelnummer<\/td><td class="cat-extra"><span class="cat-under">inte ifyllt<\/span><\/td>/);
    expect(html).toMatch(/<th scope="row">Littera och nummer<\/th><td>Hbis 2253<\/td>/);
  });

  it("has Flytta and Ändra at hand at the bottom on the phone", () => {
    const html = renderToStaticMarkup(<CardView ctx={ctx()} vehicle={vehicle()} events={[]} error={null} />);
    expect(html).toMatch(/<div class="cat-bottenknappar"><button type="button" class="tm-knapp primar">Flytta<\/button><a class="tm-knapp"[^>]*>Ändra<\/a><\/div>/);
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

  it("offers the people in the owner's clubs, and someone else by name (CAT-74)", () => {
    const people = [{ name: "Jon Eriksson", club: "Västby MJK" }, { name: "Sara Holm", club: "Västby MJK" }];
    const show = (name: string, other: boolean, found = people) =>
      renderToStaticMarkup(<LendView ctx={ctx()} vehicle={vehicle()} people={found} other={other} name={name} until="" busy={false} error={null} />);
    const chosen = show("Jon Eriksson", false);
    expect(chosen).toMatch(/<input type="radio"[^>]*checked=""[^>]*\/><span class="cat-initialer" aria-hidden="true">JE<\/span><span><b>Jon Eriksson<\/b>/);
    expect(chosen).toContain("Västby MJK");
    expect(chosen).toContain("Någon annan");
    expect(chosen).toContain("Låna ut till Jon Eriksson");
    expect(chosen).not.toContain(">Namn</label>");
    const other = show("Olle", true);
    expect(other).toContain(">Namn</label>");
    expect(other).toContain('value="Olle"');
    // Without clubmates in ID there is only the name to write.
    const alone = show("", false, []);
    expect(alone).toContain(">Till vem?</label>");
    expect(alone).not.toContain('type="radio"');
    expect(alone).not.toContain("kommer att stå här");
  });

  const place = (change: Partial<Place> = {}): Place => ({ id: "5f0c7a2e-0000-4000-8000-000000000001", name: "Låda 3", vehicles_home: 0, vehicles: 3, ...change });
  const trip = { meet: "3c1e5f0a-2222-4333-8444-955566667777", name: "Höstträffen", spot: "", at: NOW, tapped: true };

  it("shows the places with how many are at home, and what is lent out", () => {
    const lent = vehicle({ id: "l", litt: "Gbs", number: "3112", state: "lent", lending: { to: "Olle", since: NOW, until: null } });
    const html = renderToStaticMarkup(<PlacesView ctx={ctx()} places={[place()]} vehicles={[lent]} error={null} />);
    expect(html).toContain("Platser och inställningar");
    expect(html).toContain("Var fordonen bor");
    expect(html).toContain("Låda 3");
    expect(html).toContain("0 av 3");
    expect(html).toContain("Gbs 3112");
    expect(html).toContain("Till Olle sedan 15 november.");
    expect(html).toContain("Ny plats");
  });

  it("says where a box's vehicles are, and shows the ones that lie in it", () => {
    const away = [
      vehicle({ id: "a", state: "at_meet", trip }),
      vehicle({ id: "b", state: "at_meet", trip }),
      vehicle({ id: "c", state: "lent", lending: { to: "Olle", since: NOW, until: null } }),
    ];
    const show = (vehicles: Vehicle[], change: Partial<Place> = {}) => renderToStaticMarkup(<PlacesView ctx={ctx()} places={[place(change)]} vehicles={vehicles} error={null} />);
    expect(show(away)).toContain("Två fordon är på Höstträffen och ett är utlånat.");
    expect(show(away)).toContain("tom just nu");
    expect(show([vehicle({ id: "d", state: "packed", trip })])).toContain("Ett fordon är packat.");
    const picture = { id: "p", thumb_url: "/bild/p.jpg", display_url: "/bild/p-stor.jpg" } as unknown as Vehicle["picture"];
    const home = show([vehicle({ id: "e", picture }), vehicle({ id: "f", place: "annan" })], { vehicles_home: 1, vehicles: 1 });
    expect(home).toMatch(/<a [^>]*href="\/fordon\/e"[^>]*aria-label="Hbis 2253"[^>]*><img src="\/bild\/p.jpg" alt=""/);
    expect(home).not.toContain("/fordon/f");
    expect(home).not.toContain("tom just nu");
  });

  it("has what a new vehicle starts with, and the account's things in TrainMeet ID", () => {
    const own: Ctx = { ...ctx(), shareUrl: "https://id.example/vagnparker/a", tokens: 1240, tokensUrl: "https://id.example/tokens" };
    const settings = { show_name: false, default_scale: "H0", label_mark: "PA · Västby MJK" };
    const storage = { used: 38 * 1024 * 1024, limit: 100 * 1024 * 1024, club: false, pictures: 9, backgrounds: false, over_free: false, paid_blocks: 0, price_per_gb: 20, unpaid: false };
    const html = renderToStaticMarkup(<PlacesView ctx={own} places={[]} vehicles={[]} settings={settings} storage={storage} error={null} />);
    expect(html).toContain("För nya fordon");
    expect(html).toContain('<option value="H0" selected="">H0</option>');
    expect(html).toContain("PA · Västby MJK");
    expect(html).toContain("I TrainMeet ID");
    expect(html).toMatch(/1\s240 tokens kvar/);
    expect(html).toContain('href="https://id.example/tokens"');
    expect(html).toContain('href="https://id.example/klubbar"');
    expect(html).toContain("Lagring: 38 av 100 MB");
    // Someone else's fleet has none of the person's own settings; without ID there is no ID card.
    expect(renderToStaticMarkup(<PlacesView ctx={ctx()} places={[]} vehicles={[]} settings={settings} error={null} />)).not.toContain("I TrainMeet ID");
  });

  it("starts a new vehicle in the owner's own scale", () => {
    expect(startFields({ show_name: false, default_scale: "N", label_mark: "" }).scale).toBe("N");
    expect(startFields(null)).toEqual(EMPTY);
  });
});

describe("a fleet shared with someone (#49)", () => {
  const shared = (right: "view" | "edit"): Ctx => ({ ...ctx(), right, fleetTitle: "Vagnparken · Provkonto A" });

  it("shows the owner the places, and shares the fleet in ID from there (CAT-44)", () => {
    const own = { ...ctx(), shareUrl: "https://test.id.trainmeet.app/vagnparker/a" };
    const html = renderToStaticMarkup(
      <VehiclesView ctx={own} account={account} list={list([vehicle()])} q="" state={null} group="all" selected={new Map()} error={null} />,
    );
    expect(html).toContain('href="/platser"');
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain("vagnparker/a");
    const places = renderToStaticMarkup(<PlacesView ctx={own} places={[]} vehicles={[]} error={null} />);
    expect(places).toContain('href="https://test.id.trainmeet.app/vagnparker/a"');
    expect(places).toContain("Vem som ser vagnparken");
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
    expect(html).toContain('type="checkbox"');
    expect(renderToStaticMarkup(<PlacesView ctx={club} places={[]} vehicles={[]} error={null} />)).toContain('href="https://id.example/vagnparker/k"');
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
