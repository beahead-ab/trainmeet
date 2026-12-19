// Förarnas API (trainmeet.driver/1, contracts/driver.py), with the types generated from the
// contracts: nothing here is typed by hand. The phone's key is the HttpOnly cookie the join
// sets, limited to /api/drift/1/drivers; the app never sees it after the join and never writes
// it anywhere. Lokföraren owns nothing (LOK-06): Drift says, the app shows.
import { WEEK } from "@trainmeet/hubben";
import type { DayPlan } from "./tjanst";
import type { components } from "../../../contracts/types";

type Schemas = components["schemas"];
// Received with the response, independent of the driver's event sequence number.
type Plan = { planRevision?: string; assignment?: string };
export type DriverMe = Schemas["trainmeet.driver-1.me"] & Plan;
export type Driver = Schemas["trainmeet.driver-1.me.Driver"];
export type ServiceOffer = Schemas["trainmeet.driver-1.services.ServiceOffer"];
export type ServiceList = Schemas["trainmeet.driver-1.services"] & Plan;
export type Start = Schemas["trainmeet.driver-1.me.Start"];
export type CheckedIn = Schemas["trainmeet.driver-1.me.CheckedIn"];
export type Korplan = Schemas["trainmeet.driver-1.korplan"] & Plan;
export type KorplanRow = Schemas["trainmeet.driver-1.korplan.KorplanRow"];
export type TrainPosition = Schemas["trainmeet.driver-1.train-position"];
export type Clock = Schemas["trainmeet.driver-1.clock.Clock"];
export type DriverClock = Schemas["trainmeet.driver-1.clock"];
export type Presence = Schemas["trainmeet.driver-1.presence"];
export type Wait = Schemas["trainmeet.driver-1.wait"];
export type Instructions = Schemas["trainmeet.driver-1.instructions"] & Plan;
export type DriverMessage = Schemas["trainmeet.driver-1.message"];
export type Session = Schemas["trainmeet.driver-1.session"];
type DriverJoin = Schemas["trainmeet.driver-1.join"];
export type Join = Omit<DriverJoin, "profile_key"> & Partial<Pick<DriverJoin, "profile_key">>;
export type MyCard = Schemas["trainmeet.driver-1.id-profile"];
/** Fields left out are not changed (contracts/driver.py DriverProfile). */
export type Profile = Partial<Schemas["trainmeet.driver-1.profile"]>;
export type ServiceRef = Schemas["trainmeet.drift-1.service"];
export type Level = Driver["level"];
export type DriverState = NonNullable<Driver["state"]>;
export type MessageKind = Schemas["trainmeet.driver-1.message-send"]["kind"];
export type ClaimedBy = NonNullable<DriverMe["claimed_by"]>;
export type Now = Schemas["trainmeet.drift-1.now"];
export type HubInfo = Schemas["trainmeet.hub-1.info"];
/** Efter pappret (LOK-13, LOK-29, LOK-33): the price before reading, and the paper as read. */
export type PaperPrice = Schemas["trainmeet.driver-1.paper-price"];
export type PaperComparison = Schemas["trainmeet.driver-1.paper-comparison"] & Plan;
export type PaperService = Schemas["trainmeet.driver-1.me.PaperService"];
export type PaperRow = Schemas["trainmeet.driver-1.me.PaperRow"];
export type PaperEnd = Schemas["trainmeet.driver-1.me.PaperEnd"];
export type PaperStatus = Schemas["trainmeet.driver-1.me.PaperStatus"];
export type PaperPayer = Schemas["trainmeet.driver-1.me.PaperPayer"];

export const DRIVERS = "/api/drift/1/drivers";
export const LEVELS: Level[] = ["easy", "medium", "experienced"];
export const MESSAGE_KINDS: MessageKind[] = ["delayed", "stopped_on_line", "needs_help", "engine_trouble"];
/** The reminders before the start, in game minutes (contracts/driver.py REMINDERS, LOK-41). */
export const REMINDERS = [20, 10] as const;
/** How long Ändrat stays, in game minutes (contracts/driver.py CHANGED_MINUTES, LOK-41). */
export const CHANGED_MINUTES = 10;
/** The most pages of a duty photographed at a time (contracts/driver.py PAPER_PAGES, LOK-29). */
export const PAPER_PAGES = 4;
/** A place on the paper the meet does not have: its name stands as it was read
 * (contracts/driver.py UNKNOWN_PLACE). */
