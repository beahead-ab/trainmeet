// Trafikledningen's own part of Driftens API (contracts/drift.py) and Provbanan's, with the
// types generated from the contracts. Nothing here is typed by hand. Den här hubben, Nu, the
// clients and the meets the header needs come from @trainmeet/hubben.
import { call, DRIFT, Problem, runHeaders, type Client, type DriftEvent, type Joining } from "@trainmeet/hubben";
import type { components } from "../../../contracts/types";
import { t } from "./i18n";

type Schemas = components["schemas"];
export { call, cloudLoginAddress, DRIFT, hub, idLoginAddress, Problem, type AiService, type AiServiceChange, type Client, type CloudLink, type DriftEvent, type GivenCode, type HubInfo, type Joining, type LetIn, type OneTimeCode, type MeetSummary, type Now, type Version, type Weekday, type UpdateStatus, type MeetWifi, type ClockSource, type ClockSourceChange, type TellurianSettings, type TellurianLogEntry, type WifiProfile, type WifiStatus } from "@trainmeet/hubben";
export type Leg = Schemas["trainmeet.drift-1.now.LegNow"];
export type Clearance = Schemas["trainmeet.drift-1.now.Clearance"];
export type Actor = Schemas["trainmeet.drift-1.event.Actor"];
export type Refusal = Schemas["trainmeet.drift-1.refusal"];
export type ArchivedRun = Schemas["trainmeet.drift-1.archived-run"];
export type ArchivedLog = Schemas["trainmeet.drift-1.archived-log"];
export type Automation = Schemas["trainmeet.drift-1.automation"];
export type AutomationSettings = Schemas["trainmeet.drift-1.automation-settings"];
export type AutomationPlace = Schemas["trainmeet.drift-1.automation.AutomationPlaceStatus"];
export type ClockControl = Schemas["trainmeet.drift-1.clock"];
export type TakeOver = Schemas["trainmeet.drift-1.take-over"] & { heard: string };
export type NewDay = Schemas["trainmeet.drift-1.new-day"];
export type DaySettings = Schemas["trainmeet.drift-1.day-settings"];
export type DayStatus = Schemas["trainmeet.drift-1.day"];
export type LastJump = Schemas["trainmeet.drift-1.now.LastJump"];
export type PlacePhone = Schemas["trainmeet.drift-1.phone"];
export type MakeChange = Schemas["trainmeet.drift-1.make-change"];
export type Package = Schemas["trainmeet.meet-1"];
export type PlanVersion = Schemas["trainmeet.planning-1.published-version"];
export type SwitchCheck = Schemas["trainmeet.drift-1.switch-check"];
export type SwitchVersion = Schemas["trainmeet.drift-1.switch"];
export type SwitchPreview = Schemas["trainmeet.drift-1.switch-preview"];
export type Assign = Schemas["trainmeet.drift-1.assign"];
export type Approve = Schemas["trainmeet.drift-1.approve"];
export type Refuse = Schemas["trainmeet.drift-1.refuse"];
export type Revoke = Schemas["trainmeet.drift-1.revoke"];
export type CoupleExit = Schemas["trainmeet.drift-1.couple-exit"];
export type CoupleTrack = Schemas["trainmeet.drift-1.couple-track"];
export type ShowView = Schemas["trainmeet.screen-1.show"];
export type ChangePlace = Schemas["trainmeet.drift-1.automation-place"];
export type Preview = Schemas["trainmeet.drift-1.preview"];
export type PreviewLeg = Schemas["trainmeet.drift-1.preview.PreviewLeg"];
export type PreviewCase = Schemas["trainmeet.drift-1.preview.PreviewCase"];
export type PreviewClients = Schemas["trainmeet.drift-1.preview-clients"];
export type Command = Schemas["trainmeet.station-1.command"];
// Förare in Drift (TRAFIK-33): the drivers' side for Trafikledningen and the lokledare.
export type DriverOverview = Schemas["trainmeet.driver-1.overview"];
export type DriverRow = Schemas["trainmeet.driver-1.overview.DriverRow"];
export type ServiceOffer = Schemas["trainmeet.driver-1.overview.ServiceOffer"];
export type DriverMessage = Schemas["trainmeet.driver-1.overview.DriverMessage"];
export type DriverAlarm = Schemas["trainmeet.driver-1.overview.DriverAlarm"];
export type DriverSettings = Schemas["trainmeet.drift-1.driver-settings"];
export type ServiceRef = Schemas["trainmeet.drift-1.service"];
export type NowDriverMessage = Schemas["trainmeet.drift-1.now.NowDriverMessage"];
// Efter pappret (LOK-13, LOK-29): a service missing from the plan, which Trafikledningen decides.
export type PaperService = Schemas["trainmeet.driver-1.paper"];
export type PaperRow = Schemas["trainmeet.driver-1.paper.PaperRow"];

