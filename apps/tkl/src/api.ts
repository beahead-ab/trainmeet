// TKL's own API (contracts/tkl.py), with the types generated from the contracts. Nothing here is
// typed by hand. The session is an HttpOnly cookie the page never sees, and the key from the
// approval stays in TKL's server (H31).
import type { components } from "../../../contracts/tkl";
import { languageHeaders, t } from "./i18n";

type Schemas = components["schemas"];
export type State = Schemas["trainmeet.tkl-1.state"];
export type Program = Schemas["trainmeet.tkl-1.program"];
export type SetUp = Schemas["trainmeet.tkl-1.setup"];
export type Studio = Schemas["trainmeet.tkl-1.studio"];
export type Outside = Schemas["trainmeet.station-outside-1"];
export type Track = Schemas["trainmeet.station-outside-1.StationTrack"];
export type Exit = Schemas["trainmeet.station-outside-1.Exit"];
export type FoundHub = Schemas["trainmeet.tkl-1.found-hub"];
export type Connection = Schemas["trainmeet.tkl-1.connection"];
export type IdState = Schemas["trainmeet.tkl-1.id-state"];
// TKL i molnet (#88, TKL5): the account, Dina stationer and the meets the account may join.
export type Account = Schemas["trainmeet.tkl-1.state.TklAccount"];
export type CloudStations = Schemas["trainmeet.tkl-1.cloud-stations"];
export type CloudStation = Schemas["trainmeet.tkl-1.cloud-stations.TklCloudStation"];
export type StationCard = Schemas["trainmeet.tkl-1.station-card"];
export type StationShare = Schemas["trainmeet.tkl-1.station-share"];
export type Meets = Schemas["trainmeet.tkl-1.meets"];
export type Meet = Schemas["trainmeet.tkl-1.meets.TklMeet"];
// Spårplan (#83): the station's model, the reference stations and the panel.
export type TrackPlan = Schemas["trainmeet.tkl-1.track-plan"];
export type StationPlan = Schemas["trainmeet.tkl-1.station-plan"];
export type Reference = Schemas["trainmeet.tkl-1.reference"];
export type Panel = Schemas["trainmeet.tkl-1.track-plan.Panel"];
export type PanelLine = Schemas["trainmeet.tkl-1.track-plan.PanelLine"];
export type PanelSignal = Schemas["trainmeet.tkl-1.track-plan.PanelSignal"];
export type Route = Schemas["trainmeet.tkl-1.track-plan.TklRoute"];
export type Checks = Schemas["trainmeet.tkl-1.track-plan.TklChecks"];
export type Saved = Schemas["trainmeet.tkl-1.saved"];
// Ställverket at level 1–2 (#84): the interlocking's state and the answer to every operation.
export type Interlocking = Schemas["trainmeet.tkl-1.interlocking"];
export type SetRoute = Schemas["trainmeet.tkl-1.interlocking.TklSetRoute"];
export type InterlockingTrain = Schemas["trainmeet.tkl-1.interlocking.TklTrain"];
export type TrainNumberShown = Schemas["trainmeet.tkl-1.interlocking.TklNumber"];
export type Aspect = Schemas["trainmeet.tkl-1.interlocking.TklAspect"];
export type InterlockingAnswer = Schemas["trainmeet.tkl-1.interlocking-answer"];
export type InterlockingWait = Schemas["trainmeet.tkl-1.interlocking-wait"];
export type Targets = Schemas["trainmeet.tkl-1.interlocking-targets"];
export type RouteKind = Schemas["trainmeet.tkl-1.route-ask.RouteKind"];
export type TrainPut = Schemas["trainmeet.tkl-1.train-put"];
// The panel functions from the catalogue (STV-04, STV-53): their state, and how one is operated.
export type FunctionShown = Schemas["trainmeet.tkl-1.interlocking.TklFunctionShown"];
export type FunctionAsk = Schemas["trainmeet.tkl-1.function-ask"];
export type PanelFunctionButton = Schemas["trainmeet.tkl-1.track-plan.PanelFunctionButton"];
export type PanelTable = Schemas["trainmeet.tkl-1.track-plan.PanelTable"];
// Delställverk (#87, TKL97–TKL103): a part's area, streets, routes out and requests, and the list
// Klara att skicka.
export type PartShown = Schemas["trainmeet.tkl-1.interlocking.TklPartShown"];
export type PartRequest = Schemas["trainmeet.tkl-1.interlocking.TklPartRequest"];
export type PartStreet = Schemas["trainmeet.tkl-1.interlocking.TklPartStreet"];
export type PartWay = Schemas["trainmeet.tkl-1.interlocking.TklPartWay"];
export type PartRouteOut = Schemas["trainmeet.tkl-1.interlocking.TklPartRouteOut"];
export type PartSide = Schemas["trainmeet.tkl-1.interlocking.PartSide"];
export type Ready = Schemas["trainmeet.tkl-1.interlocking.TklReady"];
export type PartTrains = Schemas["trainmeet.tkl-1.part-trains"];
export type PartTrain = Schemas["trainmeet.tkl-1.part-trains.TklPartTrain"];
// Studio › Dela stationen (#87 del b): the parts as a draft or the model's, what Studio works out
// for each, and the checks. A part's place in Hubben, with the dispatcher's answer (TRAFIK-35).
export type Dela = Schemas["trainmeet.tkl-1.dela"];
export type DelaState = Schemas["trainmeet.tkl-1.dela.TklDelaState"];
export type DelaCheck = Schemas["trainmeet.tkl-1.dela.TklDelaCheck"];
export type DelaFound = Schemas["trainmeet.tkl-1.dela.TklDelaFound"];
export type DelaRelease = Schemas["trainmeet.tkl-1.dela.PanelFunction"];
export type DelaReleaseFound = Schemas["trainmeet.tkl-1.dela.TklReleaseFound"];
/** What Dela stationen saves: the parts, and the local releases on the same kind of area. */
export type DelaEdit = { parts: StationPart[]; releases: DelaRelease[] };
export type DelaRefKind = Schemas["trainmeet.tkl-1.dela.TklDelaRefKind"];
export type StationPart = Schemas["trainmeet.tkl-1.dela.StationPart"];
export type BorderSwitch = Schemas["trainmeet.tkl-1.dela.BorderSwitch"];
export type SwitchStreet = Schemas["trainmeet.tkl-1.dela.SwitchStreet"];
export type RouteOut = Schemas["trainmeet.tkl-1.dela.RouteOut"];
export type PartPlace = Schemas["trainmeet.tkl-1.connection.TklPartPlace"];
// Rita (#85): the station drawn on the grid, the model with its panel plan, kept as a draft.
export type Drawing = Schemas["trainmeet.tkl-1.drawing"];
export type Rita = Schemas["trainmeet.tkl-1.rita"];
export type RitaState = Schemas["trainmeet.tkl-1.rita.TklDrawingState"];
export type Finding = Schemas["trainmeet.tkl-1.rita.TklFinding"];
export type ObjectRef = Schemas["trainmeet.tkl-1.rita.TklObjectRef"];
export type Model = Schemas["trainmeet.tkl-1.drawing.StationModel"];
// Ladda upp ritning (#89 del c4): TrainMeet CAD reads the drawing through TKL, and Förslaget is
// Rita's draft, everything yellow until the owner confirms it.
export type Upload = Schemas["trainmeet.tkl-1.upload"];
export type JmriPanel = Schemas["trainmeet.tkl-1.jmri.TklJmriPanel"];
export type DrawingJob = Schemas["trainmeet.tkl-1.upload.DrawingJob"];
export type DrawingRead = Schemas["trainmeet.tkl-1.upload.DrawingRead"];
export type DrawingPage = Schemas["trainmeet.tkl-1.upload.DrawingPage"];
export type DrawingQuestion = Schemas["trainmeet.tkl-1.upload.DrawingQuestion"];
// Från CAD (#89 del d2): the person's assemblies and modules in TrainMeet CAD through TKL, and
// Gör förslaget: Rita's draft and the difference against what the station had.
export type FromCad = Schemas["trainmeet.tkl-1.from-cad"];
export type CadImport = Schemas["trainmeet.tkl-1.cad-import"];
export type CadDiff = CadImport["diff"];
export type CadSource = NonNullable<FromCad["sources"]>[number];
// Mätbilden under i Foto (#89 del d4): the modules' measuring images from CAD, kept with the
// station, and the station's choice to draw them under the tracks.
export type ImageUnder = Schemas["trainmeet.tkl-1.image-under"];
export type CadImage = Schemas["trainmeet.tkl-1.image-under.TklCadImage"];
export type ModelNode = Schemas["trainmeet.tkl-1.drawing.Node"];
export type NodeType = Schemas["trainmeet.tkl-1.drawing.NodeType"];
export type Piece = Schemas["trainmeet.tkl-1.drawing.TrackPiece"];
export type Switch = Schemas["trainmeet.tkl-1.drawing.Switch"];
export type Derailer = Schemas["trainmeet.tkl-1.drawing.Derailer"];
export type SwitchType = Schemas["trainmeet.tkl-1.drawing.SwitchType"];
export type SwitchControl = Schemas["trainmeet.tkl-1.drawing.SwitchControl"];
export type Signal = Schemas["trainmeet.tkl-1.drawing.Signal"];
export type SignalType = Schemas["trainmeet.tkl-1.drawing.SignalType"];
export type Lever = Schemas["trainmeet.tkl-1.drawing.Lever"];
export type Position = Schemas["trainmeet.tkl-1.drawing.Position"];
export type LineExit = Schemas["trainmeet.tkl-1.drawing.LineExit"];
export type LinePlace = Schemas["trainmeet.tkl-1.drawing.LinePlace"];
export type LineLeg = Schemas["trainmeet.tkl-1.drawing.LineLeg"];
export type StationTrack = Schemas["trainmeet.tkl-1.drawing.StationTrack"];
export type TrackCircuit = Schemas["trainmeet.tkl-1.drawing.TrackCircuit"];
export type Origin = Schemas["trainmeet.tkl-1.drawing.Origin"];
export type Plan = Schemas["trainmeet.tkl-1.drawing.PanelPlan"];
export type PlanTrack = Schemas["trainmeet.tkl-1.drawing.PanelTrack"];
export type Placement = Schemas["trainmeet.tkl-1.drawing.PanelPlacement"];
export type TrackName = Schemas["trainmeet.tkl-1.drawing.PanelTrackName"];
// Manöver, the owner's free panel (STV-46): station settings, versioned with the model.
export type Manover = Schemas["trainmeet.tkl-1.manover"];
export type ManoverSymbols = Schemas["trainmeet.tkl-1.manover.ManoverSymbols"];
export type ManoverShown = Schemas["trainmeet.tkl-1.manover.TklManoverShown"];
export type ManoverLabels = Schemas["trainmeet.tkl-1.manover.TklManoverLabels"];
// Stream Deck (#86 del a): the models, a deck's profile, and every key's face for the deck now.
export type DeckModel = Schemas["trainmeet.tkl-1.deck-model"];
export type DeckModelId = DeckModel["id"];
export type DeckProfile = Schemas["trainmeet.tkl-1.deck-profile"];
export type DeckView = Schemas["trainmeet.tkl-1.deck-view"];
export type DeckFace = Schemas["trainmeet.tkl-1.deck-view.TklDeckFace"];
export type DeckTile = Schemas["trainmeet.tkl-1.deck-view.TklDeckTile"];
export type DeckStrip = Schemas["trainmeet.tkl-1.deck-view.TklDeckStrip"];
export type DeckFavourites = Schemas["trainmeet.tkl-1.deck-favourites"];
// Stream Deck (#86 del b): real decks, over USB in a local TKL or with WebHID in the browser.
export type DeckOpen = Schemas["trainmeet.tkl-1.deck-open"];
export type DeckGrid = Schemas["trainmeet.tkl-1.deck-open.TklDeckGrid"];
export type DeckConnection = Schemas["trainmeet.tkl-1.deck-open.DeckConnection"];
export type Decks = Schemas["trainmeet.tkl-1.decks"];
export type DeckStatus = Schemas["trainmeet.tkl-1.deck-status"];
export type DeckSettings = Schemas["trainmeet.tkl-1.deck-view.TklDeckSettings"];
// Stream Deck (#86 del c): Studio › Inställningar › Stream Deck, the owner's deviations per size.
export type DeckStudio = Schemas["trainmeet.tkl-1.deck-studio"];
export type DeckEdit = Schemas["trainmeet.tkl-1.deck-edit"];
export type DeckSuggest = Schemas["trainmeet.tkl-1.deck-suggest"];
export type DeckDeviation = Schemas["trainmeet.tkl-1.deck-edit.TklDeckDeviation"];
export type DeckPageRef = Schemas["trainmeet.tkl-1.deck-edit.DeckPageRef"];
export type DeckKey = Schemas["trainmeet.tkl-1.deck-profile.TklDeckKey"];
export type DeckPage = Schemas["trainmeet.tkl-1.deck-profile.TklDeckPage"];
export type DeckAction = NonNullable<DeckKey["action"]>;
export type DeckMode = DeckPage["mode"];
export type DeckButton = Schemas["trainmeet.tkl-1.deck-studio.TklDeckButton"];
export type DeckToCheck = Schemas["trainmeet.tkl-1.deck-studio.TklDeckToCheck"];
export type DeckProblem = Schemas["trainmeet.tkl-1.deck-studio.TklDeckProblem"];
export type DeckChecks = Schemas["trainmeet.tkl-1.deck-studio.TklDeckChecks"];
export type DeckSize = Schemas["trainmeet.tkl-1.deck-studio.TklDeckSize"];
export type DeckStudioPage = Schemas["trainmeet.tkl-1.deck-studio.TklDeckStudioPage"];
export type DeckSuggestion = DeckSuggest["rule"];
export type DeckProva = Schemas["trainmeet.tkl-1.deck-prova"];
export type DeckKeyTried = Schemas["trainmeet.tkl-1.deck-prova.TklDeckKeyTried"];
export type DeckChange = Schemas["trainmeet.tkl-1.deck-change"];
export type DeckRole = Schemas["trainmeet.tkl-1.decks.TklDeckRole"];
// Fjärrstyrning, the station's side (#36 del b): Studio's choice, the automats and how the station
// stands with Hubben.
export type Fjarr = Schemas["trainmeet.tkl-1.fjarr-choice"];
export type FjarrStudio = Schemas["trainmeet.tkl-1.fjarr-studio"];
export type RemoteCandidate = Schemas["trainmeet.tkl-1.fjarr-studio.TklRemoteCandidate"];
export type AutomatSpec = Schemas["trainmeet.tkl-1.fjarr-choice.TklAutomatSpec"];
export type AutomatKind = AutomatSpec["kind"];
export type ReceiverKind = NonNullable<Fjarr["receivers"]>[number];
export type FjarrState = Schemas["trainmeet.tkl-1.interlocking.TklFjarrState"];
export type AutomatOn = Schemas["trainmeet.tkl-1.interlocking.TklAutomatOn"];
export type RemoteHere = Schemas["trainmeet.tkl-1.view.RemoteHere"];
export type Receiver = Schemas["trainmeet.tkl-1.view.Receiver"];
export type PlaceMode = Schemas["trainmeet.tkl-1.view.PlaceMode"];
type RawView = Schemas["trainmeet.tkl-1.view"];
type RawSnapshot = Schemas["trainmeet.tkl-1.view.Snapshot"];
type RawCall = Schemas["trainmeet.tkl-1.view.CallHere"];
type Listed<K extends keyof RawSnapshot> = { [Key in K]-?: NonNullable<RawSnapshot[Key]> };
/** The snapshot with its lists always there: the hub always sends them, the schema has defaults. */
export type CallHere = RawCall & { allowed_actions: NonNullable<RawCall["allowed_actions"]> };
export type Snapshot = RawSnapshot &
  Listed<"sections" | "on_the_way" | "have_left" | "clearances" | "line_messages" | "neighbours" | "all_places" | "questions" | "driver_messages"> & { calls: CallHere[] };
