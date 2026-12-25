import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import type { Package } from "./andringar";
import type { Now } from "./api";
import { Banoversikt, lineStrip } from "./Banoversikt";
import { linksOf, type Leg } from "./bana";
import { neighbours } from "./grannar";
import { iconsOf, type DriverIcons } from "./DriverIcons";

const pkg = provbanan as unknown as Package;
const crossing = [
  { leg: "t101-asn", train: "a", train_number: "101", from_place: "asn", to_place: "mla", departure: "06:10", arrival: "06:19" },
  { leg: "t102-mla", train: "b", train_number: "102", from_place: "mla", to_place: "asn", departure: "06:15", arrival: "06:24" },
];

function meeting(time: string, options: { drivers?: DriverIcons; plan?: Package; fold?: boolean; prefix?: string; first?: Leg["state"]; second?: Leg["state"] } = {}) {
  const { plan = pkg, fold, prefix, first = "on_the_way", second = "on_the_way" } = options;
  const now = { clock: { time }, clearances: [],
    legs: crossing.map((leg, index) => ({ ...leg, section: "s-asn-mla", state: index === 0 ? first : second, track: "1" })),
  } as unknown as Now;
  const strip = lineStrip(plan, fold ? 1 : undefined);
  return renderToStaticMarkup(<Banoversikt pkg={plan} drivers={options.drivers} now={now} strip={strip} sectionPrefix={prefix} />);
}

