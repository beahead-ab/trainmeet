// CAD's API with the types generated from the contracts (#89, contracts/cad.openapi.json ->
// contracts/cad.d.ts). Nothing here is typed by hand.
import type { components } from "../../../contracts/cad";
import { LANGUAGE, languageHeaders, t } from "./i18n";

type Schemas = components["schemas"];
export type CadVersion = Schemas["trainmeet.cad-1.version"];
export type Session = Schemas["trainmeet.cad-1.session"];
export type Account = Schemas["trainmeet.cad-1.account"];
export type ClubChoice = NonNullable<Session["clubs"]>[number];
export type AppKey = NonNullable<Session["apps"]>[number];
export type Problem = Schemas["trainmeet.cad-1.problem"];
export type ModuleShare = Schemas["trainmeet.cad-1.module-share"];
export type Library = Schemas["trainmeet.cad-1.library"];
export type ModuleList = Schemas["trainmeet.cad-1.module-list"];
export type ModuleBrief = ModuleList["modules"][number];
export type Module = Schemas["trainmeet.cad-1.module"];
export type NewModule = Schemas["trainmeet.cad-1.new-module"];
export type ModuleChange = Schemas["trainmeet.cad-1.module-change"];
export type ModuleEvent = Schemas["trainmeet.cad-1.module-event"];
export type VisibilityChange = Schemas["trainmeet.cad-1.visibility-change"];
export type ProfileList = Schemas["trainmeet.cad-1.profile-list"];
export type GableProfile = Schemas["trainmeet.cad-1.gable-profile"];
export type NewProfile = Schemas["trainmeet.cad-1.new-profile"];
export type Shape = Module["shape"];
export type Straight = Extract<Shape, { kind?: "straight" }>;
export type Curve = Extract<Shape, { kind?: "curve" }>;
export type Trapezoid = Extract<Shape, { kind?: "trapezoid" }>;
export type GableLabel = Module["gables"][number];
export type TrackGraph = Module["graph"];
export type GraphPiece = NonNullable<TrackGraph["pieces"]>[number];
export type Segment = GraphPiece["segments"][number];
export type Scale = Module["scale"];
export type Norm = NonNullable<GableProfile["norm"]>;
export type Visibility = Module["visibility"];
export type GraphNode = NonNullable<TrackGraph["nodes"]>[number];
export type GraphSwitch = NonNullable<TrackGraph["switches"]>[number];
export type GraphLabel = NonNullable<TrackGraph["labels"]>[number];
export type DrawingEdit = Schemas["trainmeet.cad-1.drawing-edit"];
export type EditOp = NonNullable<DrawingEdit["operations"]>[number];
export type DrawingView = Schemas["trainmeet.cad-1.drawing-view"];
export type DrawingState = DrawingView["drawing"];
export type CheckItem = Schemas["trainmeet.cad-1.check-item"];
export type CheckChoice = CheckItem["choices"][number];
export type SwitchInfo = NonNullable<DrawingView["switches"]>[number];
export type SwitchDesign = NonNullable<DrawingView["designs"]>[number];
export type SmoothingLevel = NonNullable<DrawingView["smoothing_levels"]>[number];
export type Smoothing = SmoothingLevel["level"];
export type Gable = DrawingView["gables"][number];
export type LockAsk = Schemas["trainmeet.cad-1.lock-ask"];
export type LockMeasures = LockAsk["lock"];
export type LockProposal = Schemas["trainmeet.cad-1.lock-proposal"];
export type LockPart = NonNullable<LockProposal["parts"]>[number];
export type LockRadii = LockProposal["radii"];
export type PhotoJob = Schemas["trainmeet.cad-1.photo-job"];
export type PhotoConsent = Schemas["trainmeet.cad-1.photo-consent"];
export type PhotoStart = Schemas["trainmeet.cad-1.photo-start"];
export type PhotoRead = Schemas["trainmeet.cad-1.photo-read"];
export type PhotoOrientation = Schemas["trainmeet.cad-1.photo-orientation"];
export type PhotoFrame = NonNullable<PhotoJob["frames"]>[number];
export type PhotoCorners = NonNullable<PhotoJob["corners"]>;
export type PhotoSettings = Schemas["trainmeet.cad-1.photo-settings"];
export type StorageUse = Schemas["trainmeet.cad-1.storage-use"];
export type PhotoQuestion = NonNullable<PhotoJob["questions"]>[number];
export type PhotoChoice = PhotoQuestion["choices"][number];
export type PhotoMeasure = NonNullable<PhotoJob["measures"]>[number];
export type PhotoFact = NonNullable<PhotoJob["facts"]>[number];
export type PhotoLayer = NonNullable<DrawingView["photo"]>;
export type ModulePhoto = NonNullable<Module["photo"]>;
/** CAD i mobilen (#90): the QR code, the phone's own session and its steps. */
export type MobileHandoff = Schemas["trainmeet.cad-1.mobile-handoff"];
export type MobileFlow = Schemas["trainmeet.cad-1.mobile-flow"];
export type MobileProgress = Schemas["trainmeet.cad-1.mobile-progress"];
export type MobileStep = MobileFlow["step"];