export type View = RawView & { snapshot: Snapshot | null };
export type Clearance = Schemas["trainmeet.tkl-1.view.Clearance"];
export type SectionHere = Schemas["trainmeet.tkl-1.view.SectionHere"];
export type TrainOnSection = Schemas["trainmeet.tkl-1.view.TrainOnSection"];
export type Neighbour = Schemas["trainmeet.tkl-1.view.Neighbour"];
export type DriverMessage = Schemas["trainmeet.tkl-1.view.DriverMessageHere"];
export type Question = Schemas["trainmeet.tkl-1.view.ExitQuestion"];
export type TrackAnswer = Schemas["trainmeet.station-1.track-answer"];
export type Command = Schemas["trainmeet.tkl-1.command"];
export type Reply = Schemas["trainmeet.station-1.reply"];
export type Action = Command["action"];

export const TKL = "/api/tkl/1";

export function full(snapshot: RawSnapshot): Snapshot {
  return {
    ...snapshot,
    sections: snapshot.sections ?? [],
    calls: (snapshot.calls ?? []).map((call) => ({ ...call, allowed_actions: call.allowed_actions ?? [] })),
    on_the_way: snapshot.on_the_way ?? [],
    have_left: snapshot.have_left ?? [],
    clearances: snapshot.clearances ?? [],
    line_messages: snapshot.line_messages ?? [],
    neighbours: snapshot.neighbours ?? [],
    all_places: snapshot.all_places ?? [],
    questions: snapshot.questions ?? [],
    driver_messages: snapshot.driver_messages ?? [],
  };
}