describe("check-ins (LF14, S8)", () => {
  const icon = { place: "asn", initials: "KE", fading: false, photo: null };
  const image = "/api/drift/1/drivers/photos/forare-cafe1234abcd?v=2-4";

  it("keeps the public map free of private or obsolete markers", () => {
    const answer = { revision: "revision-1", icons: [icon] };
    expect(iconsOf(answer, "revision-2").size).toBe(0);
    expect(iconsOf({ revision: null, icons: [icon] }, "").size).toBe(0);
    expect(iconsOf({ revision: "revision-1" }, "revision-1").size).toBe(0);
    expect(meeting("06:12")).not.toContain("forarikoner");
  });

  it("preserves positions, renders only same-hub photos and describes checked-in drivers", () => {
    const drivers = iconsOf({ revision: "run", icons: [
      { ...icon, photo: image }, { ...icon, initials: "BL", fading: true, photo: "//other.example/a.png" },
      { ...icon, place: "unknown", initials: "ZZ" },
    ] }, "run");
    for (const fold of [true, false]) {
      const without = meeting("06:12", { fold });
      const withDrivers = meeting("06:12", { fold, drivers });
      expect(fields(withDrivers)).toEqual(fields(without));
      expect(withDrivers).toContain("Incheckade förare. Åsen · KE, BL");
      expect(withDrivers).toContain(image);
      expect(withDrivers).toContain('opacity="0.55"');
      expect(withDrivers).not.toContain("other.example");
      expect(withDrivers).not.toContain("ZZ");
    }
  });

  it("shows a check-in at a halt between the fields without giving it a station or moving a train (LF28)", () => {
    const drivers = iconsOf({ revision: "run", icons: [
      { ...icon, place: "lvh", initials: "ÅK", photo: image },
      { ...icon, place: "lvh", initials: "EL" },
      { ...icon, place: "lvh", initials: "AL" },
    ] }, "run");
    for (const fold of [true, false]) {
      const plain = meeting("06:15", { fold, prefix: "map-" });
      const html = meeting("06:15", { fold, prefix: "map-", drivers });
      expect(html).toContain("Lövhult · ÅK, EL, AL");
      expect(html).toContain(image);
      expect(html).toContain(">ÅK</text>");
      expect(html).toContain(">+2</text>");
      expect(html.match(/class="forarikoner"/g)).toHaveLength(1);
      expect(html).not.toContain('data-station="lvh"');
      expect(fields(html)).toEqual(fields(plain));
      expect(description(html)).toBe(description(plain));
    }
  });

  it("leaves room at a double track down the left edge without moving the chosen stations", () => {
    const plan = { ...pkg, display: { reference_layout: {
      nby: { x: 380, y: 0 }, asn: { x: 0, y: 0 }, mla: { x: 0, y: 420 }, sjv: { x: 380, y: 420 },
    } } } as Package;
    const { drawn, margin } = lineStrip(plan);
    expect(drawn.boxes.get("mla")).toMatchObject({ x: 0 });
    const drivers = iconsOf({ revision: "run", icons: [
      { ...icon, place: "lvh" }, { ...icon, place: "lvh", initials: "ÅK" },
    ] }, "run");
    const html = meeting("06:15", { plan, drivers, prefix: "map-" });
    const halt = html.split('class="hallplats"')[1]!;
    const start = Number(halt.match(/transform="translate\(([^ ]+)/)?.[1]);
    // The pair is 44 units wide, before the stroke. A phone clips at x=0.
    expect(start - 22).toBeGreaterThan(0);
    expect(start + 22).toBeLessThan(margin + drawn.boxes.get("asn")!.w / 2);
    expect(fields(html)).toEqual(fields(meeting("06:15", { plan, prefix: "map-" })));
  });

  it("allows only a same-hub photo reference for a shared check-in from the Pi (LF29)", () => {
    const photo = "/api/drift/1/drivers/map/photo/" + "a1".repeat(32);
    const render = (src: string) => meeting("06:12", { drivers: iconsOf({
      revision: "run", icons: [{ ...icon, photo: src }],
    }, "run") });
    expect(render(photo)).toContain('href="' + photo + '"');
    for (const bad of [photo.slice(0, -1), photo + "b", photo + "?x", "//other.example" + photo, photo + "/../test"]) {
      const shown = render(bad);
      expect(shown).not.toContain("<image");
      expect(shown).toContain("Åsen · KE");
    }
  });

  it("shows the rest as a count without losing their initials from the description", () => {
    const drivers = iconsOf({ revision: "run", icons:
      ["KE", "BL", "AB", "NH", "GR"].map(initials => ({ ...icon, initials })) }, "run");
    const html = meeting("06:12", { drivers });
    expect(html).toContain(">+2</text>");
    expect(html).toContain("Åsen · KE, BL, AB, NH, GR");
  });
});

const fields = (html: string) => Array.from(html.matchAll(/<rect x="([^"]+)" y="([^"]+)"[^>]+data-leg="([^"]+)"[^>]*><\/rect><text [^>]*>([^<]+)</g),
  ([, x, y, leg, text]) => ({ x: Number(x), y: Number(y), leg, text }));

const description = (html: string) => html.match(/<desc>([^<]*)<\/desc>/)?.[1] ?? "";

describe("Flera tåg på samma spår (H47)", () => {
  const trains = (number: string, to = "asn", state = "planned") => [
    { train: number, train_number: number, leg: "t" + number + "-sjv", section: "s-mla-sjv", track: "2", from_place: "sjv", to_place: "mla", state: "arrived" },
    { train: number, train_number: number, leg: "t" + number + "-mla", section: "s-asn-mla", track: "1", from_place: "mla", to_place: to, state },
  ];
  const request = trains("104", "asn", "requested");
  const show = (legs: object[], language: "sv" | "en" = "sv") => {
    const now = { clock: { time: "15:18" }, clearances: [], legs } as unknown as Now;
    return renderToStaticMarkup(<Banoversikt now={now} pkg={pkg} language={language} />);
  };

  it("shows all three numbers on track 2 and lets the request take priority, independent of list order", () => {
    const html = show([...trains("106"), ...request, ...trains("4502")]);
    expect(html).toMatch(/class="falt begard"><\/rect><text [^>]*>◀ 104·106·4502<\/text>/);
    expect(html).toContain("104 mot Åsen, väntar på svar");
    expect(html).toContain("106 mot Åsen");
    expect(html).toContain("4502 mot Åsen");
    expect(html).not.toContain("+2");
  });

  it("points the short trains in opposite directions when needed", () => {
    expect(show([...trains("106"), ...trains("4502", "sjv")])).toContain(">◀ 106·4502 ▶</text>");
  });

  it("distinguishes a train on the way from one already there", () => {
    const incoming = { ...trains("106")[0], state: "on_the_way" };
    const html = show([incoming, ...request]);
    expect(html).toMatch(/class="falt begard"><\/rect><text [^>]*>◀ 104 · 1 på väg<\/text>/);
    expect(html).toContain("106 väntas in");
    expect(show([incoming, ...request], "en")).toContain(">◀ 104 · 1 inbound</text>");
    expect(show([incoming, ...request, ...trains("4502")])).toContain(">2 inne · 1 på väg</text>");
  });

  it("spells out the count and still gives all numbers when they won't fit", () => {
    const many = [...request, ...trains("71000"), ...trains("70001")];
    expect(show(many)).toContain(">◀ 104 · 2 till</text>");
    expect(show(many, "en")).toContain(">◀ 104 · 2 more</text>");
    expect(show(many, "en")).toContain("70001 to Åsen");
    expect(show(many, "en")).toContain("104 to Åsen, awaiting reply");
  });
});

describe("Hållplatser i ändarna utanför klareringssträckorna (H47)", () => {
  const stop = pkg.places.find(p => p.kind === "halt")!;
  const branch = {
    ...pkg,
    places: [...pkg.places, { ...stop, id: "hamn", name: "Hamnen" }, { ...stop, id: "bruk", name: "Bruket" }],
    display: { graph_pages: [
      { id: "ut", places: ["nby", "asn", "lvh", "mla", "hamn", "bruk"] },
      { id: "hem", places: ["bruk", "hamn", "mla", "lvh", "asn", "nby"] },
    ] },
  } as Package;

  it("draws the branch once, without a train field or a second copy of the halt between stations", () => {
    const html = meeting("06:15", { plan: branch });
    expect(html).toContain(">Bruket</text>");
    expect(html).toContain(">Hamnen</text>");
    expect(html.match(/class="spar utan"/g)).toHaveLength(2);
    expect(html.match(/>Lövhult<\/text>/g)).toHaveLength(1);
    expect(html.match(/class="falt /g)?.length).toEqual(meeting("06:15").match(/class="falt /g)?.length);
    expect(description(html)).toContain("Mellanå–Hamnen");
    expect(description(html)).toContain("Hamnen–Bruket");
    expect(html).toContain("4 driftplatser och 3 sträckor");
  });

  it("keeps the same main line, neighbours and driver's links for a vertical branch", () => {
    const bare = lineStrip(pkg);
    const full = lineStrip(branch);
    expect(linksOf(branch)).toEqual(linksOf(pkg));
    expect(full.width).toBe(bare.width);
    for (const [id, box] of bare.drawn.boxes) expect(full.drawn.boxes.get(id)).toEqual(box);
    const parent = full.drawn.boxes.get("mla")!;
    const near = full.drawn.boxes.get("hamn")!;
    const far = full.drawn.boxes.get("bruk")!;
    expect(near.x).toBe(parent.x);
    expect(near.y).toBeGreaterThan(parent.y + parent.h);
    expect(far.x).toBe(near.x);
    expect(far.y).toBeGreaterThan(near.y + near.h);
    const start = parent.x + full.margin - 64;
    expect(neighbours(full, start, 304)).toEqual(neighbours(bare, start, 304));
  });

  it("respects the organiser's map, also with a missing point in the middle of a branch", () => {
    const stations = { nby: { x: 0, y: 0 }, asn: { x: 300, y: 0 }, mla: { x: 600, y: 0 }, sjv: { x: 900, y: 0 } };
    const view = (points: Record<string, { x: number; y: number }>) => lineStrip({
      ...branch, display: { ...branch.display, reference_layout: { ...stations, ...points } },
    } as Package).drawn;
    const far = { bruk: { x: 730, y: 465 } };
    expect(view(far).boxes.has("bruk")).toBe(false);
    expect(view(far).boxes.get("mla")).toMatchObject(stations.mla);
    const complete = view({ ...far, hamn: { x: 600, y: 280 } });
    expect(complete.boxes.get("bruk")).toMatchObject(far.bruk);
    expect(complete.boxes.get("mla")).toMatchObject(stations.mla);
  });

  it("never duplicates a halt where a graph page ends in the middle of a section", () => {
    const plan = { ...pkg, display: { graph_pages: [
      { id: "kort", places: ["asn", "lvh"] }, { id: "forts", places: ["lvh", "mla"] },
    ] } } as Package;
    expect(lineStrip(plan)).toEqual(lineStrip(pkg));
  });
});

describe("Banöversikt utan färger och pilar (DELT-13, SKARM-21)", () => {
  it("names both trains, the current part in each direction and the expected tracks", () => {
    const text = description(meeting("06:15"));
    expect(text).toContain("Tåg 101 från Åsen mot Mellanå, mellan Lövhult och Mellanå.");
    expect(text).toContain("Tåg 102 från Mellanå mot Åsen, mellan Mellanå och Lövhult.");
    expect(text).toContain("Mellanå, spår 1. Tåg 101 väntas in.");
    expect(text).toContain("Åsen, spår 1. Tåg 102 väntas in.");
    expect(text).not.toMatch(/s-asn-mla|t101|▶|◀/);
    expect(description(meeting("06:15", { fold: true }))).toBe(text);
    const moved = description(meeting("06:21", { first: "arrived" }));
    expect(moved).toContain("Tåg 102 från Mellanå mot Åsen, mellan Lövhult och Åsen.");
    expect(moved).toContain("Mellanå, spår 1. Tåg 101 har kommit fram.");
    expect(moved).not.toContain("101 från Åsen");
    expect(description(meeting("06:24", { first: "arrived", second: "arrived" }))).not.toContain("väntas in");
  });

  it("uses the expected arrival and only a stabling time supplied by Drift (H41)", () => {
    const view = (stabling_at: string | null, set_aside = false, language: "sv" | "en" = "sv") => {
      const now = {
        clock: { time: "00:02" }, clearances: [],
        legs: [
          { ...crossing[0], section: "s-asn-mla", state: "arrived", track: "1", arrival: "23:52",
            terminus: { arrived_at: "23:58", set_aside, stabling_at } },
          { ...crossing[1], section: "s-asn-mla", state: "on_the_way", track: "1", departure: "23:56", arrival: "00:05" },
        ],
      } as unknown as Now;
      return renderToStaticMarkup(<Banoversikt now={now} pkg={pkg} language={language} />);
    };
    const seen = view("00:02");
    expect(seen).toContain(">på väg hit · 00:05</text>");
    expect(seen).toContain(">slutar här · ställs undan 00:02</text>");
    expect(description(seen)).toContain("Tåg 102 väntas in. Planerad ankomst 00:05.");
    expect(description(seen)).toContain("Tåg 101 har kommit fram. Ställs undan 00:02.");
    expect(view("00:04")).toContain("ställs undan 00:04");
    expect(view(null)).toContain(">slutar här</text>");
    expect(view(null)).not.toContain("ställs undan");
    expect(view(null, true)).not.toMatch(/slutar här|101 har kommit fram/);
    const english = view("00:04", false, "en");
    expect(english).toContain(">inbound · 00:05</text>");
    expect(english).toContain(">terminates here · stabling 00:04</text>");
    expect(description(english)).toContain("Scheduled arrival 00:05.");
    expect(english).not.toMatch(/slutar här|ställs undan|väg hit/);
  });

  it("announces real waiting time only for the unanswered direction, also in English", () => {
    const now = {
      clock: { time: "06:15" },
      clearances: [{ clearance_id: "west", reminders: 1 }, { clearance_id: "east", reminders: 2 }],
      legs: crossing.map((leg, i) => ({ ...leg, section: "s-asn-mla", track: "1",
        clearance_id: i ? "west" : "east", state: i ? "cleared" : "requested" })),
    } as unknown as Now;
    const read = (language: "sv" | "en") => description(renderToStaticMarkup(<Banoversikt now={now} pkg={pkg} language={language} />));
    expect(read("sv")).toContain("101 från Åsen mot Mellanå väntar på svar sedan minst 6 minuter i verklig tid.");
    expect(read("sv")).toContain("102 från Mellanå mot Åsen har fått klart.");
    expect(read("en")).toContain("Train 101 from Åsen to Mellanå has been waiting for a reply for at least 6 real minutes.");
    expect(read("en")).toContain("Train 102 from Mellanå to Åsen has clearance.");
    expect(read("en")).not.toMatch(/3 real|Tåg|spår/);
  });

  it("keeps full names but does not add an inferred position, wait or yard track", () => {
    const yard = "Sjövik och Östra bangården";
    const plan: Package = {
      ...pkg,
      places: pkg.places.map(p => p.id === "sjv" ? { ...p, name: yard, kind: "shadow_yard" } : p),
    };
    const now = {
      clock: { time: "06:05" }, clearances: [],
      legs: [
        { ...crossing[0], from_place: "nby", to_place: "asn", section: "s-nby-asn", state: "requested" },
        { ...crossing[1], to_place: "sjv", section: "s-mla-sjv", state: "on_the_way" },
      ],
    } as unknown as Now;
    const text = description(renderToStaticMarkup(<Banoversikt now={now} pkg={plan} />));
    expect(text).toContain("Tåg 101 från Norrby mot Åsen väntar på svar.");
    expect(text).toContain("Tåg 102 från Mellanå mot Sjövik och Östra bangården är på linjen.");
    expect(text).toContain("Sjövik och Östra bangården, 0 tåg · 1 på väg.");
    const english = renderToStaticMarkup(<Banoversikt now={now} pkg={plan} language="en" />);
    expect(description(english)).toContain("Sjövik och Östra bangården, 0 trains · 1 inbound.");
    expect(english).toMatch(/class="plats-antal"[^>]*>0 trains · 1 inbound<\/text>/);
    expect(text).not.toMatch(/mellan |minuter|bangården, spår/);
  });
});

describe("Dubbelspåret vid Lövhult (H47, SKARM-21)", () => {
  it("keeps each request and its real-time reminder attached to the correct direction", () => {
    const show = (a: number, b: number, language: "sv" | "en" = "sv", answered = false) => {
      const now = {
        clock: { time: "06:15", running: false, speed: 24 },
        // Deliberately in a different order from the legs.
        clearances: [{ clearance_id: "west", reminders: b }, { clearance_id: "east", reminders: a }],
        legs: crossing.map((leg, i) => ({ ...leg, section: "s-asn-mla", track: "1",
          clearance_id: i ? "west" : "east", state: answered && !i ? "cleared" : "requested" })),
      } as unknown as Now;
      return renderToStaticMarkup(<Banoversikt now={now} pkg={pkg} language={language} />)
        .split('class="pratbubbla"')[1]!.split("</g>")[0]!;
    };
    const labels = (html: string) => Array.from(html.matchAll(/<text [^>]*>([^<]+)<\/text>/g), m => m[1]);
    expect(labels(show(0, 0))).toEqual(["101 begärt mot Mellanå", "102 begärt mot Åsen"]);
    expect(labels(show(0, 1))).toEqual(["Begärt · väntan i verklig tid", "101 mot Mellanå", "102 mot Åsen", "≥3 min"]);
    expect(labels(show(2, 1))).toEqual(["Begärt · väntan i verklig tid", "101 mot Mellanå", "≥6 min", "102 mot Åsen", "≥3 min"]);
    expect(labels(show(1, 2, "en"))).toEqual(["Pending · wait in real time", "101 to Mellanå", "≥3 min", "102 to Åsen", "≥6 min"]);
    expect(labels(show(2, 1, "sv", true))).toEqual(["102 begärt mot Åsen", "≥3 min i verklig tid"]);
  });

  it("keeps both directions in separate rows on the same part, then clears just the arriving train", () => {
    const html = meeting("06:15", { prefix: "test-" });
    const [east, west] = fields(html);
    expect(east).toMatchObject({ leg: "t101-asn", text: "101 ▶" });
    expect(west).toMatchObject({ leg: "t102-mla", text: "◀ 102", x: east!.x });
    expect(west!.y - east!.y).toBeGreaterThan(22);
    expect(fields(meeting("06:19", { prefix: "p", first: "arrived" }))).toEqual([west]);
    const [after] = fields(meeting("06:21", { prefix: "p", first: "arrived" }));
    expect(after!.x).toBeLessThan(west!.x);
    expect(after!.y).toBe(west!.y);
    expect(meeting("06:24", { prefix: "p", first: "arrived", second: "arrived" })).not.toContain("data-leg");
  });

  it("uses two fields per part on the room screen, one on single track, and colours only the active tracks", () => {
    const html = meeting("06:15", { second: "cleared" });
    expect(html).not.toContain("data-leg");
    expect(html.split('class="driftplats')[0]!.match(/class="falt /g)).toHaveLength(6);
    expect(html).toContain('class="spar dubbel belagd"');
    expect(html).toContain('class="spar dubbel klar"');
    expect(meeting("06:15", { second: "requested" })).toContain('class="spar dubbel begard"');
    const both = meeting("06:15");
    expect(both).toContain(">101 ▶<");
    expect(both).toContain(">◀ 102<");
  });

  it("follows the return track through a fold, including the direction arrows", () => {
    const html = meeting("06:15", { prefix: "p", fold: true });
    const [a, b] = fields(html);
    expect(a).toMatchObject({ leg: "t101-asn", text: "◀ 101" });
    expect(b).toMatchObject({ leg: "t102-mla", text: "102 ▶", x: a!.x });
    expect(a!.y - b!.y).toBeGreaterThan(22);
    const width = lineStrip(pkg, 1).width;
    const turns = Array.from(html.matchAll(/<polyline points="([^"]+)" class="spar dubbel/g));
    expect(turns).toHaveLength(2);
    for (const [, points] of turns) {
      const edges = points!.split(" ").map(point => parseFloat(point));
      expect(Math.min(...edges)).toBeGreaterThan(2.5);
      expect(Math.max(...edges)).toBeLessThan(width - 2.5);
    }
  });

  it("places the numbers on either side of a vertical double track", () => {
    const plan = { ...pkg, display: { reference_layout: {
      nby: { x: 0, y: 0 }, asn: { x: 380, y: 0 }, mla: { x: 380, y: 420 }, sjv: { x: 780, y: 420 },
    } } } as Package;
    const [a, b] = fields(meeting("06:15", { prefix: "p", plan }));
    expect(a).toMatchObject({ leg: "t101-asn", text: "101 ▼" });
    expect(b).toMatchObject({ leg: "t102-mla", text: "102 ▲", y: a!.y });
    expect(a!.x - b!.x).toBeGreaterThan(82);
  });
});
const vertical = { ...pkg, display: { reference_layout: {
  nby: { x: 0, y: 0 }, asn: { x: 0, y: 300 }, mla: { x: 400, y: 300 }, sjv: { x: 750, y: 300 },
} } } as Package;

const labels = (plan: Package, from: string, to: string, state: Leg["state"], fold = false) => {
  const section = plan.sections!.find(s => [s.place_a, s.place_b].includes(from) && [s.place_a, s.place_b].includes(to))!;
  const now = { clock: { time: "14:32" }, clearances: [],
    legs: [{ train: "test", train_number: "7120", state, section: section.id, from_place: from,
      to_place: to, track: "1", departure: state === "planned" ? "14:40" : "14:30", arrival: state === "arrived" ? "14:31" : "14:40" }],
  } as unknown as Now;
  const strip = lineStrip(plan, fold ? 1 : undefined);
  const picture = renderToStaticMarkup(<Banoversikt pkg={plan} now={now} strip={strip} />);
  return Array.from(picture.matchAll(/class="tagnummer"[^>]*>([^<]*)</g), m => m[1]);
};

describe("Banöversiktens färdriktning (H47)", () => {
  it("folds only the fitted map and only with room for all train numbers on the return line", () => {
    const full = lineStrip(pkg, 1);
    expect(full.drawn.gaps).toHaveLength(1);
    expect(lineStrip(pkg).drawn.gaps).toHaveLength(0);
    expect(lineStrip(vertical, 1).drawn.boxes.get("asn")).toMatchObject({ x: 0, y: 300 });
    const [first, middle, last] = pkg.sections!;
    // Five halts between the same stations need six separate fields.
    const stops = ["asn", "lvh", "h2", "h3", "h4", "h5", "mla"];
    const parts = stops.slice(1).map((to_place, i) => ({ id: "p" + i, from_place: stops[i]!, to_place }));
    const longer = { ...pkg, sections: [first!, { ...middle!, parts }, last!] };
    expect(lineStrip(longer, 1).drawn.gaps).toHaveLength(0);
  });

  it("points along the vertical line at the station and on the line, in both directions", () => {
    expect(labels(vertical, "asn", "nby", "planned")).toEqual(["7120 ▲"]);
    expect(labels(vertical, "nby", "asn", "cleared")).toEqual(["7120 ▼"]);
    expect(labels(vertical, "asn", "nby", "on_the_way")).toEqual(["7120 ▲", "7120"]);
    expect(labels(vertical, "nby", "asn", "on_the_way")).toEqual(["7120 ▼", "7120"]);
    expect(labels(vertical, "nby", "asn", "arrived")).toEqual(["7120"]);
  });

  it("leaves to the right before following the return line left between two rows", () => {
    expect(labels(pkg, "asn", "mla", "planned", true)).toEqual(["7120 ▶"]);
    expect(labels(pkg, "mla", "asn", "planned", true)).toEqual(["◀ 7120"]);
    expect(labels(pkg, "asn", "mla", "on_the_way", true)).toEqual(["◀ 7120", "7120"]);
    expect(labels(pkg, "mla", "asn", "on_the_way", true)).toEqual(["7120 ▶", "7120"]);
  });
});
