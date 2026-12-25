import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Check, Draft, MeetSummary, Proposal, StationProposal, Version } from "./api";
import { isOwn, routeOf } from "./App";
import { dates, levelText } from "./text";
import { TraffarPage } from "./Traffar";
import { VersionerPage, type VersionerProps } from "./Versioner";

const go = () => undefined;
const summary = {
  meet: { id: "varnamo", name: "Värnamo Moduldagar", country: "se", first_date: "2026-11-13", last_date: "2026-11-15", clearance_mode: "requested" },
  level: 4,
  places: 12,
  trains: 1234,
  sources: 1,
  questions: 2,
  versions: [{ meet: "varnamo", number: 1, published: "2026-11-14T08:00:00Z", checksum: "a".repeat(64), conflicts: 0, observations: 1 }],
} as unknown as MeetSummary;

describe("Träffar (S6)", () => {
  it("lists the meets with their level, trains and latest version, and Provbanan last", () => {
    const html = renderToStaticMarkup(<TraffarPage admin={false} meets={[summary]} navigate={go} />);
    expect(html).toContain('href="/planering/varnamo">Värnamo Moduldagar</a>');
    expect(html).toContain("Nivå 4 · Facit");
    expect(html).toMatch(/<td class="tal" data-label="Tåg">1\s234<\/td>/);
    expect(html).toContain("Version 1");
    expect(html).toContain('href="/provbanan">Provbanan</a>');
    expect(html).toContain('id="meet-count" class="antal">2<');
    expect(html).toContain("Logga in för att skapa en träff.");
    expect(html).not.toContain('id="new-meet"');
  });

  it("distinguishes the newest version from a startable copy at another home", () => {
    const versions = summary.versions as Version[];
    const withdrawn = { ...versions[0]!, number: 2, withdrawn: "2026-11-16T10:00:00Z" };
    const show = (rows: Version[]) => renderToStaticMarkup(
      <TraffarPage admin meets={[{ ...summary, home: "Pi Värnamo", versions: rows }]} navigate={go} />,
    );
    expect(show([withdrawn])).toContain("Tillbakadragen");
    expect(show([withdrawn])).toContain("Ingen startbar version");
    expect(show([])).not.toContain("Byt träff");
    expect(show([...versions, withdrawn])).toContain("Version 1 kan väljas i Byt träff");
    expect(show([...versions, withdrawn])).toContain("Version 2");
  });

  it("gives the administrator Ny träff", () => {
    const html = renderToStaticMarkup(<TraffarPage admin meets={[]} navigate={go} />);
    expect(html).toContain('id="new-meet"');
    expect(html).toContain(">Skapa träffen<");
    expect(html).toContain('<option value="dk">Danmark</option>');
  });

  it("offers the same six destinations to a reader without starting or creating a meet", () => {
    const html = renderToStaticMarkup(<TraffarPage admin={false} meets={[summary]} navigate={go}
      now={{ meet_id: "varnamo", version: 3, leader: null, withdrawn: false }} />);
    for (const tab of ["data", "bana", "graf", "versioner", "forarna", "klockan"]) {
      expect(html).toContain(`href="/planering/varnamo/${tab}"`);
    }
    expect(html).toContain("I Drift här · v3");
    expect(html).toContain("Version 1");
    expect(html).not.toContain('aria-controls="ny"');
    expect(html).not.toContain("Byt träff");
  });

  it("only offers pictures after confirming there are no plans, without fetching remote images", () => {
    const render = (meets: MeetSummary[] | null) => renderToStaticMarkup(
      <TraffarPage admin={false} meets={meets} navigate={go} />,
    );
    expect(render(null)).not.toContain("platform.trainmeet.app");
    expect(render([summary])).not.toContain("platform.trainmeet.app");
    const empty = render([]);
    expect(empty).toContain("Det finns ingen planerad träff här ännu.");
    expect(empty).not.toContain("<img");
    for (const key of ["nuprov", "dataprov", "grafprov", "versionerprov", "skarmprov"]) {
      expect(empty).toContain(`href="https://platform.trainmeet.app/spec#doc-${key}" target="_blank" rel="noreferrer"`);
    }
  });

  it("keeps copies and Provbanan separate and never guesses what runs elsewhere", () => {
    const html = renderToStaticMarkup(<TraffarPage admin={false} navigate={go} meets={[{ ...summary, home: "Molnet" }]} />);
    expect(html).toContain("Planeras i Molnet");
    expect(html).not.toContain("/planering/varnamo");
    expect(html).not.toContain("/planering/provbanan");
    expect(html).not.toContain("I Drift här");
    const trial = renderToStaticMarkup(<TraffarPage admin={false} navigate={go} meets={[]} now={{ meet_id: "provbanan", version: 1, leader: null, withdrawn: false }} />);
    expect(trial).toContain("Prov · I Drift här");
    expect(trial).toContain("ingen plan med egna flikar");
  });

  it("labels a follower's last report consistently with Versioner, also after withdrawal", () => {
    const leader = { hub_name: "Pi", heard: "2026-12-15T10:30:00Z", silent: 600 };
    const show = (meet_id: string) => renderToStaticMarkup(<TraffarPage admin={false} navigate={go}
      meets={[summary]} now={{ meet_id, version: 1, leader, withdrawn: true }} />);
    const follower = show("varnamo");
    expect(follower).toContain("Senast följd · v1");
    expect(follower).toContain("Besked från ledaren");
    expect(follower).toContain("Tillbakadragen");
    expect(follower).not.toContain("I Drift här");
    expect(show("provbanan")).toContain("Prov · Senast följd");
    expect(show("provbanan")).not.toContain("I Drift här");
  });

  it("says the dates and the level as before", () => {
    expect(dates(summary.meet)).toMatch(/13 nov\. 2026 – 15 nov\. 2026|13 nov 2026 – 15 nov 2026/);
    expect(dates({ ...summary.meet, first_date: null, last_date: null })).toBe("Inget datum");
    expect(levelText(null)).toBe("Inget underlag");
  });
});