const viewed = (view: RawView): View => ({ ...view, snapshot: view.snapshot ? full(view.snapshot) : null });

// Bound one read, including the response body. Give TKL time to reach the
// hub first. A hung browser connection must not keep an old picture live.
export async function readPlace(path: string): Promise<View> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const view = await call<RawView>(path, "GET", undefined, undefined, undefined, {}, controller.signal);
    if (controller.signal.aborted || (!view?.stale && !view?.snapshot)) {
      throw new Problem(t("Ingen kontakt med TKL. Försöker igen …"), 0);
    }
    return viewed(view);
  } finally {
    clearTimeout(timer);
  }
}

/** What TKL or the hub said no to, in its own words; status 0 when TKL could not be reached.
 * A refused station model also lists its problems. */
export class Problem extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

export async function call<T>(
  path: string, method = "GET", body?: unknown, raw?: string | Blob, rawType = "application/json",
  headers: Record<string, string> = {}, signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    headers: body === undefined && raw === undefined ? { ...languageHeaders(), ...headers } : { ...languageHeaders(), ...headers, "Content-Type": raw instanceof Blob ? rawType : "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    credentials: "same-origin",
    cache: "no-store",
  }).catch(() => null);
  if (!response) throw new Problem(t("Ingen kontakt med TKL. Försöker igen …"), 0);
  if (response.status === 204) return undefined as T;
  const answer: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const said = (answer as { detail?: unknown } | null)?.detail;
    if (said && typeof said === "object" && typeof (said as { message?: unknown }).message === "string") {
      const told = said as { message: string; problems?: unknown };
      const problems = Array.isArray(told.problems) ? told.problems.filter((p): p is string => typeof p === "string") : [];
      throw new Problem(told.message, response.status, problems);
    }
    throw new Problem(typeof said === "string" ? said : t("Något gick fel. Försök igen."), response.status);
  }
  return answer as T;
}