export const api = {
  clock: (control: ClockControl, run?: string | null) => call<DriftEvent>(`${DRIFT}/clock`, control, runHeaders(run)),
  newDay: (request: NewDay, run?: string | null) => call<DriftEvent>(`${DRIFT}/day`, request, runHeaders(run)),
  daySettings: (settings: DaySettings, run?: string | null) => call<DayStatus>(`${DRIFT}/day/settings`, settings, runHeaders(run)),
  phones: (run?: string | null) => call<PlacePhone[]>(`${DRIFT}/phones`, undefined, runHeaders(run)),
  setPhone: (change: PlacePhone, run?: string | null) => call<PlacePhone[]>(`${DRIFT}/phones`, change, runHeaders(run)),
  makeChange: (request: MakeChange, run?: string | null) => call<DriftEvent>(`${DRIFT}/changes`, request, runHeaders(run)),
  dropChange: (id: string, run?: string | null) => call<DriftEvent>(`${DRIFT}/changes/${encodeURIComponent(id)}/drop`, {}, runHeaders(run)),
  forceChange: (id: string, run?: string | null) => call<DriftEvent>(`${DRIFT}/changes/${encodeURIComponent(id)}/force`, {}, runHeaders(run)),
  package: (expected?: string | null, signal?: AbortSignal) => call<Package>(`${DRIFT}/package`, undefined, {}, headers => {
    // Older hubs sent no revision. The meet id is checked in either case.
    const revision = headers.get("X-TrainMeet-Revision");
    if (expected && revision !== null && expected !== revision) {
      throw new Problem(t("Banan har ändrats. Hämtar på nytt."), 409);
    }
  }, signal),
  // Versionsbyte (TRAFIK-03) and Lås upp (DRIFT-47).
  versions: (meet: string, signal?: AbortSignal) =>
    call<PlanVersion[]>(`/api/planering/1/meets/${encodeURIComponent(meet)}/versions`, undefined, {}, undefined, signal),
  switchPreview: (version: number, drop: string[] = []) => {
    const query = new URLSearchParams();
    for (const id of drop) query.append("drop", id);
    return call<SwitchPreview>(`${DRIFT}/switch/${version}${drop.length ? "?" + query : ""}`);
  },
  switchVersion: (request: SwitchVersion) => call<DriftEvent>(`${DRIFT}/switch`, request),
  forceSwitch: (check: SwitchCheck) => call<DriftEvent>(`${DRIFT}/switch/force`, check),
  callOffSwitch: (check: SwitchCheck) => call<DriftEvent>(`${DRIFT}/switch/call-off`, check),
  unlock: (run?: string | null) => call<DriftEvent>(`${DRIFT}/unlock`, {}, runHeaders(run)),
  // Ta över i molnet (TRAFIK-08, H8, H9): only by hand, with the meet's name written.
  takeOver: (choice: TakeOver, run?: string | null) => call<DriftEvent>(`${DRIFT}/takeover`, choice, runHeaders(run)),
  assign: (change: Assign) => call<Client>(`${DRIFT}/clients/assign`, change),
  approve: (change: Approve) => call<Client>(`${DRIFT}/clients/approve`, change),
  /** Neka a driftplats, each on its own (TRAFIK-35). */
  refuse: (change: Refuse) => call<Client>(`${DRIFT}/clients/refuse`, change),
  revoke: (change: Revoke) => call<Client>(`${DRIFT}/clients/revoke`, change),
  coupleExit: (change: CoupleExit) => call<Client>(`${DRIFT}/clients/exit`, change),
  coupleTrack: (change: CoupleTrack) => call<Client>(`${DRIFT}/clients/track`, change),
  view: (change: ShowView) => call<Client>(`${DRIFT}/clients/view`, change),
  automation: (run?: string | null) => call<Automation>(`${DRIFT}/automation`, undefined, runHeaders(run)),
  setAutomation: (settings: AutomationSettings, run?: string | null) => call<Automation>(`${DRIFT}/automation`, settings, runHeaders(run)),
  changePlace: (change: ChangePlace, run?: string | null) => call<Automation>(`${DRIFT}/automation/place`, change, runHeaders(run)),
  log: (place: string | null, number: string | null, headers?: (value: Headers) => void, cursor?: string) => {
    const query = new URLSearchParams();
    if (place) query.set("place", place);
    if (number) query.set("number", number);
    if (cursor) query.set("cursor", cursor);
    return call<DriftEvent[]>(`${DRIFT}/log?${query}`, undefined, {}, headers);
  },
  refusals: (headers?: (value: Headers) => void, cursor?: string) =>
    call<Refusal[]>(`${DRIFT}/refusals` + (cursor ? "?" + new URLSearchParams({cursor}) : ""), undefined, {}, headers),
  archives: () => call<ArchivedRun[]>(`${DRIFT}/archives`),
  archive: (key: string, place?: string | null, number?: string | null) => {
    const query = new URLSearchParams();
    if (place) query.set("place", place);
    if (number) query.set("number", number);
    return call<ArchivedLog>(`${DRIFT}/archives/${encodeURIComponent(key)}?${query}`);
  },
  // Förare (TRAFIK-33, LOK-30): the drivers, hand out and take back, and the game's settings.
  drivers: () => call<DriverOverview>(`${DRIFT}/drivers/overview`),
  handOut: (driver: string, service: ServiceRef, expected_service: ServiceRef | null, expected_paper_status?: PaperService["status"] | null) =>
    call<DriverOverview>(`${DRIFT}/drivers/hand-out`, { driver, service, expected_service, expected_paper_status }),
  takeBack: (driver: string, expected_service: ServiceRef, expected_paper_status?: PaperService["status"] | null) =>
    call<DriverOverview>(`${DRIFT}/drivers/take-back`, { driver, expected_service, expected_paper_status }),
  driverSettings: (settings: DriverSettings) => call<DriverOverview>(`${DRIFT}/drivers/settings`, settings),
  clearAlarm: (service: ServiceRef) => call<DriverOverview>(`${DRIFT}/drivers/alarms/clear`, service),
  /** Godkänn: the paper becomes an extra train the stations see, marked (LOK-13). */
  approvePaper: (paper: string, trainNumber: string) => call<DriverOverview>(`${DRIFT}/drivers/paper/${encodeURIComponent(paper)}/approve`, { train_number: trainNumber.trim() || null }),
  /** Avslå: the driver is told why. */
  rejectPaper: (paper: string, reason: string) => call<DriverOverview>(`${DRIFT}/drivers/paper/${encodeURIComponent(paper)}/reject`, { reason }),
  driverJoining: () => call<Joining>(`${DRIFT}/drivers/connect`),
  /** Släpp in en lokledare (LOK-30): a one-time code with that role. */
  locoLeadCode: (name: string, run?: string | null) =>
    call<OneTimeCodeAnswer>(`${DRIFT}/codes`, { name: name.trim() || null, role: "loco_lead" }, runHeaders(run)),
};
export type OneTimeCodeAnswer = Schemas["trainmeet.hub-1.one-time-code"];