/** Import från AnyRail (#91): the file read in CAD, its proposals, and Skapa modulerna. */
export type AnyRailImport = Schemas["trainmeet.cad-1.anyrail-import"];
export type AnyRailMeasures = Schemas["trainmeet.cad-1.anyrail-measures"];
export type AnyRailSettings = Schemas["trainmeet.cad-1.anyrail-settings"];
export type AnyRailStart = Schemas["trainmeet.cad-1.anyrail-start"];
export type AnyRailStats = AnyRailImport["stats"];
export type AnyRailCreate = Schemas["trainmeet.cad-1.anyrail-create"];
export type AnyRailCreated = Schemas["trainmeet.cad-1.anyrail-created"];
export type AnyRailModule = NonNullable<AnyRailImport["modules"]>[number];
export type AnyRailSwitch = NonNullable<AnyRailImport["switches"]>[number];

export const API = "/api/cad/1";
export const SCALES: Scale[] = ["H0", "N", "0"];

/** An answer that is not OK: the problem CAD gave, with its status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem | null,
  ) {
    super(problem?.message ?? t("CAD svarade {status}.", { status }));
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: { Accept: "application/json", ...languageHeaders() } };
  if (body instanceof FormData) {
    // The browser writes the form's boundary itself.
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { ...init.headers, "Content-Type": "application/json" };
  }
  const response = await fetch(path, init);
  if (!response.ok) {
    let problem: Problem | null = null;
    try {
      const found = (await response.json()) as Partial<Problem>;
      if (found && typeof found.code === "string" && typeof found.message === "string") problem = found as Problem;
    } catch {
      problem = null;
    }
    throw new ApiError(response.status, problem);
  }
  return (await response.json()) as T;
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
const digest = async (data: ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", data));
const quote = (...parts: string[]) => digest(new TextEncoder().encode(parts.join("|")).buffer);
type Selection = Pick<PhotoRead, "ai" | "consent" | "kant1" | "gable_a" | "frame" | "corners">;

/** cad/photo_terms.py uses the same eight big-endian doubles for the corners. */
export async function readQuote(terms: string, job: string, ask: Selection) {
  const values = ask.corners.flat();
  const data = new DataView(new ArrayBuffer(values.length * 8));
  values.forEach((v, index) => data.setFloat64(index * 8, v || 0));
  return quote(terms, "read", job, String(ask.kant1), String(ask.gable_a ?? -1), String(ask.frame ?? -1), hex(data.buffer));
}