describe("Versioner (S6)", () => {
  const draft = { revision: 3, meet: { id: "varnamo", name: "Värnamo Moduldagar" }, package: {} } as unknown as Draft;
  const check = { revision: 3, findings: [{ id: "f1", severity: "conflict", code: "x", message: "Två tåg på samma spår." }] } as Check;
  const versions = summary.versions as Version[];

  it("offers a connected station separately from published data and the ten changes (H28)", () => {
    const offer = {
      id: "station-1", meet: "varnamo", version: 1, made: "2026-12-14T05:10:00Z",
      place: "p4", place_code: "Lek", place_name: "Lekby", status: "waiting",
      outside: { station_id: "lekby-tkl", name: "Lekby bangård", tracks: [{ id: "l", label: "Lokspåret" }],
        exits: [{ id: "v", side: "left", name: "Mot skogen" }], parts: [{ name: "Godsbangården" }] },
    } as const;
    const show = (admin: boolean, status: string, revision = 3) => renderToStaticMarkup(
      <VersionerPage admin={admin} meet="varnamo" draft={draft} check={{ ...check, revision }}
        versions={versions} proposals={[]} stations={[{ ...offer, status } as unknown as StationProposal]} />
    );
    const html = show(true, "waiting");
    expect(html).toContain("· 1 väntar");
    expect(html).not.toContain("Inga förslag väntar");
    expect(html).toContain("Koppla Lekby bangård till Lekby (Lek)");
    expect(html).toContain("Lokspåret");
    expect(html).toContain("Mot skogen");
    expect(html).toContain("Godsbangården");
    expect(html).toContain("Ta med i version 2");
    expect(html).toContain("Avslå");
    expect(show(false, "waiting")).not.toContain("Ta med i version");
    expect(show(false, "waiting")).not.toContain("Avslå");
    expect(show(true, "waiting", 4)).toMatch(/disabled=""[^>]*>Ta med i version 2/);
    expect(show(true, "taken")).toContain("1 medtaget");
    expect(show(true, "rejected")).toContain("1 avslaget");
    expect(show(true, "rejected")).not.toContain("Lokspåret");
  });

  it("keeps ordinary changes available even if a station proposal is delayed or unavailable", () => {
    const proposal = { id: "c", train_number: "43", status: "waiting", made: "2026-12-14T05:10:00Z",
      version: 1, change: { kind: "cancel", train: "t43" } } as Proposal;
    const show = (stations: null | "unavailable", revision = 3) => renderToStaticMarkup(
      <VersionerPage admin meet="varnamo" draft={draft} check={{ ...check, revision }} versions={versions}
        proposals={[proposal]} stations={stations} />
    );
    for (const html of [show(null), show("unavailable")]) {
      expect(html).toContain("43");
      expect(html).toContain("Ta med i version 2");
      expect(html).not.toContain("· 1 väntar");
      expect(html).not.toContain("Inga förslag väntar");
    }
    expect(show(null)).toContain("Hämtar stationsförslagen");
    expect(show("unavailable")).toContain("Kunde inte hämta stationsförslagen");
    const older = show("unavailable", 2);
    expect(older).toMatch(/disabled=""[^>]*>Ta med i version 2/);
    expect(older).toMatch(/disabled=""[^>]*>Avslå/);
  });

  it("separates the draft, current check and unanswered proposals from the last publication", () => {
    const home = { here: true, meet: "varnamo", hub_id: "h", hub_name: "Molnet", generation: 1, since: null };
    const plan = { ...draft, package: { trains: [{ id: "t1", number: "41" }], places: [], sections: [], duties: [] }, taken: [] } as unknown as Draft;
    const proposal = { id: "c1", status: "waiting", made: "2026-12-14T05:10:00Z", version: 1, change: { kind: "extra", number: "9801", copy_of: "t1", departure: "05:10" } } as Proposal;
    const render = (listed: Version[] | null, revision: number) => renderToStaticMarkup(
      <VersionerPage admin meet="varnamo" draft={plan} check={{ ...check, revision }} home={home} versions={listed} proposals={[proposal]} />
    );
    const html = render(versions, 3);
    expect(html.indexOf("Träffens hem")).toBeGreaterThan(0);
    expect(html.indexOf("Molnet")).toBeLessThan(html.indexOf("Trafikkontroll"));
    expect(html).toContain('href="#export-from"');
    expect(html).toContain("1</b>konflikt</span>");
    expect(html).toContain('id="nasta-rubrik">Nästa version');
    const included = html.slice(html.indexOf('id="nasta-rubrik"'), html.indexOf('id="forslag"'));
    expect(included).toContain("Tåg</dt><dd>1</dd>");
    expect(included).not.toContain("9801");
    expect(html).toContain("Extratåg 9801");
    expect(render(null, 3)).not.toContain("Publicera version 1");
    expect(render(null, 3)).not.toContain("Ta med i version 1");
    expect(render(versions, 2)).not.toContain('id="fyndantal"');
    expect(render(versions, 2)).toContain("Kontrollen gäller ett annat utkast");
  });

  it("reads legacy singular findings without editing frozen messages or other findings", () => {
    const findings = [
      { id: "questions", code: "unanswered_questions", message: "1 fråga från importen är obesvarade." },
      { id: "unsure", code: "unsure_facts", message: "1 uppgift är osäkra, inte bekräftade." },
      { id: "other", code: "unsure_facts", message: "2 uppgifter är osäkra, inte bekräftade." },
    ].map(f => ({ ...f, refs: [], severity: "observation" as const }));
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={{ ...check, findings }} versions={versions} />);
    expect(html).toContain("1 fråga från importen är obesvarad.");
    expect(html).toContain("1 uppgift är osäker, inte bekräftad.");
    expect(html).toContain("2 uppgifter är osäkra, inte bekräftade.");
    expect(findings[0]?.message).toContain("obesvarade");
  });

  it("shows the check, the versions newest first and Kör i Drift", () => {
    const html = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={check} versions={versions} />);
    expect(html).toContain('<span class="pill conflict">Konflikt</span><span>Två tåg på samma spår.</span>');
    expect(html).toContain("<b>Version 1</b>");
    expect(html).toContain('href="/drift?traff=varnamo&amp;version=1#ny-traff">Kör i Drift →</a>');
    expect(html).not.toContain('id="publish"');
  });

  it("distinguishes the version in Drift from the last publication and a follower's last report", () => {
    const two = [...versions, { ...versions[0]!, number: 2 }];
    const show = (now: VersionerProps["now"], outdated = false) => renderToStaticMarkup(
      <VersionerPage admin meet="varnamo" draft={draft} check={check} versions={two} now={now} outdated={outdated} />
    );
    const now = { meet_id: "varnamo", version: 1, withdrawn: false, leader: null };
    const running = show(now);
    expect(running).toContain("I Drift här · v1");
    expect(running).toContain('<span class="planlage drift">I Drift här');
    expect(running).toContain('<span class="planlage publicerad">Senast publicerad');
    expect(running).toContain("Senast publicerad var version 2.");
    expect(running).toContain("Publicera version 3");
    expect(show({ ...now, meet_id: "annan" })).not.toContain("I Drift här");
    expect(show(null)).not.toContain("I Drift här");
    const follower = show({ ...now, leader: { hub_name: "Pi", heard: "2026-12-15T10:30:00Z", silent: 600 } });
    expect(follower).toContain("Senaste besked från ledaren · v1");
    expect(follower).toContain("Senast bekräftad");
    expect(follower).not.toContain("Körs på Pi");
    const fresh = show({ ...now, leader: { hub_name: "Pi", heard: "2026-12-15T10:30:00Z", silent: 44 } });
    expect(fresh).toContain("Körs på Pi");
    expect(fresh).not.toContain("Senast bekräftad");
    expect(follower).not.toContain("I Drift här");
    const newer = show({ ...now, version: 3 }, true);
    expect(newer).toContain("Hämta versioner och utkast");
    expect(newer).not.toContain("Publicera version 3");
    expect(show({ ...now, withdrawn: true })).not.toContain("version=1#ny-traff");
  });

  it("says what stops publishing and asks the double-track question (PLAN-35)", () => {
    const asked = { ...check, blocking: ["Träffen saknar första eller sista dag. Ange dem under Träffar."], double_track: [{ section: "d8", conflicts: 2, fingerprint: "f".repeat(64), message: "Är det dubbelspår på Nättelund–Mohult? I så fall försvinner 2 konflikter." }] } as Check;
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={asked} versions={versions} />);
    expect(html).toContain('<span class="pill conflict">Stoppar</span><span>Träffen saknar första eller sista dag.');
    expect(html).toContain('disabled="">Publicera version 2<');
    expect(html).toContain("Rätta det som stoppar först.");
    expect(html).toContain("Är det dubbelspår på Nättelund–Mohult?");
    expect(html).toContain(">Ja, dubbelspår<");
    const older = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={{ ...asked, revision: 2 }} versions={versions} />);
    expect(older).toContain("Kontrollen gäller ett annat utkast");
    expect(older).not.toContain("Träffen saknar första eller sista dag.");
    expect(older).not.toContain("Är det dubbelspår");
    expect(older).not.toContain('id="double-track"');
    expect(older).not.toContain("Inga fynd.");
    const looking = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={asked} versions={versions} />);
    expect(looking).not.toContain(">Ja, dubbelspår<");
  });

  it("shows the reasonableness check with Låt stå, Ta tillbaka and Visa i rutnätet (PLAN-36)", () => {
    const deviation = (id: string, let_stand: boolean) => ({ id, kind: "long_dwell", title: "Ovanligt långt uppehåll", message: "Tåg 5661 står 1 h i Steinsnes (ankomst 07:57, avgång 08:57). Andra tåg står 2 min (median av 33 tåg).", train: "t80", train_number: "5661", calls: ["c1"], days: ["mon", "tue", "wed", "thu", "fri"], minutes: 60, usual: 2, samples: 33, fingerprint: "f".repeat(64), let_stand });
    const checked = { ...check, deviations: [deviation("a", false), deviation("b", true)] } as Check;
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={checked} versions={versions} />);
    expect(html).toContain("Rimlighet <span class=\"liten\">· 1 att granska</span>");
    expect(html).toContain('<span class="pill observation">Ovanligt långt uppehåll</span>');
    expect(html).toContain("Tåg 5661 står 1 h i Steinsnes");
    expect(html).toContain(" · Mån–Fre");
    expect(html).toContain('href="/planering/varnamo/data?block=calls&amp;sok=5661">Visa i rutnätet</a>');
    expect(html).toContain(">Låt stå<");
    expect(html).toContain("<summary>1 lämnad som den är</summary>");
    const fri = { ...checked, deviations: [{ ...deviation("fri", false), days: ["fri"] }] } as Check;
    const read = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={fri} versions={versions} />);
    expect(read).toContain(" · Fredag");
    expect(read).not.toContain(">Låt stå<");
    expect(html).toContain(">Ta tillbaka<");
    const newer = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={{ ...checked, revision: 4 }} versions={versions} />);
    expect(newer).toContain("Rimlighetskontroll saknas");
    expect(newer).not.toContain("Ovanligt långt uppehåll");
    expect(newer).not.toContain("Visa i rutnätet");
    expect(newer).not.toContain("Låt stå");
    expect(newer).not.toContain("Ta tillbaka");
    const looking = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={checked} versions={versions} />);
    expect(looking).not.toContain(">Låt stå<");
    expect(looking).toContain("Visa i rutnätet");
  });

  it("offers the exports of the draft, and the sources only to the administrator (PLAN-07)", () => {
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={check} versions={versions} />);
    expect(html).toContain('<option value="" selected="">Utkastet</option><option value="1">Version 1</option>');
    expect(html).toContain('href="/api/planering/1/meets/varnamo/export/stationstidtabeller" download="">Stationstidtabeller</a>');
    expect(html).toContain('href="/api/planering/1/meets/varnamo/export/tidtabell" download="">Hela tidtabellen</a>');
    expect(html).toContain(">Underlaget som ZIP<");
    const looking = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={check} versions={versions} />);
    expect(looking).toContain(">Köruppdragen<");
    expect(looking).toContain("Körpapper som PDF");
    expect(looking).toContain("En PDF per tjänst");
    expect(looking).not.toContain("Underlaget som ZIP");
  });

  it("marks a withdrawn version and offers Dra tillbaka to the administrator (PLAN-18)", () => {
    const two = [...versions, { ...versions[0]!, number: 2, withdrawn: "2026-11-16T10:00:00Z" }] as Version[];
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={check} versions={two} />);
    expect(html).toContain('class="tillbakadragen"><td role="rowheader"><b>Version 2</b>');
    expect(html).toContain("Tillbakadragen ");
    expect(html).not.toContain("version=2#ny-traff");
    expect(html).toContain('aria-controls="withdraw-1">Dra tillbaka</button>');
    const looking = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={check} versions={two} />);
    expect(looking).not.toContain("Dra tillbaka</button>");
  });

  it("lets the organizer publish only with the right to, and only the administrator withdraw (PLAN-24)", () => {
    const two = [...versions, { ...versions[0]!, number: 2 }] as Version[];
    const planning = renderToStaticMarkup(<VersionerPage admin mayPublish={false} mayWithdraw={false} meet="varnamo" draft={draft} check={check} versions={two} />);
    expect(planning).not.toContain("Publicera version 3");
    expect(planning).toContain("Klubbens administratör ger rätten att publicera i TrainMeet ID.");
    expect(planning).not.toContain("Dra tillbaka</button>");
    const publishing = renderToStaticMarkup(<VersionerPage admin mayPublish mayWithdraw={false} meet="varnamo" draft={draft} check={check} versions={two} />);
    expect(publishing).toContain(">Publicera version 3<");
    expect(publishing).not.toContain("ger rätten att publicera");
    expect(publishing).not.toContain("Dra tillbaka</button>");
    // Läsare (H16): the plan, with no buttons.
    const reading = renderToStaticMarkup(<VersionerPage admin={false} mayPublish={false} mayWithdraw={false} meet="varnamo" draft={draft} check={check} versions={two} />);
    expect(reading).toContain("Kör i Drift");
    expect(reading).not.toContain("<button");
  });

  it("does not show a different revision's findings even in a read-only plan (#733)", () => {
    for (const result of [null, { ...check, revision: 2 }, { ...check, revision: 4 }]) {
      const reading = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={draft} check={result} versions={versions} />);
      expect(reading).toContain("Trafikkontroll saknas");
      expect(reading).not.toContain("Två tåg på samma spår.");
      expect(reading).not.toContain("Inga fynd.");
      expect(reading).not.toContain('id="fyndantal"');
      expect(reading).not.toContain("<button");
    }
  });

  it("does not publish against an older traffic check (H81)", () => {
    const old = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={{ ...check, revision: 2 }} versions={versions} />);
    expect(old).toContain('disabled="">Publicera version 2<');
    expect(old).toContain("Kontrollen gäller ett annat utkast");
    const current = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={check} versions={versions} />);
    expect(current).not.toContain('disabled="">Publicera version 2<');
    expect(current).toContain("Utkastets revision 3");
  });

  it("lets the administrator publish the next version, once there is a plan", () => {
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={draft} check={check} versions={versions} />);
    expect(html).toContain(">Publicera version 2<");
    const empty = renderToStaticMarkup(<VersionerPage admin meet="ny" draft={{ ...draft, package: null }} check={{ revision: 3, findings: [] }} versions={[]} />);
    expect(empty).toContain("Lägg till underlag under Data först.");
    expect(empty).toContain('disabled="">Publicera version 1<');
    expect(empty).toContain("Ingen version är publicerad än.");
  });

  it("shows which accepted change could not be applied to a replacement source before publishing", () => {
    const change = { kind: "times", train: "gone", minutes: 5 };
    const proposal = { id: "c1", status: "taken", train_number: "101", change } as Proposal;
    const view = (applied?: boolean) => {
      const current = { ...draft, taken: [{ id: "c1", change, applied }] } as Draft;
      return renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={current} check={check} versions={versions} proposals={[proposal]} />);
    };
    const html = view(false);
    expect(html).toContain("Driftändringar som saknas i utkastet");
    expect(html).toContain("Tåg 101: +5 min");
    expect(html).toContain('aria-describedby="omitted-changes"');
    expect(html.indexOf("Ingår inte")).toBeLessThan(html.indexOf("Publicera version 2"));
    expect(html).not.toContain('disabled="">Publicera version 2<');
    expect(view(true)).not.toContain("omitted-changes");
    expect(view()).not.toContain("omitted-changes");
  });

  it("never names an earlier proposal from a replacement draft (#722)", () => {
    const change = { kind: "extra", number: "9101", departure: "10:00", copy_of: "t101" };
    const proposal = { id: "c1", version: 1, status: "waiting", made: "2026-11-16T09:00:00Z", change } as Proposal;
    const pkg = { places: [{ id: "p8", name: "Åsen" }], sections: [], trains: [{ id: "t101", number: "655", calls: [] }] };
    const page = (p: Proposal) => {
      const taken = { ...p, id: "c2", status: "taken" as const };
      const current = { ...draft, package: pkg, taken: [{ id: taken.id, change: taken.change, applied: false }] } as unknown as Draft;
      return renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={current} check={check} versions={versions} proposals={[p, taken]} />);
    };
    expect(page(proposal)).not.toContain("kopia av 655");
    expect(page({ ...proposal, copied_number: "101" }).match(/kopia av 101/g)).toHaveLength(2);
    const station = { ...proposal, change: { kind: "place", place: "p8", place_kind: "unmanned" } } as Proposal;
    expect(page(station)).not.toContain("Åsen obemannad");
    expect(page({ ...station, names: { place: "Nättelund" } }).match(/Nättelund obemannad/g)).toHaveLength(2);
  });

  it("lists the proposals from Drift with Ta med and Avslå, and what was answered before (PLAN-03)", () => {
    const planned = { ...draft, package: { places: [{ id: "nby", name: "Norrby", code: "Nby", kind: "manned" }], sections: [], trains: [{ id: "t101", number: "101", calls: [] }] } } as unknown as Draft;
    const proposal = (id: string, status: Proposal["status"], change: object, number: string | null = null) =>
      ({ id, meet: "varnamo", version: 1, change, train_number: number, made: "2026-11-16T09:00:00Z", status, answered: null }) as unknown as Proposal;
    const proposals = [
      proposal("c1", "waiting", { kind: "cancel", train: "t43" }, "43"),
      { ...proposal("c2", "waiting", { kind: "extra", number: "9101", departure: "10:00", copy_of: "t101" }), copied_number: "101" },
      proposal("c3", "taken", { kind: "cancel", train: "t101" }),
      proposal("c4", "rejected", { kind: "cancel", train: "t101" }),
    ];
    const html = renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={planned} check={check} versions={versions} proposals={proposals} />);
    expect(html).toContain('id="proposal-count" class="liten">· 2 väntar</span>');
    expect(html).toContain("<b>Inställt tåg 43</b>");
    expect(html).toContain("<b>Extratåg 9101, kopia av 101 kl. 10:00</b>");
    expect(html).toContain("körde version 1");
    expect(html).toContain(">Ta med i version 2<");
    expect(html).toContain(">Avslå<");
    expect(html).toContain("Tidigare beslut · 1 medtaget · 1 avslaget");
    const looking = renderToStaticMarkup(<VersionerPage admin={false} meet="varnamo" draft={planned} check={check} versions={versions} proposals={proposals} />);
    expect(looking).not.toContain(">Avslå<");
    expect(looking).toContain("För att ta med eller avslå behöver du planera i träffens hem.");
    expect(renderToStaticMarkup(<VersionerPage admin meet="varnamo" draft={planned} check={check} versions={versions} proposals={[]} />)).toContain("Inga förslag väntar.");
  });
});

