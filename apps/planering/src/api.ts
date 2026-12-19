// Planeringens API (PLAN-37), with the types generated from the contracts
// (contracts/planning.py). Everyone may look; what changes something needs the login.
import { call, Problem, type MeetSummary } from "@trainmeet/hubben";
import type { components } from "../../../contracts/types";

type Schemas = components["schemas"];
export type { MeetSummary };
export type Draft = Schemas["trainmeet.planning-1.draft"];
export type NewMeet = Schemas["trainmeet.planning-1.new-meet"];
export type IdMeetChoice = Schemas["trainmeet.planning-1.id-meet-choice"];
export type Check = Schemas["trainmeet.planning-1.check"];
export type Finding = Schemas["trainmeet.planning-1.check.Finding"];
export type Version = Schemas["trainmeet.planning-1.published-version"];
export type VersionComparison = Schemas["trainmeet.planning-1.version-comparison"];
export type ImportPreview = Schemas["trainmeet.planning-1.import-preview"];
export type AiPages = Schemas["trainmeet.planning-1.ai-pages"] & {
  quote?: string;
  format?: "lists" | "picture" | "graph";
  pageCount?: number;
  rewrite?: number[];
  expired?: number[];
};
export type Changes = Schemas["trainmeet.planning-1.changes"];
export type AddSections = Schemas["trainmeet.planning-1.add-sections"];
export type InstructionLanguage = Schemas["trainmeet.planning-1.changes.Language"];
export type TrackPicture = Schemas["trainmeet.planning-1.track-picture"];
export type Answer = Schemas["trainmeet.planning-1.answer"];
export type Proposal = Schemas["trainmeet.planning-1.proposal"];
export type StationProposal = Schemas["trainmeet.planning-1.station-proposal"];
export type DoubleTrackAnswer = Schemas["trainmeet.planning-1.double-track-answer"];
/** Anläggning från CAD (CAD-11): the planner's assemblies in TrainMeet CAD, or why not. */
export type CadAssemblies = Schemas["trainmeet.planning-1.cad-assemblies"];
export type CadChoice = NonNullable<CadAssemblies["assemblies"]>[number];
export type SectionLength = NonNullable<Draft["lengths"]>[number];
export type LinkCode = Schemas["trainmeet.sync-1.link-code"];
export type Follower = Schemas["trainmeet.sync-1.follower"];
export type Home = Schemas["trainmeet.sync-1.home"];
export type LinkAttempt = Schemas["trainmeet.sync-1.link-attempt"];
export type LinkChosen = Schemas["trainmeet.sync-1.link-chosen"];
/** Förarna (PLAN-40, LOK-33): who pays when a driver's photos of a missing duty are read. */
export type PaperReadingSettings = Schemas["trainmeet.driver-1.paper-reading"];
export type PaperReadingPayer = PaperReadingSettings["payer"];
export type DoubleTrackQuestion = NonNullable<Check["double_track"]>[number];
export type Deviation = NonNullable<Check["deviations"]>[number];
/** Egna urtavlor (F13): a file checked before it is saved, and the rights stamp. */
export type ClockCheck = Schemas["trainmeet.planning-1.clock-check"];
export type ClockPackSeen = NonNullable<ClockCheck["packs"]>[number];
export type ClockStamps = Schemas["trainmeet.planning-1.clock-stamps"];
export type ClockStamp = NonNullable<ClockStamps["faces"]>[number];

async function fileCall<T>(url: string, file: File | null, failed: string): Promise<T> {
  const response = await fetch(url, { method: "POST", body: file, credentials: "same-origin" }).catch(() => null);
  if (!response) throw new Problem("Kontakten med Hubben bröts. Försök igen.", 0);
  const answer: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const said = (answer as { detail?: unknown } | null)?.detail;
    throw new Problem(typeof said === "string" ? said : failed, response.status);
  }
  return answer as T;
}

