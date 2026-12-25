import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Draft } from "./api";
import { BanaPage, Karta } from "./Bana";
import type { Package } from "./data";
import { GrafBlad, GrafPage, sheet } from "./Graf.tsx";
import { VersionerPage } from "./Versioner";
import { DAY, lines, marksOf, onLine, runs, times, trafficDays } from "./graf";
import { layout, links } from "./karta";
import provbanan from "../../../contracts/examples/provbanan.meet.json";

const go = () => undefined;
// A line A–B–C with a branch C–D, and track B–E that no section clears.
const pkg = {
  meet: { traffic_week: { start_weekday: "fri", days: 3 } },
  clock: { start_time: "06:00" },
  places: [
    { id: "a", code: "A", name: "Alby", kind: "manned", remote_from: null, phone: null, tracks: [] },
    { id: "b", code: "B", name: "Byn", kind: "manned", remote_from: null, phone: null, tracks: [] },
    { id: "c", code: "C", name: "Cby", kind: "remote", remote_from: "b", phone: null, tracks: [] },
    { id: "d", code: "D", name: "Dal", kind: "halt", remote_from: null, phone: null, tracks: [] },
    { id: "e", code: "E", name: "Ek", kind: "shadow_yard", remote_from: null, phone: null, tracks: [] },
  ],
  sections: [
    { id: "s1", place_a: "a", place_b: "c", tracks: "double", clearance_mode: null, parts: [{ id: "p1", from_place: "a", to_place: "b" }, { id: "p2", from_place: "b", to_place: "c" }], source_ids: { planning_json: "11" } },
    { id: "s2", place_a: "c", place_b: "d", tracks: "single", clearance_mode: "direct", parts: [{ id: "p3", from_place: "c", to_place: "d" }] },
  ],
  display: { graph_pages: [{ id: "g1", name: "Huvudlinjen", number: "1", places: ["a", "b", "c", "d"] }, { id: "g2", name: "Grenen", places: ["b", "e"] }] },
  trains: [
    { id: "t1", number: "101", train_type: "P", days: ["fri"], calls: [{ id: "c1", place: "a", departure: "06:00" }, { id: "c2", place: "b", arrival: "06:10", departure: "06:12" }, { id: "c3", place: "c", arrival: "06:20" }] },
    { id: "t2", number: "202", train_type: "G", days: ["thu"], calls: [{ id: "c4", place: "a", departure: "23:50" }, { id: "c5", place: "b", arrival: "00:05", day_offset: 1 }] },
  ],
} as unknown as Package;

describe("Bana: the derived confirmed, on the organiser's picture (IMPORT-04, PLAN-02)", () => {
  const draft = {
    meet: { id: "m", name: "Mellby", clearance_mode: "requested" },
    package: pkg,
    facts: [
      { ref: "section:s2", certainty: "unsure", origins: [] },
      { ref: "part:s2.1", certainty: "unsure", origins: [] },
      { ref: "place:d.kind", certainty: "unsure", origins: [] },
      { ref: "section:s1", certainty: "sure", origins: [] },
    ],
    sources: [],
  } as unknown as Draft;

  it("asks the administrator to confirm, one thing or all at once", () => {
    const all = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} />);
    expect(all).toContain('id="confirm-all"');
    expect(all).toContain("Bekräfta dem på kartan en i taget, eller alla på en gång om banan stämmer.");
    expect(renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={draft} />)).not.toContain('id="confirm-all"');
    const section = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "section", id: "s2" }} />);
    expect(section).toContain("Sträckan är härledd och osäker. Stämmer den med banan?");
    expect(section).toContain('id="confirm-choice"');
    const place = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "place", id: "d" }} />);
    expect(place).toContain("Platsen är härledd och osäker.");
    const sure = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "section", id: "s1" }} />);
    expect(sure).not.toContain('id="confirm-choice"');
  });

  it("stands where the picture has the places, with the picture's lines under", () => {
    const points = { A: { x: 40, y: 100 }, B: { x: 80, y: 100 }, C: { x: 120, y: 100 }, D: { x: 160, y: 100 }, E: { x: 80, y: 140 } };
    const ids: Record<string, string> = { a: "A", b: "B", c: "C", d: "D", e: "E" };
    const placed = { ...pkg, display: { ...pkg.display, reference_layout: Object.fromEntries(Object.entries(ids).map(([id, code]) => [id, points[code as keyof typeof points]])) } } as unknown as Package;
    const picture = { source: "u-pic", page: 1, points, photo: null, links: [{ a: "A", b: "B", double: true }, { a: "B", b: "C", double: true }, { a: "C", b: "D", double: false }, { a: "B", b: "E", double: false }] };
    const html = renderToStaticMarkup(<Karta pkg={placed} choice={null} unsure={new Set()} picture={picture} onSelect={go} />);
    expect(html).toContain('id="picture"');
    expect((html.match(/<line /g) ?? []).length).toBe(4);
    expect(html).toContain('class="dubbel"');
    expect(html).toContain("M90,70 L210,70");
    expect(renderToStaticMarkup(<Karta pkg={pkg} choice={null} unsure={new Set()} picture={picture} onSelect={go} />)).not.toContain('id="picture"');
    const photographed = renderToStaticMarkup(<Karta pkg={placed} choice={null} unsure={new Set()} picture={{ ...picture, photo: { x: 200, y: 160 } }} photo="/foto" onSelect={go} />);
    expect(photographed).toContain('<image href="/foto" x="90" y="70" width="600" height="480"');
  });
});

