import type { Package } from "@trainmeet/hubben";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Bangardar, consistsOf, Fordon, ForstaLok, yardsOf } from "./OmTjansten";
import { TjanstKort } from "./Tag";
import { lokWith, me, offer } from "./testdata";
import { TEXT } from "./text";

// Fordon, vagnsätt och bangårdar i tjänsten (LOK-28, LF15). The turn is the trains one set of
// vehicles runs. A yard is a shadow yard or a part of a station. Which yard track serves which
// place is not in the package, so it is not drawn.

const place = (id: string, name: string, kind = "manned", extra: Record<string, unknown> = {}) => ({ id, code: id, name, kind, ...extra });

const PKG = {
  format: "trainmeet.meet/1",
  meet: { id: "prov", name: "Provträffen" },
  places: [
    place("nby", "Norrby"),
    place("asn", "Åsen"),
    place("dep", "Depå", "shadow_yard", { tracks: [{ name: "1", sort_order: 0 }] }),
    place("asn-bgd", "Åsens bangård", "manned", { part_of: "asn", tracks: [{ name: "51", sort_order: 0 }, { name: "52", sort_order: 1 }] }),
  ],
  sections: [
    { id: "s1", place_a: "nby", place_b: "asn" },
    { id: "s2", place_a: "asn", place_b: "dep" },
  ],
  trains: [
    { id: "t101", number: "101", train_type: "Pt", operator: "SJ", note: null, days: ["mon"], calls: [{ id: "a", place: "nby" }, { id: "b", place: "asn" }] },
    { id: "t104", number: "104", train_type: "Pt", operator: null, note: "Ställ upp.", days: ["mon"], calls: [] },
    { id: "t4501", number: "4501", train_type: "Gt", operator: null, note: "Godståg.", days: ["mon"], calls: [{ id: "c", place: "asn" }, { id: "d", place: "dep" }] },
  ],
  duties: [{ id: "d1", name: "1", legs: [{ train: "t101", from_call: "a", to_call: "b" }, { train: "t4501", from_call: "c", to_call: "d" }] }],
  turns: [{ id: "o1", name: "1", trains: ["t101", "t104"] }],
} as unknown as Package;

