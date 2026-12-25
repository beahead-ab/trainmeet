// The hub's API behind the header: Den här hubben (contracts/hub.py), Nu and the clients from
// Driftens API (contracts/drift.py), and the meets from Planering, with the types generated
// from the contracts. Nothing here is typed by hand. The session is an HttpOnly cookie the
// pages never see; without it a page only looks (S1).
import type { components } from "../../../contracts/types";
import { LANGUAGE, languageHeaders, t } from "./i18n";
import { weekdayLabels } from "./traff";

type Schemas = components["schemas"];
export type HubInfo = Schemas["trainmeet.hub-1.info"];
export type OneTimeCode = Schemas["trainmeet.hub-1.one-time-code"];
export type LoggedOut = Schemas["trainmeet.hub-1.logged-out"];
export type GivenCode = Schemas["trainmeet.hub-1.given-code"];
export type LetIn = Schemas["trainmeet.hub-1.let-in"];
export type Version = Schemas["trainmeet.hub-1.version"];
export type AiService = Schemas["trainmeet.hub-1.ai-service"];
export type AiServiceChange = Schemas["trainmeet.hub-1.ai-service-change"];
export type Now = Schemas["trainmeet.drift-1.now"];
export type Weekday = Schemas["trainmeet.drift-1.now.Weekday"];
export type Client = Schemas["trainmeet.drift-1.client"];
export type DriftEvent = Schemas["trainmeet.drift-1.event"];
export type Joining = Schemas["trainmeet.drift-1.joining"];
export type MeetSummary = Schemas["trainmeet.planning-1.meet-summary"];
export type StartMeet = Schemas["trainmeet.drift-1.start"];
export type CloudLink = Schemas["trainmeet.sync-1.cloud-link"];
export type WifiStatus = Schemas["trainmeet.hub-1.wifi-status"];
export type WifiProfile = Schemas["trainmeet.hub-1.wifi-status.WifiProfile"];
export type WifiProfileChange = Schemas["trainmeet.hub-1.wifi-profile-change"];
export type WifiAction = Schemas["trainmeet.hub-1.wifi-action"];
export type UpdateStatus = Schemas["trainmeet.hub-1.update-status"];
export type MeetWifi = Schemas["trainmeet.hub-1.meet-wifi"];
export type MeetWifiChange = Schemas["trainmeet.hub-1.meet-wifi-change"];
export type ClockSource = Schemas["trainmeet.hub-1.clock-source"];
export type ClockSourceChange = Schemas["trainmeet.hub-1.clock-source-change"];
export type TellurianSettings = Schemas["trainmeet.hub-1.tellurian"];
export type TellurianChange = Schemas["trainmeet.hub-1.tellurian-change"];
export type TellurianLogEntry = Schemas["trainmeet.drift-1.tellurian-log"];
export type Participant = Schemas["trainmeet.hub-1.participant"];
export type WifiVerb = "scan" | "delete" | "order" | "connect" | "confirm" | "rollback";
const NETWORK = { "X-TrainMeet-Network": "1" };
export type CloudLinkChange = Schemas["trainmeet.sync-1.cloud-link-change"];

export const DRIFT = "/api/drift/1";

/** What the hub said no to, in its own words, or that it could not be reached (status 0). */
export class Problem extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const detail = (answer: unknown, otherwise: string) => {
  const said = (answer as { detail?: unknown } | null)?.detail;
  return typeof said === "string" ? said : otherwise;
};

/** One call to the hub: GET without a body, POST with one; a no becomes a Problem. */
export async function call<T>(path: string, body?: unknown, extra: Record<string, string> = {}, onHeaders?: (headers: Headers) => void, signal?: AbortSignal): Promise<T> {
  const sending = body !== undefined;
  const response = await fetch(path, {
    method: sending ? "POST" : "GET",
    headers: { ...languageHeaders(), ...(sending ? { "Content-Type": "application/json" } : {}), ...extra },
    body: sending ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
    cache: "no-store",
    signal,
  }).catch(() => null);
  if (!response) throw new Problem(t("Kontakten med Hubben bröts. Försöker igen …"), 0);
  const answer: unknown = await response.json().catch(() => ({}));
  if (!response.ok) throw new Problem(detail(answer, t("Det gick inte.")), response.status);
  onHeaders?.(response.headers);
  return answer as T;
}

// H82. Older hubs have no marker. Send the one from the screen the user acted on.
export function runHeaders(run?: string | null): Record<string, string> {
  return run ? { "X-TrainMeet-Run": run } : {};
}

// Other tabs may still show a one-time code for the previous operator.
// Send only a signal, never the session, a name or a credential.
function sessionChannel() {
  try {
    return new window.BroadcastChannel("trainmeet.hub.login");
  } catch {
    return null; // unavailable in some browsers
  }
}

function changedLogin() {
  const channel = sessionChannel();
  channel?.postMessage(null);
  channel?.close();
}