export const UNKNOWN_PLACE = "okand";

/** What the hub said no to, in its own words and with its reason, or that it could not be
 * reached (status 0). */
export class Problem extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null = null,
  ) {
    super(message);
  }
}

type Send = { body?: unknown; raw?: Blob; form?: FormData; signal?: AbortSignal; assignment?: string; terms?: string | null };

/** One call to the hub: GET without a body, POST with JSON, a picture's bytes or a form. A form
 * gets its Content-Type with the boundary from the browser. */
export async function call<T>(path: string, send: Send = {}, onHeaders?: (headers: Headers) => void): Promise<T> {
  const posting = send.body !== undefined || send.raw !== undefined || send.form !== undefined;
  const headers: Record<string, string> = {};
  if (send.assignment) headers["X-TrainMeet-Assignment"] = send.assignment;
  if (send.terms) headers["X-TrainMeet-Paper-Terms"] = send.terms;
  if (send.body !== undefined) headers["Content-Type"] = "application/json";
  if (send.raw !== undefined) headers["Content-Type"] = send.raw.type || "application/octet-stream";
  const response = await fetch(path, {
    method: posting ? "POST" : "GET",
    headers,
    body: send.form ?? send.raw ?? (send.body !== undefined ? JSON.stringify(send.body) : undefined),
    credentials: "same-origin",
    cache: "no-store",
    signal: send.signal,
  }).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return null;
  });
  if (!response) throw new Problem("", 0);
  if (response.status === 204) return undefined as T;
  const answer: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const said = (answer as { detail?: unknown } | null)?.detail;
    throw new Problem(typeof said === "string" ? said : "", response.status, response.headers.get("X-Reason"));
  }
  onHeaders?.(response.headers);
  return answer as T;
}

async function versioned<T extends object>(path: string, send?: Send): Promise<T & Plan> {
  const marks: Plan = {};
  const result = await call<T>(path, send, headers => {
    const revision = headers.get("X-TrainMeet-Revision");
    const assignment = headers.get("X-TrainMeet-Assignment");
    if (revision) marks.planRevision = revision;
    if (assignment) marks.assignment = assignment;
  });
  return { ...result, ...marks };
}

const json = (body: unknown, assignment?: string) => ({ body, assignment });