describe("Bana (S6, H47)", () => {
  const main = Array.from({ length: 15 }, (_, i) => "m" + i);
  function schematic(paths: string[][]): Package {
    return {
      ...pkg,
      places: Array.from(new Set(paths.flat())).map(id => ({ ...pkg.places[0], id, name: id })),
      sections: [],
      display: { graph_pages: paths.map((ids, i) => ({ id: "g" + i, places: ids })) },
    } as unknown as Package;
  }

  it("keeps the branches at Nättelund and Mohult apart on the Värnamo schematic", () => {
    // Tjärby's line occupies the lower row. A branch from the middle
    // station normally turns right, the next one turns left.
    const test = schematic([main, ["m5", "h1", "h2", "h3", "h4", "h5"],
      ["m7", "Bergsgården", "Endlösa"], ["m8", "Sura by"]]);
    const plan = layout(test);
    const pos = (id: string) => plan.at.get(id)!;
    main.forEach((id, i) => expect(pos(id)).toEqual([i, 0]));
    expect(pos("Bergsgården")[1]).toBe(pos("Sura by")[1]);
    expect(pos("Bergsgården")[0]).toBeLessThan(pos("Sura by")[0]);
    expect(pos("Endlösa")[1]).toBe(pos("Bergsgården")[1]);
    expect(Math.abs(pos("Endlösa")[0] - pos("Bergsgården")[0])).toBe(1);
    expect([plan.width, plan.height]).toEqual([15, 3]);
    expect(new Set([...plan.at.values()].map(xy => xy.join(","))).size).toBe(test.places.length);
  });

  it("can turn both branches in place when their neighbours leave no space", () => {
    const test = schematic([main, ["m5", "a", "b"], ["m6", "c", "d", "e", "f"], ["m7", "g"]]);
    const plan = layout(test);
    expect(plan.at.get("a")![0]).toBeLessThan(plan.at.get("c")![0]);
    expect(plan.at.get("g")).toEqual([8, 1]);
    expect([plan.width, plan.height]).toEqual([15, 2]);
    expect(new Set([...plan.at.values()].map(xy => xy.join(","))).size).toBe(test.places.length);
  });

  it("separates crossing lines without moving a junction or changing an imported picture", () => {
    const test = schematic([main, ["m3", "a", "b", "c"], ["m9", "d"], ["m2", "e", "f", "g"],
      ["m9", "h"], ["m7", "i", "j", "k"], ["m1", "l"]]);
    const draw = (data: Package) => renderToStaticMarkup(<Karta pkg={data} choice={null} unsure={new Set()} onSelect={go} />);
    expect(layout(test).at.get("m1")).toEqual([11, 1]);
    const html = draw(test);
    expect((html.match(/class="mellanrum"/g) ?? [])).toHaveLength(1);
    expect((html.match(/class="traff"/g) ?? [])).toHaveLength(links(test).length);
    const reference_layout = Object.fromEntries(test.places.map(({ id }, x) => [id, { x: x * 45, y: 50 }]));
    expect(draw({ ...test, display: { ...test.display, reference_layout } } as Package)).not.toContain('class="mellanrum"');
  });

  it("draws a clearance section without an explicit list of physical parts", () => {
    const s = { ...pkg.sections![0]!, parts: [] };
    const img = links({ ...pkg, sections: [s] });
    expect(img.some(link => link.section === s && link.a === s.place_a && link.b === s.place_b)).toBe(true);
  });

  it("lays out a chain of 28 loops without enumerating every way through them", () => {
    const paths = [["start", "j0"], ["j28", "end"]];
    for (let i = 0; i < 28; i++) {
      for (const which of ["a", "b"]) paths.push(["j" + i, which + i, "j" + (i + 1)]);
    }
    const test = schematic(paths);
    const plan = layout(test);
    expect(new Set([...plan.at.values()].map(xy => xy.join(","))).size).toBe(test.places.length);
    expect(links(test)).toHaveLength(28 * 4 + 2);
  });

  it("gives every branch its own space even beyond the first six rows", () => {
    const test = schematic(Array.from({ length: 32 }, (_, i) => ["hub", "s" + i]));
    const plan = layout(test);
    expect(new Set([...plan.at.values()].map(xy => xy.join(","))).size).toBe(test.places.length);
  });

  it("lays the longest way level and hangs the rest off, with track without clearance dashed", () => {
    const plan = layout(pkg);
    const row = (id: string) => plan.at.get(id)?.[1];
    expect([row("a"), row("b"), row("c"), row("d")]).toEqual([0, 0, 0, 0]);
    expect(row("e")).not.toBe(0);
    const found = links(pkg);
    expect(found.find((link) => link.b === "e")?.section).toBeNull();
    expect(found.filter((link) => link.section?.id === "s1")).toHaveLength(2);
  });

  it("draws the map and shows the chosen section, with its tracks and clearance for the administrator", () => {
    const draft = { meet: { id: "m", name: "Mellby", clearance_mode: "requested" }, package: pkg, facts: [{ ref: "section:s2", certainty: "unsure", origins: [] }], sources: [] } as unknown as Draft;
    const looking = renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={draft} />);
    expect(looking).toContain('class="lank double"');
    expect(looking).toContain('class="lank single osaker"');
    expect(looking).toContain('class="lank utan"');
    expect(looking.match(/aria-label="Sträcka 11 Alby – Cby"/g)).toHaveLength(1);
    expect(looking).toContain('aria-label="Sträcka Cby – Dal · osäker uppgift"');
    expect(looking).not.toContain('class="lank utan" role="button"');
    expect(looking).toContain(">11</text>");
    // The name says all the box shows, in the same order (WCAG 2.5.3).
    expect(looking).toMatch(/aria-label="A Alby" aria-pressed="false"><rect[^>]*><\/rect><text[^>]*class="kod">A<\/text> <text[^>]*class="namn">Alby/);
    expect(looking).toContain("1 uppgift är osäker.");
    expect(looking).toContain("Välj en sträcka eller en driftplats på kartan.");
    const chosen = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "section", id: "s1" }} />);
    expect(chosen).toContain("11 · Alby – Cby");
    expect(chosen).toContain('aria-pressed="true">Dubbel</button>');
    expect(chosen).toContain("Byn (bemannad)");
    expect(chosen).toContain('<option value="" selected="">Begärd (träffens grundläge)</option>');
    expect(renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={draft} initialChoice={{ kind: "section", id: "s1" }} />)).toContain("Dubbelspår");
    expect(renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={{ ...draft, package: null }} onTell={go} />)).toContain("Lägg till underlag under Data först.");
  });
});