function hasIdentity(meet: { id: string; name: string }) {
  return typeof meet?.id === "string" && !!meet.id.trim() && typeof meet.name === "string" && !!meet.name.trim();
}

// A response can end after the HTTP headers, even with status 200 or 201.
// Do not replace an open plan or confirm a write without its actual result.
async function checkedDraft(id: string | null, answer: Promise<Draft>): Promise<Draft> {
  const draft = await answer;
  if (!hasIdentity(draft?.meet) || (id !== null && draft.meet.id !== id) ||
    !Number.isSafeInteger(draft.revision) || (draft.revision ?? -1) < 0) {
    throw new Problem("Hubben skickade ett ofullständigt utkast. Läs in det igen innan du gör fler ändringar.", 502);
  }
  return draft;
}

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isVersion(id: string, version: Version): boolean {
  return version?.meet === id && Number.isSafeInteger(version.number) && version.number > 0 &&
    isTimestamp(version.published) && (version.withdrawn == null || isTimestamp(version.withdrawn)) &&
    typeof version.checksum === "string" && /^[0-9a-f]{64}$/.test(version.checksum);
}

async function confirmedVersion(id: string, answer: Promise<Version>, withdrawal?: number): Promise<Version> {
  const version = await answer;
  if (!isVersion(id, version) || (withdrawal === undefined
    ? version.withdrawn != null
    : version.number !== withdrawal || !version.withdrawn)) {
    throw new Problem("Svaret från Hubben var ofullständigt. Kontrollera historiken i Versioner.", 502);
  }
  return version;
}