/** Synk versions and the open browser copy are separate checks (#804). */
function changeCopy<T>(path: string, revision: string | null | undefined, body?: unknown) {
  const headers = revision ? { "X-TrainMeet-Copy": revision } : undefined;
  return call<T>(path, "POST", body, undefined, undefined, headers);
}

function changeDrawing<T>(path: string, method: string, revision: Rita["revision"], body?: unknown) {
  const headers = revision ? { "X-TrainMeet-Drawing": revision } : undefined;
  return call<T>(path, method, body, undefined, undefined, headers);
}

function changeParts(method: "PUT" | "POST" | "DELETE", revision: Dela["revision"], edit?: DelaEdit) {
  const headers = revision ? { "X-TrainMeet-Parts": revision } : undefined;
  const path = `${TKL}/studio/dela${method === "POST" ? "/use" : ""}`;
  return call<Dela>(path, method, edit, undefined, undefined, headers);
}

export const api = {
  state: () => call<State>(`${TKL}/state`),
  program: (signal?: AbortSignal) => call<Program>(`${TKL}/program`, "GET", undefined, undefined, undefined, {}, signal),
  updateProgram: (change: Schemas["trainmeet.tkl-1.update"], signal?: AbortSignal) =>
    call<Program>(`${TKL}/program`, "POST", change, undefined, undefined, {}, signal),
  setUp: (change: SetUp) => call<State>(`${TKL}/setup`, "POST", change),
  unlock: (pin: string) => call<State>(`${TKL}/unlock`, "POST", { pin }),
  lock: () => call<State>(`${TKL}/lock`, "POST"),
  changePin: (old: string, pin: string) => call<void>(`${TKL}/pin`, "POST", { old, new: pin }),
  studio: () => call<Studio>(`${TKL}/studio`),
  saveList: (outside: Outside, revision: string) =>
    call<Studio>(`${TKL}/studio`, "PUT", outside, undefined, undefined, { "X-TrainMeet-Outside": revision }),
  newVersion: (revision: string) =>
    call<Studio>(`${TKL}/studio/version`, "POST", undefined, undefined, undefined, { "X-TrainMeet-Outside": revision }),
  hubs: () => call<FoundHub[]>(`${TKL}/hubs`),
  connection: () => call<Connection>(`${TKL}/connection`),
  connect: (address: string, code: string | null) => call<Connection>(`${TKL}/connection`, "POST", { address, code }),
  disconnect: () => call<Connection>(`${TKL}/connection`, "DELETE"),
  place: (place: string) => readPlace(`${TKL}/places/${encodeURIComponent(place)}`),
  command: (command: Command) => call<Reply>(`${TKL}/commands`, "POST", command),
  // TrainMeet ID och molnet (TKL18, SYNK-30): the login goes through TKL's server.
  idState: () => call<IdState>(`${TKL}/id`),
  idLogOut: (revision?: string | null) => changeCopy<IdState>(`${TKL}/id/logout`, revision),
  saveInCloud: (onTop: number | null, revision?: string | null) =>
    changeCopy<Saved>(`${TKL}/id/save`, revision, onTop === null ? {} : { on_top: onTop }),
  // TKL i molnet (#88): Dina stationer from Synk, a working copy opened from it, and the meets.
  cloudStations: () => call<CloudStations>(`${TKL}/konto/stationer`),
  stationCard: (stationId: string, version: number, signal: AbortSignal) =>
    call<StationCard>(`${TKL}/konto/stationer/${encodeURIComponent(stationId)}/kort?version=${version}`, "GET", undefined, undefined, undefined, {}, signal),
  newStation: (name: string, station_id: string, revision: string | null | undefined) =>
    changeCopy<State>(`${TKL}/konto/stationer`, revision, { name, station_id }),
  /** ID's page for the station, where its owner shares it with a person (KONTO-36). */
  shareStation: (stationId: string) =>
    call<StationShare>(`${TKL}/konto/stationer/${encodeURIComponent(stationId)}/dela`, "POST"),
  openStation: (stationId: string, revision: string | null | undefined, version?: number | null) =>
    changeCopy<State>(`${TKL}/konto/stationer/${encodeURIComponent(stationId)}/oppna${version ? `?version=${version}` : ""}`, revision),
  meets: () => call<Meets>(`${TKL}/konto/traffar`),
  remoteSetUpInCloud: (name: string, area: string | null, places: string[], revision: string | null | undefined) =>
    changeCopy<State>(`${TKL}/fjarr/setup`, revision, { name, area, places }),
  // Spårplan (#83): the station's model, imported or copied from a reference station.
  stationPlan: () => call<StationPlan>(`${TKL}/studio/sparplan`),
  stationModel: async (signal?: AbortSignal) => {
    try {
      return await call<TrackPlan>(`${TKL}/studio/model`, "GET", undefined, undefined, undefined, {}, signal);
    } catch (error) {
      if (error instanceof Problem && error.status === 404) return null;
      throw error;
    }
  },
  importModel: (text: string, revision: string) =>
    call<TrackPlan>(`${TKL}/studio/model`, "PUT", undefined, text, undefined, { "X-TrainMeet-Station": revision }),
  forgetModel: (revision: string) =>
    call<Studio>(`${TKL}/studio/model`, "DELETE", undefined, undefined, undefined, { "X-TrainMeet-Station": revision }),
  references: () => call<Reference[]>(`${TKL}/referens`),
  reference: (id: string) => call<TrackPlan>(`${TKL}/referens/${encodeURIComponent(id)}`),
  useReference: (id: string, revision: string) =>
    call<TrackPlan>(`${TKL}/referens/${encodeURIComponent(id)}/use`, "POST", undefined, undefined, undefined, { "X-TrainMeet-Station": revision }),
  // Rita (#85): the drawing is saved as a draft, problems and all, until it is taken into use.
  rita: () => call<Rita>(`${TKL}/studio/rita`),
  saveDrawing: (drawing: Drawing, revision: Rita["revision"]) => changeDrawing<Rita>(`${TKL}/studio/rita`, "PUT", revision, drawing),
  previewDrawing: (drawing: Drawing) => call<TrackPlan>(`${TKL}/studio/rita/panel`, "POST", drawing),
  useDrawing: (revision: Rita["revision"], review?: Schemas["trainmeet.tkl-1.cad-review"]) =>
    changeDrawing<Rita>(`${TKL}/studio/rita/use`, "POST", revision, review),
  forgetDrawing: (revision: Rita["revision"]) => changeDrawing<Rita>(`${TKL}/studio/rita`, "DELETE", revision),
  // Ladda upp ritning (#89 del c4): the file goes to TrainMeet CAD through TKL, with the person's
  // login with TrainMeet ID; the price comes before anything is read.
  upload: () => call<Upload>(`${TKL}/studio/ritning`),
  jmriPanels: (file: File) =>
    call<Schemas["trainmeet.tkl-1.jmri"]>(`${TKL}/studio/rita/jmri`, "POST", undefined, file, "application/octet-stream"),
  jmriProposal: (file: File, panel: string, group: boolean, revision: string) =>
    call<Rita>(`${TKL}/studio/rita/jmri/${encodeURIComponent(panel)}/forslag?spakar=${group}`,
      "POST", undefined, file, "application/octet-stream", { "X-TrainMeet-Drawing": revision }),
  uploadDrawing: (file: File) => call<Upload>(`${TKL}/studio/ritning?namn=${encodeURIComponent(file.name)}`, "POST", undefined, file, file.type || "application/octet-stream"),
  uploadJob: (job: string) => call<Upload>(`${TKL}/studio/ritning/${job}`),
  readDrawing: (job: string, page: number, ai: boolean, consent: boolean) => call<Upload>(`${TKL}/studio/ritning/${job}/read`, "POST", { page, ai, consent }),
  answerDrawing: (job: string, key: string, answer: string) => call<Upload>(`${TKL}/studio/ritning/${job}/answers`, "POST", { answers: [{ key, answer }] }),
  proposal: (job: string, revision: Rita["revision"]) => changeDrawing<Rita>(`${TKL}/studio/ritning/${job}/forslag`, "POST", revision),
  // Från CAD (#89 del d2): with the person's login with ID, as Ladda upp ritning.
  fromCad: () => call<FromCad>(`${TKL}/studio/fran-cad`),
  fromCadProposal: (kind: string, source: string, revision: Rita["revision"]) =>
    changeDrawing<CadImport>(`${TKL}/studio/fran-cad/${kind}/${source}/forslag`, "POST", revision),
  // Mätbilden under i Foto (#89 del d4): the station's choice, the same on every screen.
  imageUnder: () => call<ImageUnder>(`${TKL}/matbilden`),
  chooseImageUnder: (on: boolean) => call<ImageUnder>(`${TKL}/matbilden`, "PUT", { on }),
  // Dela stationen (#87 del b): the parts are saved as a draft, checks and all, until Använd.
  dela: () => call<Dela>(`${TKL}/studio/dela`),
  saveParts: (edit: DelaEdit, revision: Dela["revision"]) => changeParts("PUT", revision, edit),
  useParts: (revision: Dela["revision"]) => changeParts("POST", revision),
  forgetParts: (revision: Dela["revision"]) => changeParts("DELETE", revision),
  fjarr: () => call<FjarrStudio>(`${TKL}/studio/fjarrstyrning`),
  saveFjarr: (settings: Fjarr) => call<FjarrStudio>(`${TKL}/studio/fjarrstyrning`, "PUT", settings),
  stationAutomat: (code: string, on: boolean) => call<InterlockingAnswer>(`${TKL}/stallverk/automat`, "POST", { code, on }),
  manover: (signal?: AbortSignal) => call<Manover>(`${TKL}/studio/manover`, "GET", undefined, undefined, undefined, {}, signal),
  saveManover: (settings: Manover) => call<Manover>(`${TKL}/studio/manover`, "PUT", settings),
  answerTrack: async (place: string, answer: TrackAnswer) =>
    viewed(await call<RawView>(`${TKL}/places/${encodeURIComponent(place)}/tracks`, "POST", answer)),
  answerExit: async (place: string, section: string, exit: string) =>
    viewed(await call<RawView>(`${TKL}/places/${encodeURIComponent(place)}/exits`, "POST", { section, exit })),
  // Ställverket (#84): every operation answers yes, or no with the reason, and the state.
  interlocking: (signal?: AbortSignal) => call<Interlocking>(`${TKL}/stallverk`, "GET", undefined, undefined, undefined, {}, signal),
  interlockingWait: (after: number, seconds = 25) =>
    call<InterlockingWait>(`${TKL}/stallverk/wait?after=${after}&seconds=${seconds}`),
  targets: (start: string) => call<Targets>(`${TKL}/stallverk/targets?start=${encodeURIComponent(start)}`),
  setRoute: (start: string, end: string, kind: RouteKind | null = null) =>
    call<InterlockingAnswer>(`${TKL}/stallverk/route`, "POST", { start, end, kind }),
  release: (route: number) => call<InterlockingAnswer>(`${TKL}/stallverk/release`, "POST", { route }),
  emergencyRelease: (route: number, confirm: boolean) =>
    call<InterlockingAnswer>(`${TKL}/stallverk/emergency-release`, "POST", { route, confirm }),
  layLever: (sw: string, position: "+" | "-" | null = null) =>
    call<InterlockingAnswer>(`${TKL}/stallverk/lever`, "POST", { switch: sw, position }),
  step: (route: number) => call<InterlockingAnswer>(`${TKL}/stallverk/step`, "POST", { route }),
  arrive: (route: number) => call<InterlockingAnswer>(`${TKL}/stallverk/arrive`, "POST", { route }),
  depart: (route: number) => call<InterlockingAnswer>(`${TKL}/stallverk/depart`, "POST", { route }),
  putTrain: (put: TrainPut) => call<InterlockingAnswer>(`${TKL}/stallverk/train`, "POST", put),
  removeTrain: (train: number) => call<InterlockingAnswer>(`${TKL}/stallverk/train/remove`, "POST", { train }),
  resetInterlocking: (confirm: boolean, trains = false) =>
    call<InterlockingAnswer>(`${TKL}/stallverk/reset`, "POST", { confirm, trains }),
  panelFunction: (ask: FunctionAsk) => call<InterlockingAnswer>(`${TKL}/stallverk/function`, "POST", ask),
  // Delställverk (#87): the station's answers in Ställverket, and the part's own screen.
  partReply: (request: number, approved: boolean) => call<InterlockingAnswer>(`${TKL}/stallverk/parts/reply`, "POST", { request, approved }),
  partRingAnswer: (part: string) => call<InterlockingAnswer>(`${TKL}/stallverk/parts/ring-answer`, "POST", { part }),
  readyMove: (number: string, to: number) => call<InterlockingAnswer>(`${TKL}/stallverk/ready/move`, "POST", { number, to }),
  readySent: (number: string) => call<InterlockingAnswer>(`${TKL}/stallverk/ready/sent`, "POST", { number }),
  part: (part: string) => partCalls(part),
  // Stream Deck (#86 del a): the same API for the deck on the screen and, later, a real deck.
  deckModels: () => call<DeckModel[]>(`${TKL}/deck/models`),
  deckOpen: (serial: string, model: DeckModelId, role: string | null = null) => call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}`, "POST", role ? { model, role } : { model }),
  deck: (serial: string) => call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}`),
  deckPress: (serial: string, key: number, hold: boolean) => call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}/press`, "POST", { key, hold }),
  deckDial: (serial: string, dial: number, turn: number, press: boolean) =>
    call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}/dial`, "POST", { dial, turn, press }),
  deckTouch: (serial: string, point: -1 | 1) => call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}/touch`, "POST", { point }),
  deckWait: (serial: string, after: number, seconds = 25) =>
    call<InterlockingWait>(`${TKL}/deck/${encodeURIComponent(serial)}/wait?after=${after}&seconds=${seconds}`),
  // Stream Deck (#86 del b): a real deck, its status, and every key as a picture TKL draws.
  decks: () => call<Decks>(`${TKL}/decks`),
  deckOpenReal: (serial: string, open: DeckOpen) => call<DeckView>(`${TKL}/deck/${encodeURIComponent(serial)}`, "POST", open),
  deckClose: (serial: string) => call<void>(`${TKL}/deck/${encodeURIComponent(serial)}/close`, "POST"),
  deckFavourites: () => call<DeckFavourites>(`${TKL}/deck-favoriter`),
  deckPin: (start: string, end: string, kind: RouteKind, pinned: boolean) =>
    call<DeckFavourites>(`${TKL}/deck-favoriter`, "POST", { start, end, kind, pinned }),
  // Stream Deck (#86 del c): Studio, Deck and Studio › Inställningar › Stream Deck.
  deckSettings: (serial: string, change: DeckChange) => call<DeckStatus>(`${TKL}/deck/${encodeURIComponent(serial)}`, "PUT", change),
  deckBlink: (serial: string) => call<DeckStatus>(`${TKL}/deck/${encodeURIComponent(serial)}/blinka`, "POST"),
  deckTake: (serial: string) => call<Decks>(`${TKL}/deck/${encodeURIComponent(serial)}/ta-over`, "POST"),
  deckForget: (serial: string) => call<void>(`${TKL}/deck/${encodeURIComponent(serial)}`, "DELETE"),
  streamDeck: (size: DeckModelId, part: string | null = null) => call<DeckStudio>(`${TKL}/studio/stream-deck?size=${encodeURIComponent(size)}${part ? `&part=${encodeURIComponent(part)}` : ""}`),
  streamDeckDraft: (edit: DeckEdit) => call<DeckStudio>(`${TKL}/studio/stream-deck/utkast`, "POST", edit),
  saveStreamDeck: (edit: DeckEdit) => call<DeckStudio>(`${TKL}/studio/stream-deck`, "PUT", edit),
  streamDeckSuggest: (ask: DeckSuggest) => call<DeckStudio>(`${TKL}/studio/stream-deck/foresla`, "POST", ask),
  streamDeckProva: (size: DeckModelId | null, part: string | null = null) =>
    call<DeckProva>(`${TKL}/studio/stream-deck/prova${size ? `?size=${encodeURIComponent(size)}${part ? `&part=${encodeURIComponent(part)}` : ""}` : ""}`),
  streamDeckProvaStart: (size: DeckModelId, part: string | null = null) => call<DeckProva>(`${TKL}/studio/stream-deck/prova/start`, "POST", { size, part }),
  streamDeckProvaStop: () => call<DeckProva>(`${TKL}/studio/stream-deck/prova/stop`, "POST"),
};

/** What a part's own screen calls (TKL102): the same interlocking, under the part's path, where
 * the interlocking checks the part's rights at the border. */
export function partCalls(part: string) {
  const at = `${TKL}/stallverk/parts/${encodeURIComponent(part)}`;
  return {
    trains: () => call<PartTrains>(`${at}/trains`),
    targets: (start: string) => call<Targets>(`${at}/targets?start=${encodeURIComponent(start)}`),
    setRoute: (start: string, end: string) => call<InterlockingAnswer>(`${at}/route`, "POST", { start, end, kind: "shunting" }),
    release: (route: number) => call<InterlockingAnswer>(`${at}/release`, "POST", { route }),
    layLever: (sw: string) => call<InterlockingAnswer>(`${at}/lever`, "POST", { switch: sw, position: null }),
    street: (street: string) => call<InterlockingAnswer>(`${at}/street`, "POST", { street }),
    request: (route_out: string) => call<InterlockingAnswer>(`${at}/request`, "POST", { route_out }),
    giveBack: (request: number) => call<InterlockingAnswer>(`${at}/return`, "POST", { request }),
    done: () => call<InterlockingAnswer>(`${at}/done`, "POST"),
    gates: () => call<InterlockingAnswer>(`${at}/gates`, "POST"),
    ring: () => call<InterlockingAnswer>(`${at}/ring`, "POST"),
    fika: (on: boolean) => call<InterlockingAnswer>(`${at}/fika`, "POST", { on }),
    ready: (number: string, callId: string | null) => call<InterlockingAnswer>(`${at}/ready`, "POST", { number, call: callId }),
  };
}
export type PartCalls = ReturnType<typeof partCalls>;