describe("Graf (S6)", () => {
  it("joins two rows across an omitted halt in the same section, never across another station", () => {
    const plan = provbanan as unknown as Package;
    const page = (places: string[], data = plan) => {
      const line = { ...lines(data)[0]!, places, distances: null };
      const table = sheet({ pkg: data, line, day: "mon", kinds: new Map(), marks: [], perMinute: 3 });
      return table.trains.find(t => t.train.number === "101")!.found.map(run => run.map(([t]) => t));
    };
    expect(page(["asn", "mla"])).toEqual([[368, 370, 379, 381]]);
    expect(page(["mla", "asn"])).toEqual([[368, 370, 379, 381]]);
    expect(page(["asn", "lvh", "mla"])).toEqual([[368, 370, 374, 375, 379, 381]]);
    expect(page(["asn", "mla"], { ...plan, sections: [] })).toEqual([[368, 370], [379, 381]]);
    const station = { ...plan, places: plan.places.map(p => p.id === "lvh" ? { ...p, kind: "manned" as const } : p) };
    expect(page(["asn", "mla"], station)).toEqual([[368, 370], [379, 381]]);
  });

  it("counts a call's minutes from the train's first day, also over midnight", () => {
    expect(times({ arrival: "23:58", departure: "00:02" })).toEqual({ arrival: 1438, departure: 1442 });
    expect(times({ arrival: "00:05", day_offset: 1 })).toEqual({ arrival: DAY + 5, departure: null });
  });

  it("follows the plan's sheets and the game week", () => {
    expect(lines(pkg).map((line) => line.name)).toEqual(["1 · Huvudlinjen", "Grenen"]);
    expect(lines({ ...pkg, display: {} } as unknown as Package)[0]?.places).toEqual(["a", "b", "c", "d"]);
    expect(trafficDays(pkg)).toEqual(["fri", "sat", "sun"]);
  });

  it("keeps the organiser's complete graph order when the plan has no separate sheets", () => {
    const reverse = ["sjv", "mla", "lvh", "asn", "nby"];
    const plan = { ...provbanan, display: { graph_order: reverse } } as unknown as Package;
    expect(lines(plan)[0]).toMatchObject({ id: "linjen", name: "Sjövik–Norrby", places: reverse });
    expect(provbanan.places.map(p => p.id)).toEqual(["nby", "asn", "lvh", "mla", "sjv"]);
    const sheets = { ...pkg, display: { ...pkg.display, graph_order: ["e", "d", "c", "b", "a"] } };
    expect(lines(sheets).map(l => l.id)).toEqual(["g1", "g2"]);
  });

  it("uses the connected line if a draft's graph order is incomplete or repeats a place", () => {
    for (const graph_order of [["sjv"], ["sjv", "mla", "lvh", "asn", "sjv"], ["sjv", "mla", "lvh", "asn", "x"]]) {
      const plan = { ...provbanan, display: { graph_order } } as unknown as Package;
      expect(lines(plan)[0]?.places).toEqual(["nby", "asn", "lvh", "mla", "sjv"]);
    }
  });

  it("draws a train on its day, and the one from the day before that runs past midnight", () => {
    const rows = new Map([["a", 0], ["b", 1], ["c", 2]]);
    const [t1, t2] = pkg.trains ?? [];
    expect(runs(t1!, rows, "fri")).toHaveLength(1);
    expect(runs(t1!, rows, "sat")).toHaveLength(0);
    const late = runs(t2!, rows, "fri");
    expect(late).toHaveLength(1);
    expect(late[0]?.[0]?.[0]).toBe(23 * 60 + 50 - DAY);
    const line = lines(pkg)[0]!;
    expect(sheet({ pkg, line, day: "fri", kinds: new Map([["P", "passengers"]]), marks: [], perMinute: 3 }).trains.map((train) => [train.label, train.kind])).toEqual([
      ["P 101", "resande"],
      ["G 202", "okand"],
    ]);
  });

  it("places B at the first shared minute on the actual day, regardless of visit id order", () => {
    const mark = (days: string[], arrival: string, departure: string, offset = 0, stops = true, reverse = false) => {
      const plan = {
        ...pkg,
        trains: [
          { id: "116", days, calls: [{ id: "x", place: "b", arrival, departure, day_offset: offset, stops }] },
          { id: "900", days: ["mon"], calls: [{ id: "y", place: "b", arrival: "00:03", departure: "00:06" }] },
        ],
      } as unknown as Package;
      const refs = reverse ? ["b", "y", "x"] : ["b", "x", "y"];
      return marksOf(plan, [{ code: "track_conflict", message: "B", severity: "conflict", refs }])[0];
    };
    const overlap = { place: "b", minute: 3, days: ["mon"] };
    expect(mark(["mon", "tue"], "00:01", "00:05")).toMatchObject(overlap);
    expect(mark(["mon", "tue"], "00:01", "00:05", 0, true, true)).toMatchObject(overlap);
    expect(mark(["sun"], "23:58", "00:04")).toMatchObject(overlap);
    expect(mark(["sun"], "00:01", "00:05", 1)).toMatchObject(overlap);
    expect(mark(["mon"], "00:03", "00:03", 0, false)).toMatchObject(overlap);
    expect(mark(["mon"], "00:03", "00:03")).toMatchObject({ days: [], minute: null });
    expect(mark(["mon"], "00:01", "00:03")).toMatchObject({ days: [], minute: null });
  });

  it.each([false, true])("shows double track between the right stations on either heading (print %s)", compact => {
    const props = { pkg, day: "fri", marks: [], kinds: new Map(), perMinute: compact ? 1 : 3, compact };
    const page = (places: string[], plan = pkg) => {
      const line = { ...lines(plan)[0]!, places };
      const html = renderToStaticMarkup(<GrafBlad {...props} pkg={plan} line={line} />);
      const bands = [...html.matchAll(/class="graf-dubbel"[^>]* y="([^"]+)"[^>]* height="([^"]+)"/g)];
      const { rowY } = sheet({ ...props, line });
      return { html, bands, rowY };
    };
    for (const ids of [["a", "b", "c", "d"], ["d", "c", "b", "a"], ["a", "c", "d"]]) {
      const { html, bands, rowY } = page(ids);
      const a = rowY[ids.indexOf("a")]!, c = rowY[ids.indexOf("c")]!;
      expect(bands).toHaveLength(1);
      expect(Number(bands[0]![1])).toBe(Math.min(a, c));
      expect(Number(bands[0]![2])).toBe(Math.abs(a - c));
      expect(html).toContain(ids[0] === "d" ? "Dubbelspår Cby–Alby" : "Dubbelspår Alby–Cby");
    }
    expect(page(["b", "e"]).bands).toHaveLength(0);
    expect(page(["c", "d"]).bands).toHaveLength(0);
    const parallel = { ...pkg.sections![0]!, tracks: "single" as const, id: "other" };
    expect(page(["a", "c"], { ...pkg, sections: [...pkg.sections!, parallel] }).bands).toHaveLength(0);
  });

  it.each([false, true])("moves crowded names in the margin, never a station or a train (print %s)", compact => {
    const line = { id: "close", name: "Banan", places: ["a", "b", "c", "d", "e"], distances: [0, 10, 10.1, 10.2, 60], color: null };
    const plan = { ...pkg, places: pkg.places.map(p => p.id === "b" ? { ...p, name: "Mellby industriområde" } : p) };
    const props = { pkg: plan, line, day: "fri", marks: [], kinds: new Map(), perMinute: compact ? 1 : 2, compact, height: compact ? 780 : undefined };
    if (compact) expect(sheet(props).height).toBe(840);
    const html = renderToStaticMarkup(<GrafBlad {...props} />);
    const rows = [...html.matchAll(/<line [^>]*y1="([^"]+)"[^>]*class="rad(?: halt)?"/g)].map(m => Number(m[1]));
    expect(rows).toEqual(sheet(props).rowY);
    expect(rows[2]! - rows[1]!).toBeLessThan(3);
    const names = [...html.matchAll(/<text [^>]*y="([^"]+)"[^>]*class="plats(?: halt)?"/g)].map(m => Number(m[1]));
    expect(names).toHaveLength(rows.length);
    expect(names[2]! - names[1]!).toBeGreaterThan(23);
    expect(names[3]! - names[2]!).toBeGreaterThan(15);
    expect(html).toContain('aria-label="Mellby industriområde"');
    expect(html).toContain(">industriområde</tspan>");
    const leaders = [...html.matchAll(/<line class="graf-ledare"[^>]*y2="([^"]+)"/g)].map(m => Number(m[1]));
    expect(leaders).toContain(rows[1]);
    expect(leaders).toContain(rows[3]);
  });

  it("draws the line through midnight even if the old plan has no day offset", () => {
    const late = pkg.trains![1]!;
    const train: typeof late = { ...late, days: ["sun"], calls: [
      { ...late.calls[0]!, departure: "23:52" },
      { ...late.calls[1]!, arrival: "00:06", day_offset: 0 },
    ] };
    const rows = new Map([["a", 0], ["b", 1]]);
    expect(runs(train, rows, "sun")[0]?.map(([t]) => t)).toEqual([1432, 1446]);
    expect(runs(train, rows, "mon")[0]?.map(([t]) => t)).toEqual([-8, 6]);
    expect(runs(train, rows, "tue")).toEqual([]);
  });

  it("takes me to the actual shared minute of two visits, even across the week boundary", () => {
    const plan = {
      ...pkg,
      meet: { traffic_week: { start_weekday: "mon", days: 7 } },
      trains: [
        { id: "t1", number: "101", days: ["sun"], calls: [{ id: "x", place: "b", arrival: "23:58", departure: "00:02" }] },
        { id: "t2", number: "102", days: ["mon"], calls: [{ id: "y", place: "b", arrival: "00:00", departure: "00:00", stops: false }] },
        { id: "t3", number: "103", days: ["mon"], calls: [{ id: "z", place: "b", arrival: "00:02", departure: "00:04" }] },
      ],
    };
    const draft = { meet: { name: "Graf" }, package: plan } as unknown as Draft;
    const findings = [["b", "x", "y"], ["b", "x", "z"], ["a", "x", "y"], ["b", "y", "y"], ["b", "y"], ["b", "y", "?"]]
      .map(refs => ({ severity: "conflict", code: "track_conflict", refs, message: "B 16:00" }));
    const show = (d = draft) => renderToStaticMarkup(<GrafPage draft={d} findings={findings as never} />);
    const html = show();
    expect(html).toContain('data-fynd="1"');
    expect(html.match(/>Visa \d\d:\d\d<\/button>/g)).toEqual([">Visa 00:00</button>"]);
    expect(html).not.toMatch(/data-fynd="[2346]"/);
    const other = { ...plan, display: { graph_pages: [{ id: "g", name: "Utan Byn", places: ["a", "c"] }] } };
    expect(show({ ...draft, package: other } as unknown as Draft)).not.toContain(">Visa 00:00</button>");
    const later = { ...plan, trains: plan.trains.map(t => ({ ...t, days: t.id === "t3" ? ["mon"] : ["tue"] })) };
    expect(show({ ...draft, package: later } as unknown as Draft)).not.toMatch(/>Visa \d\d:\d\d<\/button>/);
  });

  it.each([false, true])("keeps simultaneous station numbers apart and on the sheet (print %s)", compact => {
    const line = lines(pkg)[0]!;
    const minutes = [0, 0, 1, 556, 556, 556, 1439, 1439];
    const marks = minutes.map((minute, i) => ({
      place: "b", number: i + 98, severity: "conflict", message: "Spår 1", minute, days: ["fri"],
    }));
    const html = renderToStaticMarkup(
      <GrafBlad pkg={pkg} day="fri" line={line} marks={marks} kinds={new Map()} perMinute={1} compact={compact} />,
    );
    const left = compact ? 150 : 0;
    const rings = [...html.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)" class="ring /g)]
      .map(([, x, y, r]) => ({ x: Number(x), y: Number(y), r: Number(r) }));
    expect(rings).toHaveLength(minutes.length);
    for (const [i, a] of rings.entries()) {
      expect(a.x - a.r).toBeGreaterThanOrEqual(left);
      expect(a.x + a.r).toBeLessThanOrEqual(left + DAY);
      for (const b of rings.slice(i + 1)) expect(Math.abs(a.x - b.x)).toBeGreaterThan(a.r + b.r + 2);
      if (a.x !== left + minutes[i]!) expect(html).toContain(`x1="${left + minutes[i]!}" y1="${a.y}" x2="${a.x}"`);
    }
  });

  it.each([false, true])("keeps the interval numbers apart at both edges without changing the minutes (print %s)", compact => {
    const line = lines(pkg)[0]!;
    const spans = [[0, 1], [0, 1], [1, 2], [1237, 1243], [1247, 1248], [1438, 1440], [1439, 1440]] as const;
    const marks = spans.map(([start, end], i) => ({
      from: "a", to: "b", number: i + 1, severity: "observation", message: "Tätt",
      intervals: [{ day: "fri", start, end }, { day: "sat", start: 20, end: 30 }],
    }));
    for (const scale of [1, 2, 3, 8]) {
      const html = renderToStaticMarkup(
        <GrafBlad pkg={pkg} day="fri" line={line} marks={marks} kinds={new Map()} perMinute={scale} compact={compact} />,
      );
      const left = compact ? 150 : 0;
      const bands = [...html.matchAll(/<rect x="([^"]+)" y="[^"]+" width="([^"]+)" [^>]*class="band /g)];
      expect(bands.map(m => [Number(m[1]), Number(m[2])])).toEqual(spans.map(([a, b]) => [left + scale * a, scale * (b - a)]));
      const rings = [...html.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)" class="ring /g)]
        .map(([, x, y, r]) => ({ x: Number(x), y: Number(y), r: Number(r) }));
      expect(rings).toHaveLength(spans.length);
      for (const [i, a] of rings.entries()) {
        expect(a.x - a.r).toBeGreaterThanOrEqual(left);
        expect(a.x + a.r).toBeLessThanOrEqual(left + DAY * scale);
        for (const b of rings.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r + 2);
      }
    }
  });

  it.each([false, true])("can label two-minute runs beside the station ring (print %s)", compact => {
    const line = { ...lines(pkg)[0]!, distances: [0, 2, 12, 30] };
    const numbers = ["42753", "3146", "3308", "116", "118"];
    const trains = numbers.map((number, i) => ({
      number, id: number, days: ["fri"], calls: [
        { id: "a" + i, place: i < 2 ? "b" : "a", departure: "16:26" },
        { id: "b" + i, place: i < 2 ? "a" : "b", arrival: "16:28" },
      ],
    }));
    const plan = { ...pkg, trains } as unknown as Package;
    const marks = [{ number: 5, severity: "conflict", message: "Spår 1", place: "b", minute: 986 }];
    const html = renderToStaticMarkup(
      <GrafBlad pkg={plan} day="fri" line={line} marks={marks} kinds={new Map()} perMinute={1} compact={compact} />,
    );
    expect([...html.matchAll(/class="nr">(\d+)<\/text>/g)].map(m => m[1])).toEqual(numbers);
    expect(html).toContain('data-fynd="5"');
  });

  it.each([false, true])("keeps numbers for short stops at both ends of the day and the line (print %s)", compact => {
    const line = lines(pkg)[0]!;
    const stops = [
      ["a", "00:00", "00:02"], ["a", "00:03", "00:05"], ["a", "00:06", "00:08"],
      ["d", "23:52", "23:54"], ["d", "23:55", "23:57"], ["d", "23:58", "23:59"],
    ] as const;
    const trains = stops.map(([place, arrival, departure], i) => ({
      ...pkg.trains![0]!, id: String(i), number: String(54205 + i),
      calls: [{ ...pkg.trains![0]!.calls[1]!, place, arrival, departure }],
    }));
    for (const scale of [1, 3, 8]) {
      const html = renderToStaticMarkup(
        <GrafBlad pkg={{ ...pkg, trains }} day="fri" line={line} marks={[]} kinds={new Map()} perMinute={scale} compact={compact} />,
      );
      const labels = [...html.matchAll(/<text x="([^"]+)" y="([^"]+)" class="nr">(\d+)<\/text>/g)]
        .map(([, x, y, number]) => ({ x: Number(x), y: Number(y), number }));
      expect(labels.map(l => l.number)).toEqual(trains.map(t => t.number));
      const left = compact ? 150 : 0;
      const width = compact ? 40 : 50;
      for (const [i, a] of labels.entries()) {
        expect(a.x).toBeGreaterThanOrEqual(left);
        expect(a.x + width).toBeLessThanOrEqual(left + DAY * scale);
        for (const b of labels.slice(i + 1)) {
          expect(Math.abs(a.x - b.x) >= width || Math.abs(a.y - b.y) >= (compact ? 15 : 19)).toBe(true);
        }
      }
    }
  });

  it("links a current check to an actual time and line, independently of the translated message", () => {
    const draft = { revision: 8, meet: { name: "Alby" }, package: pkg } as unknown as Draft;
    const ac = { id: "extra.12", code: "single_track_conflict", severity: "conflict", message: "Möte",
      refs: ["a", "c", "t1", "t2", "s1"], line_intervals: [{ day: "sat", start: 892, end: 900 }] };
    const findings = [ac, { ...ac, id: "old", line_intervals: [] },
      { ...ac, id: "other", line_intervals: [{ day: "mon", start: 3, end: 4 }] },
      { ...ac, id: "unknown", refs: ["a", "c", "t1", "t2", "?"] },
      { id: "one", code: "track_conflict", severity: "conflict", refs: ["b", "c2"], message: "14:56" }];
    const show = (revision: number) => renderToStaticMarkup(<VersionerPage meet="alby" admin={false}
      draft={draft} check={{ revision, findings } as never} versions={[]} />);
    expect(show(8).match(/href="\/planering\/alby\/graf[^"]*"/g)).toEqual([
      'href="/planering/alby/graf?revision=8&amp;fynd=extra.12"',
    ]);
    expect(show(8)).toContain("lördag 14:52–15:00");
    expect(show(9)).not.toContain("/alby/graf");
  });

  it("follows the finding identifier on the right branch only in the linked revision", () => {
    const plan = { ...pkg, display: { graph_pages: [...pkg.display!.graph_pages!].reverse() } };
    const draft = { revision: 8, meet: { name: "Alby" }, package: plan } as unknown as Draft;
    const finding = { id: "extra.12", code: "close_following", severity: "observation", message: "Tätt",
      refs: ["a", "c", "t1", "t2", "s1"], line_intervals: [{ day: "sat", start: 892, end: 900 }] };
    const show = (revision: string, findingId: string, findings: unknown[] | null = [finding]) =>
      renderToStaticMarkup(<GrafPage draft={draft} findings={findings as never} revision={revision} findingId={findingId} />);
    const right = show("8", "extra.12");
    expect(right).toContain('aria-pressed="true">Lördag</button>');
    expect(right).toContain('value="g1" selected=""');
    expect(right).toContain('data-fynd="1"');
    for (const html of [show("7", "extra.12"), show("8", "gone"), show("8", "extra.12", [finding, finding])]) {
      expect(html).toContain('aria-pressed="true">Fredag</button>');
      expect(html).toContain('id="graf-lankfel"');
      expect(html).not.toContain("data-fynd=");
    }
    const waiting = show("8", "extra.12", null);
    expect(waiting).not.toContain("graf-lankfel");
    expect(waiting).toContain("Trafikkontroll saknas");
  });

  it("numbers the check's findings, on the line or not", () => {
    const marks = marksOf(pkg, [
      { severity: "observation", message: "Spår utan klarering", code: "no_section", refs: ["b", "e"] },
      { severity: "conflict", message: "Två tåg på spår 1", code: "track_conflict", refs: ["b", "c2"] },
    ]);
    expect(marks.map((mark) => mark.number)).toEqual([1, 2]);
    expect(marks[1]).toMatchObject({ place: "b", minute: 6 * 60 + 10, days: ["fri"] });
    const [main, branch] = lines(pkg);
    expect(onLine(marks[0]!, main!)).toBe(false);
    expect(onLine(marks[0]!, branch!)).toBe(true);
    const draft = { meet: { id: "m", name: "Mellby" }, package: pkg, rulebook: { train_types: [] } } as unknown as Draft;
    const html = renderToStaticMarkup(<GrafPage draft={draft} findings={[{ id: "f1", severity: "conflict", code: "track_conflict", message: "Två tåg på spår 1", refs: ["b", "c2"] }] as never} />);
    expect(html).toContain("2 tåg på fredag på 1 · Huvudlinjen · dra i sidled för resten av dygnet");
    expect(html).toContain('<span class="fyndnummer conflict">1</span><strong>Två tåg på samma spår</strong>');
    expect(html).toContain('<span class="pill conflict">Konflikt</span></div><p>Två tåg på spår 1</p>');
    expect(html).toContain('aria-pressed="true">Fredag</button>');
    expect(html).toContain('class="ring conflict"');
  });

  it("only offers A3 with a matching check, even when it has no findings (#733)", () => {
    const draft = { meet: { id: "m", name: "Mellby" }, package: pkg, rulebook: { train_types: [] } } as unknown as Draft;
    const pending = renderToStaticMarkup(<GrafPage draft={draft} findings={null} />);
    const clear = renderToStaticMarkup(<GrafPage draft={draft} findings={[]} />);
    for (const id of ["print-line", "print-all"]) {
      expect(pending).toContain(`id="${id}" disabled=""`);
      expect(clear).not.toContain(`id="${id}" disabled=""`);
    }
    expect(pending).toContain("Trafikkontroll saknas");
    expect(pending).not.toContain("Inga fynd.");
    expect(clear).toContain("Inga fynd.");
  });

  it("keeps unknown findings and their numbers without guessing a heading", () => {
    const draft = { meet: { name: "Graf" }, package: pkg } as unknown as Draft;
    const findings = [
      { severity: "observation", message: "Kontrollera förbindelsen", code: "no_section", refs: ["b", "e"] },
      { severity: "observation", message: "En annan kontroll", code: "unknown", refs: [] },
    ];
    const html = renderToStaticMarkup(<GrafPage draft={draft} findings={findings as never} />);
    expect(html).toContain('<span class="fyndnummer observation">1</span><strong>Sträcka saknas</strong>');
    expect(html).toContain('<span class="fyndnummer observation">2</span><span class="pill observation">Iakttagelse</span></div><p>En annan kontroll</p>');
  });

  it("uses the supplied A and C intervals, preserving numbers and rejecting an unrelated branch", () => {
    const [main] = lines(pkg);
    const findings = ["single_track_conflict", "close_following"].map((code, index) => ({
      code, severity: "conflict", message: "No local time in this text",
      refs: ["a", "c", "t1", "t2", "s1"],
      line_intervals: [{day: index === 0 ? "sat" : "fri", start: 892, end: 900}],
    }));
    const marks = marksOf(pkg, findings);
    expect(marks.map((m) => [m.number, m.days])).toEqual([[1, ["sat"]], [2, ["fri"]]]);
    for (const mark of marks) {
      expect(onLine(mark, main!)).toBe(true);
      expect(onLine(mark, { ...main!, places: ["c", "b", "a"] })).toBe(true);
      expect(onLine(mark, { ...main!, places: ["c", "a"] })).toBe(true);
      expect(onLine(mark, { ...main!, places: ["a", "e", "c"] })).toBe(false);
    }
    const draft = { meet: { name: "Graf" }, package: pkg } as unknown as Draft;
    const html = renderToStaticMarkup(<GrafPage draft={draft} findings={findings as never} />);
    expect(html).toContain('data-fynd="2"');
    expect(html).not.toContain('data-fynd="1"');
    expect(html).toContain("Inte den här dagen.");
  });

  it("does not paint an all-day band or guess dates from a legacy finding", () => {
    const old = { id: "a1", code: "single_track_conflict", severity: "conflict",
      message: "Äldre svar 14:52–15:00 (Fre).", refs: ["a", "c", "t1", "t2", "s1"] };
    const draft = { meet: { name: "Graf" }, package: pkg } as unknown as Draft;
    const html = renderToStaticMarkup(<GrafPage draft={draft} findings={[old, { ...old, refs: [] }] as never} />);
    expect(html).toContain("Tid saknas i kontrollsvaret");
    expect(html).toContain("Platsen i grafen är okänd");
    expect(html).not.toContain("Inte på den här linjen.");
    expect(html).not.toContain('class="band conflict"');
  });
});

