import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DriftEvent, Now, PlanVersion } from "./api";
import { describe as text, shown } from "./drift";
import { Följer, newer, Rattelser, Spärrad, Tillbakadragen, VersionNote, Versionsbyte } from "./Versionsbyte";

const now = { meet_id: "varnamo", switch_revision: "run-a", version: 1, changes: [{ change_id: "c1", change: { kind: "cancel", train: "t43" }, status: "applied", train_number: "43", made: "06:00", waiting_for: [] }, { change_id: "c2", change: { kind: "number", train: "t44", number: "144" }, status: "applied", train_number: "44", made: "06:01", waiting_for: [] }] } as unknown as Now;
const versions = [1, 2].map((number) => ({ meet: "varnamo", number, published: "2026-11-16T09:00:00Z", checksum: "a".repeat(64) })) as PlanVersion[];

describe("Versionsbyte (TRAFIK-03, DRIFT-29, H4, H38, H66)", () => {
  it("keeps the message with the chosen target and treats it as text (#441)", () => {
    const list = [
      { ...versions[1]!, publication: { author: "Kim", hub_name: "Molnet", change_note: "Ändrad tid <b>söndag</b>" } },
      { ...versions[1]!, number: 3, publication: { author: "Sara", hub_name: "Pi:n", change_note: "Använd spår 3" } },
    ];
    const page = (current: Now) => renderToStaticMarkup(<Versionsbyte now={current} pkg={null} versions={list} preview={null} />);
    expect(page(now)).toContain("Använd spår 3");
    expect(page(now)).not.toContain("söndag");
    const waiting = page({ ...now, switch: { version: 2, waits_for: ["43"] } } as Now);
    expect(waiting).toContain("Ändrad tid &lt;b&gt;söndag&lt;/b&gt;");
    expect(waiting).not.toContain("Använd spår 3");
    expect(waiting).toContain("Kim · Molnet");
    expect(waiting).not.toContain("Sara");
  });

  it.each([
    { author: { name: "Kim" }, hub_name: "Molnet", change_note: "Spår 3" },
    { author: "", hub_name: "Molnet", change_note: "Spår 3" },
    { author: "Kim", hub_name: null, change_note: "Spår 3" },
    { author: "Kim", hub_name: "Molnet", change_note: { text: "Spår 3" } },
  ])("hides an incomplete publication without breaking Nu", publication => {
    const version = { ...versions[0], publication } as unknown as PlanVersion;
    expect(renderToStaticMarkup(<VersionNote version={version} />)).toBe("");
  });

  it.each([
    { leader: { hub_name: "Pi i hallen", silent: 0 } },
    { leader: { hub_name: "Pi i hallen", silent: 300 } },
    { locked: "version" },
  ])("offers neither a new switch nor actions on a pending one in a read-only run", state => {
    for (const waiting of [null, { version: 2, waits_for: ["8042"] }]) {
      const seen = { ...now, ...state, switch: waiting } as Now;
      expect(renderToStaticMarkup(<Versionsbyte now={seen} pkg={null} versions={versions} preview={null} />)).toBe("");
    }
  });

  it("offers the newest version after the one that runs", () => {
    expect(newer(versions, 1).map((v) => v.number)).toEqual([2]);
    expect(newer([...versions, { ...versions[1]!, number: 3, withdrawn: "2026-11-16T10:00:00Z" }], 1).map((v) => v.number)).toEqual([2]);
    const html = renderToStaticMarkup(<Versionsbyte now={now} pkg={null} versions={versions} preview={null} />);
    expect(html).toContain(">Version 2 finns<");
    expect(html).toContain(">Byt till version 2<");
    expect(renderToStaticMarkup(<Versionsbyte now={now} pkg={null} versions={versions.slice(0, 1)} preview={null} />)).toBe("");
  });

  it("lists the changes: the one taken into the version falls away, the rest kept by default", () => {
    const preview = { revision: "run-a", version: 2, changes: [{ change_id: "c1", included: true }, { change_id: "c2", included: false }], waits_for: [] };
    const html = renderToStaticMarkup(<Versionsbyte now={now} pkg={null} versions={versions} preview={preview} />);
    const restarted = renderToStaticMarkup(<Versionsbyte now={{ ...now, switch_revision: "run-b" }} pkg={null} versions={versions} preview={preview} />);
    expect(restarted).not.toContain('id="switch-go"');
    expect(html).toContain("<b>Inställt tåg 43</b>");
    expect(html).toContain("Med i version 2 · faller bort");
    expect(html).toContain("Ligger kvar ovanpå den nya versionen");
    expect(html).toContain('aria-pressed="true">Behåll</button>');
    expect(html).toContain('id="switch-go" type="button" class="primar">Byt till version 2<');
    const waits = renderToStaticMarkup(<Versionsbyte now={now} pkg={null} versions={versions} preview={{ ...preview, waits_for: ["8042"] }} />);
    expect(waits).toContain("Tåg 8042 är ute och får ändringar i version 2. Bytet väntar tills de är framme, om du inte tvingar igenom det.");
    expect(waits).toContain(">Byt när tåg 8042 är framme<");
    expect(waits).toContain(">Tvinga igenom<");
  });

  it("shows why Behåll cannot be honoured and blocks both actions until reviewed", () => {
    const preview = { revision: "run-a", version: 2, drop: [], cannot_keep: { c1: "Tåget finns inte i träffen." }, waits_for: ["43"] };
    const html = renderToStaticMarkup(<Versionsbyte now={now} pkg={null} versions={versions} preview={preview} />);
    expect(html).toContain("Går inte att behålla. Tåget finns inte i träffen.");
    expect(html).toContain('id="switch-go" type="button" class="primar" disabled=""');
    expect(html).toContain('id="switch-force-now" type="button" class="fara" disabled=""');
    expect(html).toContain(">Inte nu<");
    const after = renderToStaticMarkup(<Tillbakadragen now={{ ...now, incompatible_switch: 2 }} />);
    expect(after).toContain("Bytet till version 2 avbröts");
    expect(after).toContain("Träffen fortsätter på version 1.");
    expect(text({ kind: "version.called_off", data: { incompatible_version: 2 } } as unknown as DriftEvent))
      .toContain("för att behålla en driftändring");
  });

  it("says when a switch waits, with Tvinga igenom and Avbryt bytet", () => {
    const html = renderToStaticMarkup(<Versionsbyte now={{ ...now, switch: { version: 2, waits_for: ["8042"] } } as Now} pkg={null} versions={versions} preview={null} />);
    expect(html).toContain(">Byte till version 2 väntar<");
    expect(html).toContain("Tåg 8042 är ute och får ändringar i version 2. Bytet görs när de är framme.");
    expect(html).toContain(">Avbryt bytet<");
  });

  it("says Drift is locked, with Lås upp (DRIFT-47)", () => {
    const html = renderToStaticMarkup(<Spärrad now={{ ...now, locked: "version" } as Now} />);
    expect(html).toContain("Ett versionsbyte påbörjades och blev aldrig klart.");
    expect(html).toContain(">Lås upp<");
    expect(renderToStaticMarkup(<Spärrad now={now} />)).toBe("");
  });

  it("tells Logg of the switch, and keeps begun and done to Drift's own record", () => {
    const event = (kind: string, data: object = {}) => ({ kind, data }) as unknown as DriftEvent;
    expect(text(event("version.switched", { version: 2, forced: true }))).toBe("Version 2 körs nu, tvingad igenom");
    expect(text(event("version.switched", { version: 3, small: true }))).toBe("Version 3 togs direkt: små rättelser av tider och spår");
    expect(text(event("version.waiting", { version: 2 }))).toBe("Byte till version 2 väntar på tåg som är ute");
    expect([shown(event("transition.begun")), shown(event("transition.done")), shown(event("transition.done", { unlocked: true }))]).toEqual([false, false, true]);
    expect(text(event("transition.done", { kind: "version", unlocked: true }))).toBe("Drift upplåst");
  });

  it("explains a withdrawn target before and after the waiting switch is called off (#472)", () => {
    const waiting = { ...now, switch: { version: 2, waits_for: ["103"] } } as Now;
    const list = versions.map((v) => ({ ...v, withdrawn: v.number === 2 ? "2026-11-16T10:00:00Z" : null }));
    const html = renderToStaticMarkup(<Versionsbyte now={waiting} pkg={null} versions={list} preview={null} />);
    expect(html).toContain("Version 2 är tillbakadragen");
    expect(html).not.toContain("Tvinga igenom");
    const after = renderToStaticMarkup(<Tillbakadragen now={{ ...now, withdrawn_switch: 2 }} />);
    expect(after).toContain("Bytet till version 2 avbröts");
    expect(after).toContain("Träffen fortsätter på version 1.");
    expect(after).not.toContain("Version 1 är tillbakadragen");
    expect(text({ kind: "version.called_off", data: { withdrawn_version: 2 } } as unknown as DriftEvent)).toContain("drog tillbaka");
  });

  it("warns when the version that runs is withdrawn (H68)", () => {
    const html = renderToStaticMarkup(<Tillbakadragen now={{ ...now, withdrawn: true } as Now} />);
    expect(html).toContain("Version 1 är tillbakadragen");
    expect(html).toContain("Träffen fortsätter på den, men den kan inte startas igen.");
    expect(renderToStaticMarkup(<Tillbakadragen now={now} />)).toBe("");
  });

  it("says when another hub leads the meet and this one follows it live (SYNK-14)", () => {
    const leader = (silent: number) => ({ ...now, leader: { hub_name: "Pi:n hemma", heard: "2026-11-16T05:00:00Z", silent } }) as Now;
    const live = renderToStaticMarkup(<Följer now={leader(2)} />);
    expect(live).toContain("Följer Pi:n hemma live");
    expect(live).toContain("Klockan, klareringarna och ändringarna sköts där. Hörd nyss.");
    expect(live).not.toContain("varning");
    expect(renderToStaticMarkup(<Följer now={leader(60)} />)).toContain('class="kort varning"');
    expect(renderToStaticMarkup(<Följer now={leader(300)} />)).toContain("Hörd för 5 min sedan.");
    expect(renderToStaticMarkup(<Följer now={now} />)).toBe("");
  });

  it("offers Ta över i molnet to the administrator once the leader has been silent (TRAFIK-08)", () => {
    const leader = (silent: number) => ({ ...now, name: "Värnamo Moduldagar", leader: { hub_name: "Låtsas-Pi", heard: "2026-11-16T05:00:00Z", silent } }) as Now;
    expect(renderToStaticMarkup(<Följer now={leader(44)} admin />)).not.toContain("Ta över i molnet");
    expect(renderToStaticMarkup(<Följer now={leader(60)} />)).not.toContain("Ta över i molnet");
    const silent = renderToStaticMarkup(<Följer now={leader(45)} admin />);
    expect(silent).not.toContain("Följer Låtsas-Pi live");
    expect(silent).toContain("Kontakt saknas med Låtsas-Pi");
    expect(silent).toContain("Ta över i molnet");
    expect(silent).toContain('id="take-over-button" type="button" class="fara" disabled=""');
    expect(silent).toContain("Klockan stannar där Låtsas-Pi senast var");
    const offline = renderToStaticMarkup(<Följer now={leader(45)} admin stale />);
    expect(offline).toContain("Senast kända läge");
    expect(offline).not.toContain("Ta över i molnet");
  });
});

it("shows the frozen times, track and days of the affected visits in Nu and Logg", () => {
  const before = { arrival: null, departure: "08:00", day_offset: 0, track: "1" };
  const after = { ...before, departure: "08:10", track: "2" };
  const corrections: Now["corrections"] = [{
    call: "t105-nby", place: "nby", place_name: "Norrby", train: "t105",
    train_number: "105", days: ["sat", "sun"], before, after,
  }];
  expect(renderToStaticMarkup(<Rattelser now={now} />)).toBe("");
  const html = renderToStaticMarkup(<Rattelser now={{ ...now, version: 3, corrections }} />);
  expect(html).toContain("Version 3 togs direkt · ett rättat tågbesök");
  expect(html).toContain("Tåg 105 · Norrby");
  expect(html).toContain("avgång 08:00 till 08:10, spår 1 till 2");
  expect(html).toContain("Lördag, Söndag");
  const event = { kind: "version.switched", data: { version: 3, small: true, corrections } } as unknown as DriftEvent;
  expect(text(event)).toBe("Version 3 togs direkt. Tåg 105 i Norrby, avgång 08:00 till 08:10, spår 1 till 2");
});