describe("the addresses", () => {
  it("draws all of Planering: Träffar, Data, Bana, Graf and Versioner", () => {
    expect(routeOf("/planering")).toEqual({ page: "traffar" });
    expect(routeOf("/planering/varnamo")).toEqual({ page: "data", meet: "varnamo" });
    expect(routeOf("/planering/varnamo/data")).toEqual({ page: "data", meet: "varnamo" });
    expect(routeOf("/planering/varnamo/bana")).toEqual({ page: "bana", meet: "varnamo" });
    expect(routeOf("/planering/varnamo/graf")).toEqual({ page: "graf", meet: "varnamo" });
    expect(routeOf("/planering/varnamo/versioner")).toEqual({ page: "versioner", meet: "varnamo" });
    expect(routeOf("/planering/varnamo/klockan")).toEqual({ page: "klockan", meet: "varnamo" });
    expect(isOwn("/planering/")).toBe(true);
    expect(isOwn("/planering/varnamo/bana")).toBe(true);
    expect(isOwn("/drift")).toBe(false);
    expect(isOwn("/provbanan")).toBe(false);
  });
});

describe("Ny träff ur TrainMeet ID (ID10, #78)", () => {
  const choice = { id: "cccccccc-6666-4777-8888-999900001111", name: "Höstträffen", club_name: "Västby MJK", starts_on: "2026-11-20", ends_on: "2026-11-22", hub_meet: null };

  it("lets someone logged in with ID make the hub's meet from a meet they plan in ID", () => {
    const html = renderToStaticMarkup(<TraffarPage admin={false} person idMeets={[choice, { ...choice, id: "x", name: "Vårträffen", hub_meet: "vartraffen" }]} meets={[]} navigate={go} />);
    expect(html).toContain("Ny träff ur TrainMeet ID");
    expect(html).toContain("<b>Höstträffen</b>");
    expect(html).toContain("Västby MJK · 2026-11-20 – 2026-11-22");
    expect(html).toContain(">Skapa träffen i hubben<");
    expect(html).toContain('href="/planering/vartraffen">Öppna<');
    expect(html).not.toContain('id="new-meet"');
  });

  it("says where the role is given when they plan nothing", () => {
    const html = renderToStaticMarkup(<TraffarPage admin={false} person idMeets={[]} meets={[]} navigate={go} />);
    expect(html).toContain("Du är inte arrangör för någon träff i TrainMeet ID.");
  });
});