describe("vehicles and yards in the service (LOK-28)", () => {
  it("only puts the first leg's locomotive and the relevant day on the short card", () => {
    const pkg = structuredClone(PKG);
    const legs = pkg.duties![0]!.legs!;
    Object.assign(legs[1]!, { locomotive: "Du 2", dcc_address: "78" });
    const card = (day?: "sun" | "mon") => {
      const plan = { ...pkg, trafficDay: day };
      return renderToStaticMarkup(<ForstaLok pkg={plan} offer={offer("1")} text={TEXT.sv} />);
    };
    expect(card("mon")).toBe("");
    Object.assign(legs[0]!, { locomotive: "Rc 1", dcc_address: "0031" });
    expect(card("mon")).not.toContain("Du 2");
    Object.assign(pkg.trains![2]!, { number: "101", days: ["sun"] });
    expect(card("mon")).toMatch(/Rc 1.*Norrby.*0031/);
    expect(card("sun")).toMatch(/Du 2.*Åsen.*78/);
    expect(card()).toBe("");
  });

  it("puts the choices before the timetable even for a service with an original PDF", () => {
    const pkg = structuredClone(PKG);
    pkg.duties![0]!.original_sha256 = "a".repeat(64);
    const lok = lokWith({ me: me({ assignment: "test" }), selected: offer("1") });
    const html = renderToStaticMarkup(<TjanstKort lok={lok} state={lok.state} now={null} initialPackage={pkg} />);
    const index = ["Allmänna instruktioner", "Läs hela tjänsten", "original.pdf", 'id="lok-hela"', 'id="topologi"', "Tillbaka till kortet"].map(item => html.indexOf(item));
    expect(index.every((n, i) => n > (index[i-1] ?? -1))).toBe(true);
  });

  it("uses only the public equipment of the requested duty, part and day", () => {
    const pkg = structuredClone(PKG);
    const legs = pkg.duties![0]!.legs!;
    Object.assign(legs[0]!, {locomotive:"Rc 1", dcc_address:"0031", consist:"Två B7"});
    Object.assign(legs[1]!, {locomotive:"Du 2", dcc_address:"78"});
    const render = (day?: "sun" | "mon") => {
      const plan = { ...pkg, trafficDay: day };
      return renderToStaticMarkup(<Fordon pkg={plan} offer={offer("1")} text={TEXT.sv} />);
    };
    expect(render("mon")).toMatch(/Norrby.*Åsen.*Rc 1.*0031.*Två B7.*Åsen.*Depå.*Du 2.*78/);
    pkg.trains![2]!.days = ["sun"];
    expect(render("mon")).toContain("0031");
    expect(render("mon")).not.toContain("Du 2");
    expect(render("sun")).not.toContain("0031");
    expect(render("sun")).toContain("Du 2");
    expect(render()).toBe("");
    const train = {...offer("1"), service: {kind:"train" as const, id:"t101"}};
    expect(renderToStaticMarkup(<Fordon pkg={pkg} offer={train} text={TEXT.sv} />)).not.toContain("0031");
  });

  it("shows the turn the service's trains belong to, and a train with no turn", () => {
    const found = consistsOf(PKG, offer("1"));
    expect(found.turns.map((turn) => turn.name)).toEqual(["1"]);
    expect(found.turns[0]?.trains.map((train) => train.number)).toEqual(["101", "104"]);
    expect(found.loose.map((train) => train.number)).toEqual(["4501"]);
    const html = renderToStaticMarkup(<Fordon pkg={PKG} offer={offer("1")} text={TEXT.sv} />);
    expect(html).toContain("Fordon och vagnsätt");
    expect(html).toContain("Omlopp 1");
    expect(html).toContain("Ställ upp.");
    expect(html).toContain("Godståg.");
    expect(html).not.toContain("Inget omlopp");
  });

  it("says when the plan has no turn for the service", () => {
    const bare = { ...PKG, turns: [] } as unknown as Package;
    const html = renderToStaticMarkup(<Fordon pkg={bare} offer={offer("1")} text={TEXT.sv} />);
    expect(html).toContain("Inget omlopp i planen.");
    expect(html).toContain(">101<");
  });

  it("lists a shadow yard with its tracks and the place it joins, and a part of a station", () => {
    const yards = yardsOf(PKG);
    expect(yards.map((yard) => yard.id)).toEqual(["dep", "asn-bgd"]);
    expect(yards[0]).toMatchObject({ kind: "shadow_yard", tracks: ["1"], places: ["Åsen"] });
    expect(yards[1]).toMatchObject({ kind: "part", station: "Åsen", tracks: ["51", "52"] });
    const html = renderToStaticMarkup(<Bangardar pkg={PKG} text={TEXT.sv} />);
    expect(html).toContain("Bangårdar");
    expect(html).toContain("Depå");
    expect(html).toContain("Skuggbangård");
    expect(html).toContain("Spår 1");
    expect(html).toContain("Ihop med Åsen");
    expect(html).toContain("Del av Åsen");
    expect(html).toContain("Spår 51, 52");
  });

  it("shows assigned destinations by track even without a coupled station", () => {
    const pkg = {
      ...PKG,
      places: PKG.places.map(place => place.id === "nby"
        ? { ...place, tracks: [
          { name: "51", sort_order: 0, destinations: ["dep", "asn"] },
          { name: "52", sort_order: 1, destinations: ["asn"] },
        ] } : place),
    };
    const html = renderToStaticMarkup(<Bangardar pkg={pkg} text={TEXT.sv} />);
    expect(html).toContain("Spår 51 till Depå, Åsen");
    expect(html).toContain("Spår 52 till Åsen");
    expect(html).not.toContain("Spår 1 till");
    expect(html).not.toContain("Spår 52 till Depå");
  });

  it("says when the plan has no yard", () => {
    const bare = { ...PKG, places: PKG.places.filter((place) => place.kind !== "shadow_yard" && !place.part_of) } as unknown as Package;
    expect(renderToStaticMarkup(<Bangardar pkg={bare} text={TEXT.sv} />)).toContain("Inga bangårdar i planen.");
  });

  it("explains when a free duty has a PDF without exposing the original before assignment", () => {
    const pkg = structuredClone(PKG);
    const render = (selected = offer("1"), planUnavailable = false) => {
      const lok = lokWith({ me: me({ service: null }), selected, planUnavailable, language: "sv" });
      return renderToStaticMarkup(<TjanstKort lok={lok} state={lok.state} now={null} initialPackage={pkg} />);
    };
    const note = "Du kan hämta originalet som PDF när du har tagit tjänsten.";
    expect(render()).not.toContain(note);
    const hash = "b".repeat(64);
    pkg.duties![0]!.original_sha256 = hash;
    const free = render();
    expect(free).toContain(note);
    expect(free.indexOf(note)).toBeGreaterThan(free.indexOf('id="lok-hela"'));
    expect(free).toContain("Fordon och vagnsätt");
    expect(free).not.toContain("original.pdf");
    expect(free).not.toContain(hash);
    expect(render(offer("1", { taken: true }))).not.toContain(note);
    expect(render(offer("1", { done: true }))).not.toContain(note);
    expect(render(offer("1"), true)).not.toContain(note);
    expect(render(offer("2"))).not.toContain(note);
    expect(render(offer("1", { service: { kind: "train", id: "d1" } }))).not.toContain(note);
  });

  it("links only to the held duty's original with the current assignment", () => {
    const pkg = structuredClone(PKG);
    const render = (number: string, marker?: string) => {
      const lok = lokWith({me:me({assignment:marker}), selected:offer(number)});
      return renderToStaticMarkup(<TjanstKort lok={lok} state={lok.state} now={null} initialPackage={pkg} />);
    };
    expect(render("1","test")).not.toContain("original.pdf");
    pkg.duties![0]!.original_sha256 = "a".repeat(64);
    expect(render("1")).not.toContain("original.pdf");
    expect(render("2","test")).not.toContain("original.pdf");
    expect(render("1","test")).toContain("/api/drift/1/drivers/original.pdf?assignment=test");
  });

  it("stands on the service card, after the front and with the line", () => {
    const lok = lokWith({ selected: offer("1") });
    const html = renderToStaticMarkup(<TjanstKort lok={lok} state={lok.state} now={null} initialPackage={PKG} />);
    const front = html.indexOf("lok-framsida");
    const vehicles = html.indexOf('id="lok-fordon-rubrik"');
    const line = html.indexOf('id="topologi"');
    const yards = html.indexOf('id="lok-bangardar-rubrik"');
    expect(front).toBeLessThan(vehicles);
    expect(vehicles).toBeLessThan(line);
    expect(line).toBeLessThan(yards);
    expect(renderToStaticMarkup(<TjanstKort lok={lok} state={lok.state} now={null} initialPackage={null} />)).not.toContain("Fordon och vagnsätt");
  });
});