function named(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function comparison(answer: ImportPreview, fromCad = false): ImportPreview {
  const { source, report, review, cad } = answer ?? {};
  // Older hubs have no review. We can still show the report read-only.
  if (!named(source?.id) || !named(source.kind) || report?.source !== source.id ||
    !count(report.level) || report.level < 1 || report.level > 4 || typeof answer.first !== "boolean" ||
    (review != null && (!count(review.revision) || !named(review.fingerprint) || !/^[0-9a-f]{64}$/.test(review.fingerprint))) ||
    (fromCad && (source.kind !== "cad_assembly" || !cad || !named(cad.name) || !count(cad.revision) ||
      !cad.revision || !Array.isArray(cad.modules)))) {
    throw new Problem("Hubben skickade en ofullständig jämförelse. Läs in underlaget igen.", 502);
  }
  return answer;
}

// A quote and its headers go together. In particular, saved counts distinct
// pages, while rewrite and expired refer to page numbers in the original PDF.
function transcription(answer: AiPages, headers: Headers, format: AiPages["format"], rewrite?: number[]): AiPages {
  const quote = headers.get("X-TrainMeet-Quote");
  if (!quote || headers.get("X-TrainMeet-Quote-For") !== format) {
    throw new Problem("Hubben behöver uppdateras för att kunna bekräfta priset. Ingen avskrift beställdes.", 409);
  }
  const pageCount = headers.has("X-TrainMeet-Page-Count") ? Number(headers.get("X-TrainMeet-Page-Count")) : undefined;
  const expired = headers.get("X-TrainMeet-Expired")?.split(",").map(Number);
  const { filename, pages, saved, model, trainmeet_ai: offer } = answer ?? {};
  const limit = 40; // integrationer.scanned.MAX_PAGES
  if (!named(filename) || !count(pages) || pages < 1 || pages > limit || !count(saved) || saved > pages ||
    (pageCount !== undefined && (!count(pageCount) || pageCount < pages || pageCount > limit)) ||
    expired?.some(page => !count(page) || page < 1 || page > (pageCount ?? pages)) ||
    (model != null && !named(model)) ||
    (offer != null && (!count(offer.price) || !count(offer.available) || !named(offer.payer) ||
      !named(offer.where) || (offer.own_ai != null && !named(offer.own_ai))))) {
    throw new Problem("Prisbeskedet är ofullständigt. Kontrollera villkoren igen innan du väljer avskrift.", 502);
  }
  return { ...answer, format, quote, pageCount, expired, rewrite };
}

const MEETS = "/api/planering/1/meets";
const meet = (id: string) => `${MEETS}/${encodeURIComponent(id)}`;
export const originalUrl = (id: string, duty: string) => `${meet(id)}/duties/${encodeURIComponent(duty)}/original.pdf`;

export const planning = {
  original: (id: string, duty: string, revision: number, file: File | null) =>
    checkedDraft(id, fileCall<Draft>(`${originalUrl(id, duty)}?revision=${revision}${file ? "" : "&remove=true"}`, file, "Originalet kunde inte sparas.")),
  meets: async () => {
    const rows = await call<MeetSummary[]>(MEETS);
    if (!Array.isArray(rows) || rows.some(row => !hasIdentity(row?.meet) ||
      (row.versions !== undefined && (!Array.isArray(row.versions) ||
        row.versions.some(v => !Number.isSafeInteger(v?.number) || typeof v?.published !== "string"))))) {
      throw new Problem("Hubben skickade en ofullständig träfflista.", 502);
    }
    return rows;
  },
  create: (fresh: NewMeet) => checkedDraft(null, call<Draft>(MEETS, fresh)),
  /** Ny träff for someone logged in with TrainMeet ID: the meets in ID they plan (ID10). */
  idMeets: async () => {
    const choices = await call<IdMeetChoice[]>("/api/planering/1/id-meets");
    if (!Array.isArray(choices) || choices.some(choice => !hasIdentity(choice) ||
      typeof choice.club_name !== "string" || typeof choice.starts_on !== "string" || typeof choice.ends_on !== "string" ||
      (choice.hub_meet !== null && (typeof choice.hub_meet !== "string" || !choice.hub_meet)))) {
      throw new Problem("Hubben skickade en ofullständig lista över träffarna i ID.", 502);
    }
    return choices;
  },
  draft: (id: string, signal?: AbortSignal) => checkedDraft(id, call<Draft>(meet(id), undefined, {}, undefined, signal)),
  check: (id: string) => call<Check>(`${meet(id)}/check`),
  picture: (id: string) => call<TrackPicture>(`${meet(id)}/picture`),
  versions: async (id: string, signal?: AbortSignal, report = false) => {
    const listed = await call<Version[]>(`${meet(id)}/versions${report ? "?report=true" : ""}`, undefined, {}, undefined, signal);
    if (!Array.isArray(listed) || !listed.every(version => isVersion(id, version))) {
      throw new Problem("Hubben skickade en ofullständig versionslista.", 502);
    }
    return listed;
  },
  comparison: (id: string, version: number, signal: AbortSignal) => call<VersionComparison>(`${meet(id)}/versions/${version}/comparison`, undefined, {}, undefined, signal),
  publish: (id: string, revision: number, note?: string) => confirmedVersion(id, call<Version>(`${meet(id)}/versions`, { revision, change_note: note?.trim() || undefined })),
  doubleTrack: (id: string, section: string, answer: DoubleTrackAnswer) => checkedDraft(id, call<Draft>(`${meet(id)}/double-track/${encodeURIComponent(section)}`, answer)),
  letStand: (id: string, deviation: Deviation, revision: number) => checkedDraft(id, call<Draft>(`${meet(id)}/deviations/${encodeURIComponent(deviation.id)}/let-stand`, { revision, fingerprint: deviation.fingerprint })),
  takeBack: (id: string, deviation: Deviation, revision: number) => checkedDraft(id, call<Draft>(`${meet(id)}/deviations/${encodeURIComponent(deviation.id)}/take-back`, { revision, fingerprint: deviation.fingerprint })),
  withdraw: (id: string, number: number) => confirmedVersion(id, call<Version>(`${meet(id)}/versions/${number}/withdraw`, {}), number),
  // Koppla en Pi (SYNK-02): a code for the meet, and the Pis that follow it.
  linkCode: (id: string) => call<LinkCode>(`/api/sync/1/meets/${encodeURIComponent(id)}/code`, {}),
  followers: (id: string) => call<Follower[]>(`/api/sync/1/meets/${encodeURIComponent(id)}/followers`),
  revoke: (id: string, hub: string) => call<unknown>(`/api/sync/1/meets/${encodeURIComponent(id)}/followers/${encodeURIComponent(hub)}/revoke`, {}),
  // Koppla Pi:n genom inloggning och val av träff (F16): the Pi that asks, in this browser's
  // cookie, and the meet chosen for it. The answer says where the browser goes back to the Pi.
  linkAttempt: () => call<LinkAttempt>("/api/sync/1/link/attempt"),
  chooseForPi: (meet: string) => call<LinkChosen>("/api/sync/1/link/attempt", { meet }),
  // Träffens hem (H35): where the meet is planned, and taking it back from a silent Pi.
  home: (id: string) => call<Home>(`/api/sync/1/meets/${encodeURIComponent(id)}/home`),
  reclaim: (id: string) => call<Home>(`/api/sync/1/meets/${encodeURIComponent(id)}/home/reclaim`, {}),
  addSections: (id: string, given: AddSections, signal?: AbortSignal) =>
    checkedDraft(id, call<Draft>(`${meet(id)}/sections`, given, {}, undefined, signal)),
  change: (id: string, changes: Changes) => checkedDraft(id, call<Draft>(`${meet(id)}/changes`, changes)),
  /** Förarna (LOK-33): the meet's tokens or the driver's own, for reading a missing duty. */
  paperReading: (id: string) => call<PaperReadingSettings>(`${meet(id)}/paper-reading`),
  choosePaperReading: (id: string, payer: PaperReadingPayer) => call<PaperReadingSettings>(`${meet(id)}/paper-reading`, { payer }),
  /** Egna urtavlor (F13): what the file holds, without saving it. */
  checkClock: async (id: string, file: File): Promise<ClockCheck> => fileCall<ClockCheck>(`${meet(id)}/clock-faces/check?name=${encodeURIComponent(file.name)}`, file, "Klockpaketet gick inte att läsa."),
  /** The approved faces, with the right to use them confirmed. */
  uploadClock: async (id: string, file: File, approved: string[], review: ClockCheck): Promise<Draft> => {
    const query = approved.map((face) => `approved=${encodeURIComponent(face)}`).join("&");
    return checkedDraft(id, fileCall<Draft>(`${meet(id)}/clock-faces?name=${encodeURIComponent(file.name)}&revision=${review.revision}&fingerprint=${encodeURIComponent(review.fingerprint)}&rights=true&${query}`, file, "Klockpaketet gick inte att lägga in."));
  },
  clockFaces: (id: string) => call<ClockStamps>(`${meet(id)}/clock-faces`),
  previewClock: (id: string, face: string, revision: number, signal: AbortSignal) =>
    call<ClockPackSeen>(`${meet(id)}/clock-faces/${encodeURIComponent(face)}/preview?revision=${revision}`, undefined, {}, undefined, signal),
  removeClock: (id: string, face: string, revision: number) => checkedDraft(id, call<Draft>(`${meet(id)}/clock-faces/remove`, { face, revision })),
  clockStyle: (id: string, style: string, revision: number) => checkedDraft(id, call<Draft>(`${meet(id)}/clock-style`, { style, revision })),
  /** Förarna (PLAN-40): the general instructions as PDF, its bytes in the body. */
  instructionsPdf: (id: string, revision: number, file: File) =>
    checkedDraft(id, fileCall<Draft>(`${meet(id)}/instructions.pdf?name=${encodeURIComponent(file.name)}&revision=${revision}`, file, "PDF:en gick inte att lägga in.")),
  answer: (id: string, given: Answer) => checkedDraft(id, call<Draft>(`${meet(id)}/answers`, given)),
  stationProposals: (id: string) => call<StationProposal[]>(`${meet(id)}/station-proposals`),
  takeStation: (id: string, proposal: string, revision: number) =>
    checkedDraft(id, call<Draft>(`${meet(id)}/station-proposals/${encodeURIComponent(proposal)}/take`, { revision })),
  rejectStation: (id: string, proposal: string, revision: number) =>
    call<StationProposal>(`${meet(id)}/station-proposals/${encodeURIComponent(proposal)}/reject`, { revision }),
  proposals: (id: string) => call<Proposal[]>(`${meet(id)}/proposals`),
  take: (id: string, proposal: string, revision: number) => checkedDraft(id, call<Draft>(`${meet(id)}/proposals/${encodeURIComponent(proposal)}/take`, { revision })),
  reject: (id: string, proposal: string, revision: number) => call<Proposal>(`${meet(id)}/proposals/${encodeURIComponent(proposal)}/reject`, { revision }),
  apply: (id: string, source: string, review: ImportPreview["review"]) =>
    checkedDraft(id, call<Draft>(`${meet(id)}/sources/${encodeURIComponent(source)}/apply`, review)),
  /** Anläggning från CAD (CAD-11): the planner's assemblies, and one read as a source. */
  cadAssemblies: (id: string) => call<CadAssemblies>(`${meet(id)}/cad`),
  readCad: async (id: string, assembly: string) =>
    comparison(await call<ImportPreview>(`${meet(id)}/cad/${encodeURIComponent(assembly)}`, {}), true),
  /** The source file as it came, for the administrator. */
  sourceFile: (id: string, source: string) => `${meet(id)}/sources/${encodeURIComponent(source)}`,
  /** Lägg till underlag: the file's own bytes, its name in the address; nothing is put in yet. */
  /** The file read and what it would change; or, for a scanned file, the pages its own AI has
   * to write down first (202). Sent again with transcribe, the AI writes them down. */
  read: async (id: string, file: File, transcribe?: "lists" | "picture" | "graph", ai: "own" | "trainmeet" = "own", quoteFor?: AiPages["format"], quote?: string, rewrite?: number[]): Promise<{ preview: ImportPreview } | { pages: AiPages }> => {
    const asked = transcribe ? `&transcribe=${transcribe}&ai=${ai}` : quoteFor ? `&quote_for=${quoteFor}` : "";
    const again = (rewrite ?? []).map(n => "&rewrite=" + n).join("");
    const response = await fetch(`${meet(id)}/sources?name=${encodeURIComponent(file.name)}${asked}${again}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...(quote ? { "X-TrainMeet-Quote": quote } : {}) },
      body: file,
      credentials: "same-origin",
    }).catch(() => null);
    if (!response) throw new Problem("Kontakten med Hubben bröts. Försök igen.", 0);
    const answer: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const said = (answer as { detail?: unknown } | null)?.detail;
      throw new Problem(typeof said === "string" ? said : "Filen gick inte att läsa.", response.status);
    }
    if (response.status === 202) {
      const format = transcribe ?? quoteFor ?? "lists";
      return { pages: transcription(answer as AiPages, response.headers, format, rewrite) };
    }
    return { preview: comparison(answer as ImportPreview) };
  },
};

// A failed precondition rejects the write. A lost reply or a server error
// can arrive after the Hub committed it. In both cases only read the plan.
export async function reviewWrite(error: unknown, meet: string) {
  if (!(error instanceof Problem) || (error.status !== 412 && error.status !== 0 && error.status < 500)) return null;
  const fresh = await planning.draft(meet).catch(() => null);
  return { fresh, uncertain: error.status !== 412 };
}

// PLAN-38, H81. Refresh for review, never resubmit a decision against an unseen revision.
export async function reviewConflict(error: unknown, meet: string, show: (fresh: Draft) => void): Promise<unknown> {
  if (error instanceof Problem && error.status === 412) {
    try {
      show(await planning.draft(meet));
    } catch {
      return new Problem("Utkastet har ändrats. Det gick inte att läsa in det nya underlaget. Ladda om sidan.", 412);
    }
  }
  return error;
}