const PROV = "/api/provbanan";
export const PREVIEW_TIMEOUT = 8000; // Four missed updates, as in Nu.

// A broken or empty response is a loss of contact, not permission to start over.
async function preview(path: string, body?: unknown): Promise<Preview> {
  const next = await call<Preview>(path, body, {}, undefined, AbortSignal.timeout(PREVIEW_TIMEOUT));
  if (!next?.context || !next.places || !next.sections || !Array.isArray(next.legs) ||
      !Array.isArray(next.cases) || !Array.isArray(next.stations) ||
      !Number.isFinite(next.clock?.seconds) || !Number.isFinite(next.clock?.speed) ||
      typeof next.clock?.running !== "boolean") throw new Problem(t("Hubbens svar om provkörningen kunde inte läsas."), 0);
  return next;
}

async function previewClients(path: string, body?: unknown): Promise<PreviewClients> {
  const next = await call<PreviewClients>(path, body, {}, undefined, AbortSignal.timeout(PREVIEW_TIMEOUT));
  if (!Array.isArray(next?.clients) || typeof next.code !== "string" || !next.code) {
    throw new Problem(t("Hubbens svar om boxarna kunde inte läsas."), 0);
  }
  return next;
}

/** Provbanan: this browser's own run, in a cookie of its own (H51). */
export const provbanan = {
  /** The run, or null when this browser has none. */
  state: async (): Promise<Preview | null> => {
    try {
      return await preview(PROV);
    } catch (error) {
      if (error instanceof Problem && error.status === 404) return null;
      throw error;
    }
  },
  start: () => preview(`${PROV}/start`, { version: 1 }),
  clock: (control: ClockControl) => preview(`${PROV}/clock`, control),
  command: (command: Command) => preview(`${PROV}/command`, command),
  clients: () => previewClients(`${PROV}/clients`),
  assign: (change: Assign) => previewClients(`${PROV}/clients/assign`, change),
  approve: (change: Approve) => previewClients(`${PROV}/clients/approve`, change),
  refuse: (change: Refuse) => previewClients(`${PROV}/clients/refuse`, change),
  revoke: (change: Revoke) => previewClients(`${PROV}/clients/revoke`, change),
  coupleExit: (change: CoupleExit) => previewClients(`${PROV}/clients/exit`, change),
  coupleTrack: (change: CoupleTrack) => previewClients(`${PROV}/clients/track`, change),
};