function validSummary(row: MeetSummary) {
  const { meet, versions = [], start_days = {} } = row ?? {};
  return typeof meet?.id === "string" && !!meet.id.trim() && typeof meet.name === "string" && !!meet.name.trim()
    && Array.isArray(versions) && versions.every(v => Number.isSafeInteger(v?.number) && v.number > 0
      && typeof v.published === "string" && Number.isFinite(Date.parse(v.published)))
    && !!start_days && typeof start_days === "object" && !Array.isArray(start_days)
    && Object.values(start_days).every(day => weekdayLabels().some(([key]) => day === key));
}

async function meetNetwork(change?: Partial<MeetWifiChange>): Promise<MeetWifi> {
  const request = new AbortController();
  const timeout = window.setTimeout(() => request.abort(), 15000);
  try {
    const saved = await call<MeetWifi>("/api/hub/meet-wifi", change, {}, undefined, request.signal);
    if (typeof saved?.name !== "string" || typeof saved.open !== "boolean" || typeof saved.has_password !== "boolean") {
      throw new Problem(t("Svaret om träffens Wi-Fi saknas."), 0);
    }
    return saved;
  } finally {
    window.clearTimeout(timeout);
  }
}

export const hub = {
  onLoginChange: (changed: () => void) => {
    const channel = sessionChannel();
    if (channel) channel.onmessage = changed;
    return () => channel?.close();
  },
  info: (signal?: AbortSignal) => call<HubInfo>("/api/hub", undefined, {}, undefined, signal),
  version: () => call<Version>("/api/version"),
  setUp: (name: string, pin: string) => call<unknown>("/api/hub/setup", { name, pin }, {}, changedLogin),
  logIn: (pin: string) => call<unknown>("/api/hub/login", { pin }, {}, changedLogin),
  /** Engångskoden från trafikledningen (H56): a role in the meet that runs, and only there. */
  logInWithCode: (code: string) => call<unknown>("/api/hub/login/code", { code }, {}, changedLogin),
  /** On the meet's Pi: Logga in igen with the ticket from ID, without internet (KONTO-11). */
  logInAgain: () => call<unknown>("/api/hub/id/again", {}, {}, changedLogin),
  // På den här hubben (SYNK-07): the hub's name, and a new PIN with the current one first.
  rename: (name: string) => call<HubInfo>("/api/hub/name", { name }),
  defaultLanguage: (language: Schemas["trainmeet.hub-1.language"]["language"]) =>
    call<HubInfo>("/api/hub/language", { language }),
  changePin: (pin: string, newPin: string) => call<unknown>("/api/hub/pin", { pin, new_pin: newPin }),
  /** Logga ut; after a login with ID the browser goes to ID to log out there too (KONTO-01). */
  logOut: () => call<LoggedOut>("/api/hub/logout", {}, {}, changedLogin),
  // Pi:ns nät (SYNK-26): a change carries the hub's own mark; a password never comes back.
  wifi: () => call<WifiStatus>("/api/hub/wifi"),
  // Uppdateringen (SYNK-23): on a Pi, on the button, never during a meet.
  update: () => call<UpdateStatus>("/api/hub/update"),
  startUpdate: () => call<UpdateStatus>("/api/hub/update", {}, NETWORK),
  saveWifi: (change: Partial<WifiProfileChange> & Pick<WifiProfileChange, "ssid" | "security">) => call<WifiStatus>("/api/hub/wifi/save", change, NETWORK),
  wifiAction: (action: WifiVerb, given: Partial<WifiAction>) => call<WifiStatus>(`/api/hub/wifi/${action}`, given, NETWORK),
  // Träffens Wi-Fi (H45): what participants and screens show; the password never comes back.
  meetWifi: () => meetNetwork(),
  saveMeetWifi: (change: Partial<MeetWifiChange>) => meetNetwork(change),
  clockSource: (run?: string | null) => call<ClockSource>("/api/hub/clock-source", undefined, runHeaders(run)),
  saveClockSource: (change: ClockSourceChange, run?: string | null) => call<ClockSource>("/api/hub/clock-source", change, runHeaders(run)),
  tellurian: (run?: string | null) => call<TellurianSettings>("/api/hub/tellurian", undefined, runHeaders(run)),
  saveTellurian: (change: TellurianChange, run?: string | null) => call<TellurianSettings>("/api/hub/tellurian", change, runHeaders(run)),
  tellurianLog: (run?: string | null) => call<TellurianLogEntry[]>("/api/hub/tellurian/log", undefined, runHeaders(run)),
  // Deltagarna (S8): what the participant page may show the one who looks.
  participant: (signal?: AbortSignal) => call<Participant>("/api/deltagare", undefined, {}, undefined, signal),
  // Only the opaque revision from the Hub, never a name or password.
  wifiPicture: (revision?: string | null) => "/api/deltagare/wifi.svg" + (revision ? "?v=" + encodeURIComponent(revision) : ""),
  // Egen AI under Den här hubben (H58): the key goes in and is never shown again.
  ai: () => call<AiService>("/api/hub/ai"),
  connectAi: (change: AiServiceChange) => call<AiService>("/api/hub/ai", change),
  disconnectAi: () => call<unknown>("/api/hub/ai/disconnect", {}),
  // Molnet (SYNK-02): the Pi follows meets in the cloud; the key never comes back here.
  cloud: () => call<CloudLink[]>("/api/hub/cloud"),
  connectCloud: (change: CloudLinkChange) => call<CloudLink[]>("/api/hub/cloud", change),
  disconnectCloud: (meet: string) => call<CloudLink[]>(`/api/hub/cloud/${encodeURIComponent(meet)}/disconnect`, {}),
  // Träffens hem (H35): to the Pi before the meet, back to the cloud after.
  takeHome: (meet: string) => call<CloudLink[]>(`/api/hub/cloud/${encodeURIComponent(meet)}/take`, {}),
  handBack: (meet: string) => call<CloudLink[]>(`/api/hub/cloud/${encodeURIComponent(meet)}/back`, {}),
  /** Nu, open to everyone who looks; null when no meet is started. */
  now: async (signal?: AbortSignal): Promise<Now | null> => {
    try {
      const state = await call<Now>(`${DRIFT}/now`, undefined, {}, undefined, signal);
      if (!state?.meet_id || !Number.isFinite(state.clock?.seconds) || !Number.isFinite(state.clock?.speed)
        || typeof state.clock?.running !== "boolean" || !Array.isArray(state.legs)
        || !Array.isArray(state.places) || !Array.isArray(state.clearances)) {
        throw new Problem(t("Hubben skickade ett ofullständigt trafikläge."), 502);
      }
      return state;
    } catch (error) {
      if (error instanceof Problem && error.status === 404) return null;
      throw error;
    }
  },
  clients: () => call<Client[]>(`${DRIFT}/clients`),
  connect: async () => {
    let run = "";
    const answer = await call<Joining>(`${DRIFT}/connect`, undefined, {}, (headers) => {
      run = headers.get("X-TrainMeet-Run") ?? "";
    });
    if (!/^[a-f0-9]{64}$/.test(run)) throw new Problem(t("Hubben kunde inte bekräfta körningen. Öppna Anslut igen."), 409);
    return { ...answer, run };
  },
  // A missing list is different from a confirmed Hub with only Provbanan.
  // Planering and Drift both use this response to offer versions.
  meets: async () => {
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 15000);
    try {
      const rows = await call<MeetSummary[]>("/api/planering/1/meets", undefined, {}, undefined, request.signal);
      if (!Array.isArray(rows) || rows.some(row => !validSummary(row))) {
        throw new Problem(t("Hubben skickade en ofullständig träfflista."), 502);
      }
      return rows;
    } finally {
      clearTimeout(timeout);
    }
  },
  start: async (choice: StartMeet) => {
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 15000);
    try {
      const event = await call<DriftEvent>(`${DRIFT}/start`, choice, {}, undefined, request.signal);
      if (!event?.kind) throw new Problem(t("Svaret på starten saknas."), 0);
      return event;
    } finally {
      window.clearTimeout(timeout);
    }
  },
  // Släpp in en person (H56, KONTO-19): six digits, once, for 15 minutes; never shown again.
  giveCode: (name: string, run?: string | null) =>
    call<OneTimeCode>(`${DRIFT}/codes`, name.trim() ? { name: name.trim() } : {}, runHeaders(run)),
  /** The codes given in the meet (KONTO-19): who, role, time and state, never the code. */
  givenCodes: (run?: string | null, signal?: AbortSignal) => call<GivenCode[]>(`${DRIFT}/codes`, undefined, runHeaders(run), undefined, signal),
  letIn: (run?: string | null, signal?: AbortSignal) => call<LetIn[]>(`${DRIFT}/let-in`, undefined, runHeaders(run), undefined, signal),
  takeAway: (person: string, run?: string | null) =>
    call<unknown>(`${DRIFT}/let-in/${encodeURIComponent(person)}/remove`, {}, runHeaders(run)),
};

/** Logga in med TrainMeet ID (#78): the hub sends the browser to ID and back to the page. */
export const idLoginAddress = (next: string, language: string = LANGUAGE) => `/api/hub/id/login?${new URLSearchParams({ next, lang: language })}`;

/** Koppla Pi:n genom inloggning och val av träff (F16): the Pi sends the browser to the cloud,
 * where the person logs in and chooses the meet, and back here. */
export const cloudLoginAddress = (address: string) => `/api/hub/cloud/login?${new URLSearchParams({ address })}`;

/** The QR code for Anslut: the hub draws it, with the meet's code in the box's address. */
export const connectPicture = (at: number, run: string) => `${DRIFT}/connect.svg?${at}&run=${encodeURIComponent(run)}`;