describe("Bana: en del av en station som egen driftplats (PLAN-34)", () => {
  // Byn's yard is a part of Byn that is its own driftplats: no section reaches it.
  const parted = { ...pkg, places: [...pkg.places, { id: "by-bg", code: "Bbg", name: "Byns bangård", kind: "manned", remote_from: null, phone: null, tracks: [], part_of: "b" }] } as unknown as Package;

  it("stands the part right by its station, not in the row of places no line reaches", () => {
    const plan = layout(parted);
    const [column, row] = plan.at.get("b") ?? [0, 0];
    const [partColumn, partRow] = plan.at.get("by-bg") ?? [99, 99];
    expect(Math.abs(partColumn - column)).toBeLessThanOrEqual(1);
    expect(Math.abs(partRow - row)).toBeLessThanOrEqual(2);
    expect(partRow).not.toBe(row);
  });

  it("marks the part with its station on the map and in the choice", () => {
    const html = renderToStaticMarkup(<Karta pkg={parted} choice={null} unsure={new Set()} onSelect={go} />);
    expect(html).toContain('class="plats manned del"');
    expect(html).toContain(">del av Byn</text>");
    expect(html).toContain('class="del"');
    const draft = { meet: { id: "m", name: "Mellby", clearance_mode: "requested" }, package: parted, facts: [], sources: [] } as unknown as Draft;
    const chosen = renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={draft} initialChoice={{ kind: "place", id: "by-bg" }} />);
    expect(chosen).toContain("<dt>Del av</dt><dd>Byn, egen driftplats som bemannas för sig</dd>");
    expect(chosen).toContain("Prickad = del av en station, egen driftplats");
  });
});