// A response may stop after the headers. An empty result is not the driver's
// profile and cannot confirm whether a station icon is visible (LF28).
async function driverProfile(send?: Send): Promise<DriverMe> {
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 15_000);
  try {
    const me = await versioned<DriverMe>(`${DRIVERS}/me`, { ...send, signal: request.signal });
    if (typeof me.driver?.id !== "string" || !me.driver.id.trim() ||
        !Number.isSafeInteger(me.revision) || me.revision < 0 ||
        !Number.isFinite(me.clock?.seconds) || !me.settings ||
        (me.service && !me.service.service) ||
        (me.show_on_map !== undefined && typeof me.show_on_map !== "boolean")) {
      throw new Problem("", 502);
    }
    return me;
  } catch (error) {
    if (request.signal.aborted) throw new Problem("", 0);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const api = {
  join: (join: Join) => call<Session>(`${DRIVERS}/join`, json(join)),
  myCard: () => call<MyCard>(`${DRIVERS}/id-profile`),
  keepCard: (change: Schemas["trainmeet.driver-1.keep-profile"]) => call<MyCard>(`${DRIVERS}/id-profile`, json(change)),
  me: () => driverProfile(),
  profile: (profile: Profile, assignment?: string) => driverProfile(json(profile, assignment)),
  photo: (picture: Blob) => versioned<DriverMe>(`${DRIVERS}/me/photo`, { raw: picture }),
  removePhoto: () => versioned<DriverMe>(`${DRIVERS}/me/photo/remove`, json({})),
  services: (query = "", signal?: AbortSignal) => versioned<ServiceList>(`${DRIVERS}/services${query.trim() ? `?${new URLSearchParams({ q: query.trim() })}` : ""}`, { signal }),
  claim: (service: ServiceRef, assignment?: string) => versioned<DriverMe>(`${DRIVERS}/claim`, json(service, assignment)),
  release: (assignment?: string) => versioned<DriverMe>(`${DRIVERS}/release`, json({}, assignment)),
  korplan: () => versioned<Korplan>(`${DRIVERS}/korplan`),
  checkIn: (place: string, track: string | null, assignment?: string) => versioned<DriverMe>(`${DRIVERS}/checkin`, json({ place, track }, assignment)),
  framme: (callId: string, context?: string) => versioned<DriverMe>(`${DRIVERS}/framme`, json({ call: callId, context })),
  send: (kind: MessageKind, assignment?: string) => call<DriverMessage>(`${DRIVERS}/messages`, json({ kind }, assignment)),
  clock: () => call<DriverClock>(`${DRIVERS}/clock`),
  trains: () => call<TrainPosition[]>(`${DRIVERS}/trains`),
  list: async (signal?: AbortSignal) => {
    const marks: { planRevision: string | null; revision: string | null } = { planRevision: null, revision: null };
    const drivers = await call<Presence[]>(`${DRIVERS}/list`, { signal }, headers => {
      marks.planRevision = headers.get("X-TrainMeet-Revision");
      marks.revision = headers.get("X-TrainMeet-Driver-Revision");
    });
    return { drivers, ...marks };
  },
  wait: (after: number, signal?: AbortSignal) => call<Wait>(`${DRIVERS}/wait?after=${after}`, { signal }),
  instructions: (signal?: AbortSignal) => versioned<Instructions>(`${DRIVERS}/instructions`, { signal }),
  /** The package Drift goes by, open to anyone as Nu is (H72): the line for Topologi (LOK-28). */
  package: async (expected?: string, signal?: AbortSignal): Promise<DayPlan> => {
    let trafficDay: DayPlan["trafficDay"];
    const pkg = await call<Schemas["trainmeet.meet-1"]>("/api/drift/1/package", { signal }, headers => {
      // Some old hubs only marked /package. Without a marked service we
      // cannot check its plan and must fetch the line on every opening.
      if (expected && headers.get("X-TrainMeet-Revision") !== expected) throw new Problem("", 409);
      trafficDay = WEEK.find(day => day === headers.get("X-TrainMeet-Traffic-Day"));
    });
    return { ...pkg, trafficDay };
  },
  leave: (assignment?: string) => call<void>(`${DRIVERS}/leave`, json({}, assignment)),
  /** The price before anything is read (LOK-33, TOKEN-14), and whether it can be read now. */
  paperPrice: (pages: number) => call<PaperPrice>(`${DRIVERS}/paper/price?pages=${pages}`),
  /** Kör efter pappret (LOK-29): the photos as a form, each part named pages, with the price the
   * driver was shown; a higher one is not paid without asking again. */
  readPaper: (pages: Blob[], price: number, terms?: string | null) => {
    const form = new FormData();
    pages.forEach((page, index) => form.append("pages", page, `sida${index + 1}.${extensionOf(page)}`));
    return call<PaperService>(`${DRIVERS}/paper?price=${price}`, { form, terms });
  },
  compareFront: (page: Blob, price: number, terms: string) => {
    const form = new FormData();
    form.append("pages", page, `sida1.${extensionOf(page)}`);
    return versioned<PaperComparison>(`${DRIVERS}/paper/front?price=${price}`, { form, terms });
  },
  /** Nu is open to everyone and holds no names (B13): the meet's name and its places. */
  now: () => call<Now>("/api/drift/1/now"),
  hub: () => call<HubInfo>("/api/hub"),
  logout: () => call<Schemas["trainmeet.hub-1.logged-out"]>("/api/hub/logout", json({})),
};

/** TrainMeet ID through the hub's own login, back to Lokföraren (LOK-16). */
export const idLoginAddress = (next: string, language: string) => `/api/hub/id/login?${new URLSearchParams({ next, lang: language })}`;

export const refKey = (ref: ServiceRef) => `${ref.kind}:${ref.id}`;

const extensionOf = (picture: Blob) => (picture.type === "image/png" ? "png" : picture.type === "image/webp" ? "webp" : "jpg");

/** The lists the hub always sends, though the contract gives them defaults. */
export const rowsOf = (korplan: Korplan | null | undefined): KorplanRow[] => korplan?.rows ?? [];
export const trainsOf = (offer: ServiceOffer | null | undefined): string[] => offer?.trains ?? [];
export const candidatesOf = (paper: PaperService | null | undefined): ServiceOffer[] => paper?.candidates ?? [];
export const photosOf = (paper: PaperService | null | undefined): string[] => paper?.photos ?? [];
