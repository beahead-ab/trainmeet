// TKL i molnet (#88, TKL5): the login screen, Dina stationer with Öppna and Ny station, the account
// row with the choice when the cloud has a newer version (H71, TKLMOLN-09), the meets through the
// relay, and PROV (TKLMOLN-11). A made-up station; nothing here names a real one (RS13).
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CloudStation, Meet, Saved, State } from "./api";
import { TraffarVy, wayOf } from "./Installningar";
import { copySaid, DinaStationerVy, Inloggning, KontoradVy, LOGIN } from "./Konto";
import { stationPage, StationskortVy } from "./Stationskort";
import { leaveQuestion } from "./arbetskopia";
import { trialDescription, ProvChip, ProvRad } from "./Provmarkering";

/** The elements of a view's own tree; nested components are left as they are. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const props = node.props as { children?: ReactNode };
  return [node as ReactElement<Record<string, unknown>>, ...elements(props.children)];
}

const textOf = (node: ReactNode): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
};

const button = (found: ReactElement<Record<string, unknown>>[], label: string) => {
  const hit = found.find((e) => e.type === "button" && textOf(e.props.children as ReactNode).trim() === label);
  expect(hit, label).toBeTruthy();
  return hit as ReactElement<{ onClick: () => void; disabled?: boolean }>;
};

const cloudState = (more: Partial<State> = {}): State =>
  ({
    mode: "cloud",
    software: "TKL 0.1.0",
    set_up: false,
    unlocked: false,
    station: null,
    locked: false,
    remote: null,
    login: true,
    account: null,
    ...more,
  }) as State;

const opened = (more: Partial<NonNullable<State["account"]>> = {}): State =>
  cloudState({
    set_up: true,
    unlocked: true,
    station: { station_id: "exb", name: "Exempelby", level: 0, tried: false },
    account: { person: "Tomas Ek", base: 3, changed: false, instance: "exb1", revision: "start",
      drawing_draft: false, parts_draft: false, ...more },
  });

const stations: CloudStation[] = [
  { station_id: "exb", name: "Exempelby", version: 3, owner: null, may_edit: true, saved: "2026-11-19T10:15:00Z" },
  { station_id: "vby", name: "Västby", version: 1, owner: null, may_edit: true, saved: "2026-11-18T08:00:00Z" },
];

describe("Logga in med TrainMeet ID (TKLMOLN-01, TKLMOLN-10)", () => {
  it("is the first thing TKL in the cloud shows, with no PIN", () => {
    const html = renderToStaticMarkup(<Inloggning state={cloudState()} />);
    expect(html).toContain(`id="id-login" class="knapp primar" href="${LOGIN}">Logga in med TrainMeet ID<`);
    expect(html).toContain("ingen PIN-kod");
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain("Inloggningen gick inte");
  });

  it("opens a working copy locked with Lås, and says when the login failed", () => {
    const locked = { ...opened({ base: 1 }), unlocked: false, locked: true };
    const html = renderToStaticMarkup(<Inloggning state={locked} failed />);
    expect(html).toContain("Exempelby är låst.");
    expect(html).toContain("Logga in med TrainMeet ID igen för att låsa upp.");
    expect(html).toContain("Inloggningen gick inte. Försök igen.");
  });
});

describe("Dina stationer (TKLMOLN-02)", () => {
  const view = (more: Partial<Parameters<typeof DinaStationerVy>[0]> = {}) => ({
    person: "Tomas Ek",
    stations,
    creating: false,
    onCreate: vi.fn(),
    onLogout: vi.fn(),
    onContinue: vi.fn(),
    open: null,
    openName: null,
    changed: false,
    busy: false,
    message: "",
    onOpen: vi.fn(),
    onShare: vi.fn(),
    onNew: vi.fn(),
    onRemote: vi.fn(),
    onBack: null,
    ...more,
  });

  const card = (more: Partial<Parameters<typeof StationskortVy>[0]> = {}) => ({
    ...view(), station: stations[0]!, here: false, failed: false, onRetry: vi.fn(),
    card: { station_id: "exb", version: 3, instance: "a", level: 2 as const, tracks: 3, exits: 1, switches: 1 },
    ...more,
  });

  it("lists the account's stations with their version and opens that exact version", () => {
    const html = renderToStaticMarkup(<DinaStationerVy {...view()} />);
    expect(html).toContain("Mina stationer");
    expect(html).not.toContain("Hjälp och fel");
    expect(renderToStaticMarkup(<DinaStationerVy {...view({ helpUrl: "https://id.example/hjalp?app=tkl" })} />)).toContain("Hjälp och fel");
    expect(html).toContain("Exempelby");
    expect(html).toContain("Version 3 · sparad ");
    expect(html).toContain("Västby");
    expect(html).toContain("Ny station");
    expect(html).toContain("Skapa och spara i molnet");
    const props = card();
    const found = elements(StationskortVy(props));
    button(found, "Ställverket").props.onClick();
    button(found, "Prova").props.onClick();
    button(found, "Öppna i Studio").props.onClick();
    expect(vi.mocked(props.onOpen).mock.calls).toEqual([[stations[0]], [stations[0], "/studio/prova"], [stations[0], "/studio"]]);
  });

  it("keeps the open working copy in Studio and warns before an explicit reload", () => {
    const props = view({ open: "exb", openName: "Exempelby", changed: true, onBack: vi.fn() });
    const html = renderToStaticMarkup(<DinaStationerVy {...props} />);
    expect(html).toContain("Öppen här");
    expect(html).toContain("Exempelby har ändringar som inte är sparade i molnet.");
    const here = card({ here: true, currentLevel: 0 });
    const found = elements(StationskortVy(here));
    button(found, "Fortsätt i Studio").props.onClick();
    button(found, "Lägg till spårplan").props.onClick();
    expect(vi.mocked(here.onContinue).mock.calls).toEqual([["/studio"], ["/studio/rita"]]);
    expect(here.onOpen).not.toHaveBeenCalled();
    button(found, "Läs in igen").props.onClick();
    expect(here.onOpen).toHaveBeenCalledWith(stations[0]);
    button(elements(DinaStationerVy(props)), "Tillbaka till Exempelby").props.onClick();
    expect(props.onBack).toHaveBeenCalled();
  });

  it("shows a real plan, a large yard or a read error without guessing connections or level", () => {
    const small = card();
    const html = renderToStaticMarkup(<StationskortVy {...small} card={{ ...small.card!, lines: [[[0, 0], [100, 0]]] }} />);
    expect(html).toContain('points="0,0 100,0"');
    expect(html).toContain("3 spår · 1 utfart");
    expect(html).toContain("Nivå 2 · Signaler");
    const yard = renderToStaticMarkup(<StationskortVy {...small} card={{ ...small.card!, level: 3, switches: 59 }} />);
    expect(yard).toContain("59</b>växlar");
    expect(yard).toContain("LocoNet kräver lokal TKL");
    expect(yard).not.toContain("<svg");
    const failed = card({ card: null, failed: true });
    const problem = renderToStaticMarkup(<StationskortVy {...failed} />);
    expect(problem).not.toContain("Nivå 0");
    expect(problem).not.toContain("Lägg till spårplan");
    button(elements(StationskortVy(failed)), "Försök igen").props.onClick();
    expect(failed.onRetry).toHaveBeenCalled();
  });

  it("shares an own station on the page in ID, and says who has shared the others (KONTO-36)", () => {
    const own = card();
    button(elements(StationskortVy(own)), "Dela med en person").props.onClick();
    expect(own.onShare).toHaveBeenCalledWith(stations[0]);
    const shared = { ...stations[0]!, owner: "Kim Ek", may_edit: false };
    const html = renderToStaticMarkup(<StationskortVy {...card({ station: shared })} />);
    expect(html).toContain("Delad av Kim Ek. Du får titta, men inte spara i molnet.");
    expect(html).not.toContain("Dela med en person");
    expect(renderToStaticMarkup(<StationskortVy {...card({ station: { ...shared, may_edit: true } })} />)).toContain("Delad av Kim Ek. Du får ändra.");
    const silent = "Stationer som andra har delat med dig visas när TrainMeet ID svarar igen.";
    expect(renderToStaticMarkup(<DinaStationerVy {...view()} />)).not.toContain(silent);
    expect(renderToStaticMarkup(<DinaStationerVy {...view({ sharedUnknown: true })} />)).toContain(silent);
  });

  it("limits the visible stations and searches all of them by name and id", () => {
    const all = Array.from({ length: 493 }, (_, i) => ({ ...stations[0]!, name: "Åsen", station_id: "s" + i }));
    expect(stationPage(all, "", 0).visible).toHaveLength(6);
    expect(stationPage(all, " åseN ", 82).visible).toEqual([all[492]]);
    expect(stationPage(all, "S490", 2).visible).toEqual([all[490]]);
    expect(stationPage(all, "Österby", 0).visible).toEqual([]);
  });
  it("says when there are none yet, and while it is fetching", () => {
    expect(renderToStaticMarkup(<DinaStationerVy {...view({ stations: [] })} />)).toContain("Du har inga stationer i molnet än.");
    expect(renderToStaticMarkup(<DinaStationerVy {...view({ stations: null })} />)).toContain("Hämtar dina stationer");
  });
});

describe("The account row: Spara i molnet and the choice (TKLMOLN-07, TKLMOLN-09, H71)", () => {
  const row = (state: State, saved: Saved | null = null) => ({ state, saved, busy: false, message: "", onSave: vi.fn(), onReadNew: vi.fn(), onStations: vi.fn() });

  it("says which version in the cloud the working copy builds on, and what is not saved", () => {
    expect(copySaid(3, false)).toBe("version 3 i molnet · sparad");
    expect(copySaid(3, true)).toBe("version 3 i molnet · osparade ändringar");
    expect(copySaid(null, true)).toBe("inte sparad i molnet än");
    const clean = row(opened());
    const html = renderToStaticMarkup(<KontoradVy {...clean} />);
    expect(html).toContain("<b>Exempelby</b>");
    expect(html).toContain("version 3 i molnet · sparad");
    expect(button(elements(KontoradVy(clean)), "Spara i molnet").props.disabled).toBe(true);
    const dirty = row(opened({ changed: true }));
    const save = button(elements(KontoradVy(dirty)), "Spara i molnet");
    expect(save.props.disabled).toBe(false);
    save.props.onClick();
    expect(dirty.onSave).toHaveBeenCalledWith(null);
    button(elements(KontoradVy(dirty)), "Dina stationer").props.onClick();
    expect(dirty.onStations).toHaveBeenCalled();
  });

  it("offers Läs in den nya and Spara ändå ovanpå when the cloud has a newer version", () => {
    const saved: Saved = { revision: "start", version: null, behind: 4, message: "Molnet har version 4, sparad från en annan dator eller flik efter den du arbetar i. Läs in den nya, eller spara ändå ovanpå om stationen här är den som gäller." };
    const props = row(opened({ changed: true }), saved);
    const html = renderToStaticMarkup(<KontoradVy {...props} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Molnet har version 4");
    const found = elements(KontoradVy(props));
    button(found, "Läs in den nya (version 4)").props.onClick();
    expect(props.onReadNew).toHaveBeenCalled();
    button(found, "Spara ändå ovanpå version 4").props.onClick();
    expect(props.onSave).toHaveBeenCalledWith(4);
  });

  it("says when the save went through", () => {
    const html = renderToStaticMarkup(<KontoradVy {...row(opened(), { revision: "start", version: 5, behind: null, message: null })} />);
    expect(html).toContain("Sparad som version 5 i molnet.");
  });

  it("distinguishes both Studio drafts from the active package in Synk", () => {
    const state = opened({ drawing_draft: true, parts_draft: true });
    const html = renderToStaticMarkup(<KontoradVy {...row(state)} />);
    expect(html).toContain("version 3 i molnet · utkast här");
    expect(html).toContain("utkast i Rita och Dela stationen");
    expect(html).not.toContain("· sparad");
    expect(leaveQuestion(state)).toContain("Exempelby");
    expect(leaveQuestion(opened({ parts_draft: true }))).toContain("utkast i Dela stationen");
    expect(leaveQuestion(opened({ changed: true }))).toContain("inte sparat");
    expect(leaveQuestion(opened())).toBe("");
  });

  it("never shows an earlier receipt or choice for a new copy", () => {
    const fresh = opened({ revision: "next" });
    const old = { version: 4, revision: "start", behind: null, message: null };
    expect(renderToStaticMarkup(<KontoradVy {...row(fresh, old)} />)).not.toContain("Sparad som version");
    const retry = { ...old, version: null, behind: 4 };
    expect(renderToStaticMarkup(<KontoradVy {...row(fresh, retry)} />)).not.toContain("Spara ändå");
  });

  it("is not there without an account", () => {
    expect(KontoradVy(row(cloudState({ login: false })))).toBeNull();
  });
});

describe("The meets through the relay, and PROV (TKLMOLN-03, TKLMOLN-11)", () => {
  const meets: Meet[] = [
    { meet: "hosttraffen", name: "Höstträffen", club_name: "Exempelby MJK", starts_on: "2026-11-20", ends_on: "2026-11-22", way: "relay", hub_name: "Pi:n hemma", address: "https://moln.example.test/relay/hub-1" },
    { meet: "vartraffen", name: "Vårträffen", club_name: "Exempelby MJK", starts_on: "2027-04-10", ends_on: "2027-04-10", way: "none", hub_name: null, address: null },
    { meet: null, name: "Provbanan", club_name: null, starts_on: null, ends_on: null, way: "preview", hub_name: "Molnet", address: "https://moln.example.test" },
  ];

  it("lists the account's meets with the way there, and Provbanan marked PROV", () => {
    const props = { meets: { meets, message: null }, chosen: null, code: "", sending: false, onChoose: vi.fn(), onCode: vi.fn(), onConnect: vi.fn() };
    const html = renderToStaticMarkup(<TraffarVy {...props} />);
    expect(html).toContain("<b>Höstträffen</b>");
    expect(html).toContain("Pi:n hemma leder träffen · genom molnhubbens relä");
    expect(html).toContain("Körs inte just nu");
    expect(html).toContain("Provkörning på Molnet, skild från de riktiga träffarna");
    expect(html.match(/>PROV</g)?.length).toBe(1);
    expect(wayOf(meets[0] as Meet)).toContain("relä");
    // A meet that is not run now has nothing to choose; the others have Välj.
    const choose = elements(TraffarVy(props)).filter((e) => e.type === "button");
    expect(choose.length).toBe(2);
    (choose[0] as ReactElement<{ onClick: () => void }>).props.onClick();
    expect(props.onChoose).toHaveBeenCalledWith(0);
  });

  it("asks for the code of the chosen meet and connects to its address", () => {
    const props = { meets: { meets, message: null }, chosen: 0, code: "123456", sending: false, onChoose: vi.fn(), onCode: vi.fn(), onConnect: vi.fn() };
    const html = renderToStaticMarkup(<TraffarVy {...props} />);
    expect(html).toContain("Kod");
    const form = elements(TraffarVy(props)).find((e) => e.type === "form") as ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>;
    form.props.onSubmit({ preventDefault: () => undefined });
    expect(props.onConnect).toHaveBeenCalledWith(meets[0]);
  });

  it("marks a preview run PROV, in the header and in Ställverket", () => {
    const chip = renderToStaticMarkup(<ProvChip />);
    expect(chip).toContain('class="tm-chip prov"');
    expect(chip).toContain(">PROV<");
    expect(chip).toContain(`title="${trialDescription()}"`);
    const row = renderToStaticMarkup(<ProvRad hub="Molnet" />);
    expect(row).toContain('<span class="prov-markering">PROV</span>');
    expect(row).toContain("Provkörning i Provbanan på Molnet, skild från den riktiga träffen.");
    expect(row).toContain("Inget här går till träffen.");
  });
});