export const api = {
  version: () => call<CadVersion>("GET", "/api/version"),
  session: () => call<Session>("GET", `${API}/session`),
  logOut: () => call<Session>("DELETE", `${API}/session`),
  trialAccounts: () => call<Account[]>("GET", `${API}/trial/accounts`),
  trialLogIn: (account: string) => call<Session>("POST", `${API}/trial/login`, { account }),
  libraries: () => call<Library[]>("GET", `${API}/libraries`),
  modules: (library: string, scale: Scale, q = "") =>
    call<ModuleList>("GET", `${API}/modules?${new URLSearchParams({ library, scale, ...(q ? { q } : {}) })}`),
  module: (id: string, version?: number) =>
    call<Module>("GET", version ? `${API}/modules/${id}/versions/${version}` : `${API}/modules/${id}`),
  history: (id: string) => call<ModuleEvent[]>("GET", `${API}/modules/${id}/history`),
  create: (body: NewModule) => call<Module>("POST", `${API}/modules`, body),
  importFile: (file: File, dxf?: { name: string; scale: Scale }) => {
    const form = new FormData();
    form.append("file", file);
    const query = new URLSearchParams(dxf ? { kind: "dxf", ...dxf } : { kind: "trainmeet" });
    return call<Module>("POST", `${API}/module-files?${query}`, form);
  },
  save: (id: string, body: ModuleChange) => call<Module>("PUT", `${API}/modules/${id}`, body),
  approve: (id: string, version: number) => call<Module>("POST", `${API}/modules/${id}/approve`, { version }),
  visibility: (id: string, body: VisibilityChange) => call<Module>("PUT", `${API}/modules/${id}/visibility`, body),
  share: (id: string) => call<ModuleShare>("POST", `${API}/modules/${id}/share`),
  remove: (id: string) => call<{ id: string }>("DELETE", `${API}/modules/${id}`),
  profiles: (scale: Scale) => call<ProfileList>("GET", `${API}/profiles?scale=${encodeURIComponent(scale)}`),
  newProfile: (body: NewProfile) => call<GableProfile>("POST", `${API}/profiles`, body),
  drawing: (id: string, body: DrawingEdit) => call<DrawingView>("POST", `${API}/modules/${id}/drawing`, body),
  saveDrawing: (id: string, body: DrawingEdit) => call<Module>("POST", `${API}/modules/${id}/drawing/save`, body),
  approvePlan: (id: string, body: DrawingEdit) => call<Module>("POST", `${API}/modules/${id}/drawing/approve`, body),
  lock: (id: string, body: LockAsk) => call<LockProposal>("POST", `${API}/modules/${id}/drawing/lock`, body),
  photoConsent: (module?: string) => call<PhotoConsent>("GET", `${API}/photos/consent${module ? `?module=${encodeURIComponent(module)}` : ""}`),
  uploadPhotos: (start: PhotoStart, files: File[]) => call<PhotoJob>("POST", `${API}/photos`, photoForm(start, files)),
  photoJob: (job: string) => call<PhotoJob>("GET", `${API}/photos/${job}`),
  readPhoto: async (job: string, body: Selection, offer: PhotoConsent | null) => {
    const proof = body.ai && offer?.available ? await readQuote(offer.version, job, body) : null;
    return call<PhotoJob>("POST", `${API}/photos/${job}/read`, { ...body, quote: proof } satisfies PhotoRead);
  },
  orientPhoto: (job: string, body: PhotoOrientation) => call<PhotoJob>("POST", `${API}/photos/${job}/orientation`, body),
  answerPhoto: (job: string, key: string, answer: string) =>
    call<PhotoJob>("POST", `${API}/photos/${job}/answers`, { answers: [{ key, answer }] }),
  closeup: async (job: string, key: string, file: File, offer: PhotoConsent) => {
    const proof = await quote(offer.version, "closeup", job, key, await digest(await file.arrayBuffer()));
    return call<PhotoJob>("POST", `${API}/photos/${job}/questions/${encodeURIComponent(key)}/closeup`, photoForm({ consent: true, quote: proof }, [file]));
  },
  recompute: (job: string) => call<PhotoJob>("POST", `${API}/photos/${job}/recompute`),
  photoSettings: (id: string, body: PhotoSettings) => call<Module>("PUT", `${API}/modules/${id}/photo`, body),
  storage: () => call<StorageUse>("GET", `${API}/storage`),
  // CAD i mobilen (#90): the computer's QR code, and the phone's own session from it.
  mobileHandoff: (module?: string | null) => call<MobileHandoff>("POST", `${API}/mobile/handoffs`, { module: module ?? null }),
  mobileStatus: (id: string) => call<MobileHandoff>("GET", `${API}/mobile/handoffs/${id}`),
  mobileCancel: (id: string) => call<MobileHandoff>("DELETE", `${API}/mobile/handoffs/${id}`),
  mobileExchange: (code: string) => call<MobileFlow>("POST", `${API}/mobile/exchange`, { code }),
  mobileFlow: () => call<MobileFlow>("GET", `${API}/mobile/flow`),
  mobileProgress: (body: MobileProgress) => call<MobileFlow>("PUT", `${API}/mobile/flow`, body),
  mobileEnd: () => call<MobileFlow>("DELETE", `${API}/mobile/flow`),
  // Import från AnyRail (#91): the file stays in CAD.
  anyrailUpload: (file: File, start: AnyRailStart) => call<AnyRailImport>("POST", `${API}/anyrail`, anyrailForm(file, start)),
  anyrailRead: (id: string) => call<AnyRailImport>("GET", `${API}/anyrail/${id}`),
  anyrailSettings: (id: string, body: AnyRailSettings) => call<AnyRailImport>("PUT", `${API}/anyrail/${id}`, body),
  anyrailCreate: (id: string, body: AnyRailCreate) => call<AnyRailCreated>("POST", `${API}/anyrail/${id}/create`, body),
};

/** The AnyRail upload's form: its data and the file. */
export function anyrailForm(file: File, start: AnyRailStart): FormData {
  const form = new FormData();
  form.append("data", new Blob([JSON.stringify({ ...start, name: start.name ?? file.name })], { type: "application/json" }));
  form.append("file", file, file.name);
  return form;
}

/** A photo form: the JSON in the part data and the photos in the parts images. */
export function photoForm(data: unknown, files: File[]): FormData {
  const form = new FormData();
  form.append("data", new Blob([JSON.stringify(data)], { type: "application/json" }));
  for (const file of files) form.append("images", file, file.name);
  return form;
}

/** TrainMeet ID's login, back to the page one came from. */
export function idLoginHref(next: string): string {
  return `${API}/id/login?${new URLSearchParams({ next, lang: LANGUAGE })}`;
}
