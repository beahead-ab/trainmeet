// Lokföraren's state and what the driver does: come in, find and take a service, follow the
// körplan, check in, say Framme, tell the dispatcher, release the service, and leave. Drift owns
// all of it (LOK-07); the app reads it again after each of Drift's events (the long poll /wait)
// and between them counts the clock on with Drift's speed (LOK-12).
import {
  api,
  rowsOf,
  Problem,
  PAPER_PAGES,
  refKey,
  type ClaimedBy,
  type Clock,
  type DriverMe,
  type DriverMessage,
  type HubInfo,
  type Instructions,
  type Korplan,
  type Level,
  type MessageKind,
  type MyCard,
  type PaperPrice,
  type PaperComparison,
  type PaperService,
  type Presence,
  type Profile,
  type ServiceList,
  type ServiceOffer,
} from "./api";
import { LOST_AFTER_MS, MeetClock } from "./clock";
import { ChangedMarks, countdown, dueReminder, legacyArrivalKey, wholeMinutes } from "./korplan";
import { Memory } from "./memory";
import { redrawPage, type Page } from "./photo";
import { beep, browserNotifier, type Notifier } from "./remind";
import { guessLanguage, languageOf, TEXT, type Language, type Text } from "./text";
import { driverText } from "./trainText";

export const ROUTES = ["korplan", "tag", "forare", "jag", "instruktioner", "tjanst", "papper", "banan"] as const;
export type Route = typeof ROUTES[number];
export type Sheet = "messages" | "release" | "checkin" | null;
export type Theme = "morkt" | "ljust" | "auto";
export type Phase = "loading" | "join" | "nomeet" | "app" | "left";
export type Then = "pause" | "other" | "leave";
export type Place = { place: string; code: string; name: string };

export const BASE = "/lokforaren/";
const CLOCK_EVERY_MS = 10_000;
const KORPLAN_EVERY_MS = 30_000;
const DRIVERS_EVERY_MS = 15_000;
const WAIT_AGAIN_MS = 3_000;

export type LokState = {
  phase: Phase;
  route: Route;
  sheet: Sheet;
  language: Language;
  card: MyCard | null;
  cardError: boolean;
  theme: Theme;
  remindersOn: boolean;
  /** The drivers' code from the QR address, when there was one. */
  code: string | null;
  needsCode: boolean;
  sessionLost: boolean;
  hub: HubInfo | null;
  meetName: string | null;
  places: Place[];
  me: DriverMe | null;
  korplan: Korplan | null;
  planUnavailable: boolean;
  services: (ServiceList & { pending?: true }) | null;
  serviceFilters: { from?: string; station?: string; level?: Level | "all" | "" };
  query: string;
  /** The number on the driver's paper, when it did not match the plan's (LOK-19). */
  paper: string | null;
  presence: Presence[] | null;
  /** The full list paired with Förare. Tåg may be showing only a search result. */
  presenceServices: ServiceList | null;
  presenceProblem: string | null;
  instructions: Instructions | null;
  instructionsFor: string | null;
  instructionsUnavailable: boolean;
  /** The service whose card is open (taget.jpg). */
  selected: ServiceOffer | null;
  /** What went wrong with the latest thing the driver did, in the driver's language. */
  problem: string | null;
  /** A word to the driver: a reminder, a message sent. */
  notice: string | null;
  /** The confirmation being shown, if any, so it can follow a change of language. */
  sent: DriverMessage | null;
  busy: boolean;
  mapFeedback: "unknown" | "reread" | null;
  /** The paper's number beside the plan's, per service (LOK-19). */
  papers: Record<string, string>;
  /** Hand-outs the driver has seen. */
  seen: string[];
  /** Scoped fallback for hubs without counted arrivals in the körplan. */
  framme: string[];
  /** The driver chose to see the körplan before the start. */
  showKorplan: boolean;
  /** Efter pappret (LOK-29): the pages photographed and drawn anew in the phone, not yet read. */
  pages: Page[];
  /** The price for those pages, and who pays, before anything is read (LOK-33). */
  price: PaperPrice | null;
  comparison: PaperComparison | null;
  /** The AI reads the paper: it may take a while. */
  reading: boolean;
};

type ReminderHistory = { owner: string; fired: Record<string, number[]> };

type Options = { monotonic?: () => number; memory?: Memory; notifier?: Notifier; sound?: () => void; redraw?: (file: File) => Promise<Page> };

export class Lok {
  readonly clock: MeetClock;
  readonly marks = new ChangedMarks();
  private readonly memory: Memory;
  private readonly notifier: Notifier;
  private readonly sound: () => void;
  private readonly redraw: (file: File) => Promise<Page>;
  private session = 0;
  private refreshAsked = 0;
  private clockAsked = 0;
  private planAsked = 0;
  private planExpires = Infinity;
  private instructionsAsked = 0;
  private presenceRequest: AbortController | null = null;
  private priceAsked = 0;
  private searchChanged = 0;
  private reminders: ReminderHistory | null = null;
  private listeners = new Set<() => void>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private waiting: AbortController | null = null;
  private looping = false;
  private linkTried = false;
  private cardWrites = Promise.resolve();
  private initial: Route | null = null;
  state: LokState;

  constructor(options: Options = {}) {
    this.clock = new MeetClock(options.monotonic);
    this.memory = options.memory ?? new Memory();
    this.notifier = options.notifier ?? browserNotifier;
    this.sound = options.sound ?? beep;
    this.redraw = options.redraw ?? redrawPage;
    const memory = this.memory;
    this.state = {
      phase: "loading",
      route: "tag",
      sheet: null,
      language: languageOf(memory.get<string | null>("sprak", null) ?? guessLanguage()),
      theme: memory.get<Theme>("tema", "morkt"),
      remindersOn: memory.get("paminnelser", true),
      code: memory.get<string | null>("kod", null),
      needsCode: false,
      sessionLost: false,
      hub: null,
      card: null,
      cardError: false,
      meetName: null,
      places: [],
      me: null,
      korplan: null,
      planUnavailable: false,
      services: null,
      serviceFilters: {},
      query: "",
      paper: null,
      presence: null,
      presenceServices: null,
      presenceProblem: null,
      instructions: null,
      instructionsFor: null,
      instructionsUnavailable: false,
      selected: null,
      problem: null,
      notice: null,
      sent: null,
      busy: false, mapFeedback: null,
      papers: memory.get("papper", {}),
      seen: memory.get("sedda", []),
      framme: memory.get("framme", []),
      showKorplan: false,
      pages: [],
      price: null,
      comparison: null,
      reading: false,
    };
  }

  get text(): Text {
    return driverText(this.state);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getState = () => this.state;

  // An older hub has no assignment marker. Still close the sheet on a change of duty.
  private sameAssignment(before: DriverMe, after: DriverMe): boolean {
    const ref = (m: DriverMe) => m.service ? refKey(m.service.service) : null;
    return before.driver.id === after.driver.id && before.assignment === after.assignment && ref(before) === ref(after);
  }

  private superseded(me: DriverMe): boolean {
    const current = this.state.me;
    return !!current && current.driver.id === me.driver.id && current.revision > me.revision;
  }

  private set(change: Partial<LokState>): void {
    const previous = this.state.me;
    const changedPlan = change.me && previous && (change.me.planRevision !== previous.planRevision ||
      change.me.clock.game_day !== previous.clock.game_day);
    const changedAssignment = change.me && previous && !this.sameAssignment(previous, change.me);
    if (change.me && previous && change.me.driver.id !== previous.driver.id) {
      change = { ...change, mapFeedback: null };
    }
    if (changedPlan || changedAssignment || change.me === null || (change.route && change.route !== "forare")) {
      this.presenceRequest?.abort();
      this.presenceRequest = null;
      change = { ...change, presence: null, presenceServices: null, presenceProblem: null };
    }
    if (changedAssignment) {
      this.planAsked++;
      this.marks.clear();
      this.priceAsked++;
      // Tjänstens kort and Banan share the open card. Do not keep an
      // obsolete copy of the driver's own offer when it is taken back.
      const selected = this.state.selected;
      if (selected && previous.service && refKey(selected.service) === refKey(previous.service.service)) {
        change = { ...change, selected: null };
      }
      change = { ...change, sheet: null, korplan: null, sent: null, notice: null, showKorplan: false,
        comparison: null, pages: [], price: null };
    }
    // Never combine a selected offer or an old list with another revision of
    // the same duty. The open card falls back to the driver's current offer.
    if (changedPlan) {
      change = { ...change, serviceFilters: {}, paper: null };
      this.planAsked++;
      this.instructionsAsked++;
      change = {
        ...change, selected: null, services: null, korplan: null, sheet: null, comparison: null,
        instructions: null, instructionsUnavailable: false,
      };
    }
    // A paid comparison stays on screen when another driver takes a service.
    // Use the current list for availability, without uploading a photo again.
    const front = this.state.comparison;
    const services = change.services;
    if (front && services && !services.pending && this.state.route === "papper" && !this.state.query && change.comparison === undefined) {
      change.comparison = {
        ...front,
        matches: front.matches.flatMap(match => {
          const offer = services.services?.find(o => refKey(o.service) === refKey(match.offer.service));
          return offer ? [{ ...match, offer }] : [];
        }),
      };
    }
    // Keep the search mode (train or duty), never the matches for a
    // different number. A new search for the same number is separate too.
    if (change.query !== undefined && change.query !== this.state.query) {
      this.searchChanged++;
      change = { ...change, serviceFilters: {} };
      if (change.services === undefined && this.state.services) {
        change = { ...change, services: { ...this.state.services, services: [], pending: true } };
      }
    }
    if (change.route && change.route !== this.state.route) {
      const card = this.state.selected ?? this.state.me?.service;
      change.instructionsFor = change.route === "instruktioner" && this.state.route === "tjanst" && card
        ? refKey(card.service) : null;
    }
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** The hub's no, in the driver's language: the English for the reasons it has, else the
   * hub's own words. byStatus: what a status means where the hub gives no reason, for the
   * English, and for when the hub gave no words. */
  private say(error: unknown, byStatus: Record<number, string> = {}): string {
    if (error instanceof Problem) {
      if (error.status === 0) return this.text.offline;
      const known = error.reason ? this.text.reasons[error.reason] : undefined;
      if (known) return known;
      const meant = byStatus[error.status];
      const said = this.text.hubFirst ? error.message || meant : meant || error.message;
      return said || this.text.failed;
    }
    return this.text.failed;
  }

  // Driver ids are issued per join, bound to one run (PreviewStore.join_driver).
  // Keep the language, theme, notification preference and the hub's QR code.
  private nextSession(): number {
    this.waiting?.abort();
    this.linkTried = false;
    this.priceAsked++;
    return ++this.session;
  }

  private clearDriver(phase: Phase, sessionLost = false): void {
    for (const key of ["papper", "sedda", "framme", "deltagande", "aviserat"]) this.memory.forget(key);
    this.reminders = null;
    this.marks.clear();
    this.set({
      phase, sessionLost, mapFeedback: null, route: "tag", sheet: null, me: null, korplan: null, showKorplan: false,
      services: null, serviceFilters: {}, presence: null, selected: null, instructions: null, instructionsUnavailable: false, query: "", paper: null,
      papers: {}, seen: [], framme: [], pages: [], price: null, comparison: null, reading: false, busy: false,
      notice: null, sent: null, problem: null,
    });
  }

  // --- Coming in ------------------------------------------------------------------------------

  /** The QR address is /lokforaren/#kod=123456 (LOK-01). The code is kept, so that a phone whose
   * session is lost can come in again without scanning. */
  readCode(hash: string): void {
    const found = /(?:^#|&)kod=(\d{6})(?:&|$)/.exec(hash);
    if (!found) return;
    this.memory.set("kod", found[1]);
    this.set({ code: found[1]! });
  }

  /** initial: the page the address names, kept when the driver is in. */
  async start(initial: Route | null = null): Promise<void> {
    const session = this.nextSession();
    this.initial = initial === "tjanst" ? "tag" : initial;
    await Promise.all([this.loadHub(), this.loadMeet()]);
    if (session === this.session) await this.refresh();
  }

  private async loadHub(): Promise<void> {
    const session = this.session;
    try {
      const hub = await api.hub();
      if (session !== this.session) return;
      // Only a personal login may read the profile. Never persist its contents on this phone.
      const card = hub.person ? await api.myCard().catch(() => null) : null;
      if (session === this.session) this.set({
        hub, card, cardError: !!hub.person && !card,
        language: card?.profile?.language ?? this.state.language,
      });
    } catch {
      if (session === this.session) this.set({ hub: null, card: null, cardError: false });
    }
  }

  private async loadMeet(): Promise<void> {
    const session = this.session;
    const asked = this.refreshAsked;
    try {
      const now = await api.now();
      if (session !== this.session || asked !== this.refreshAsked) return;
      this.hearClock(now.clock);
      this.set({ meetName: now.name, places: now.places.map(({ place, code, name }) => ({ place, code, name })) });
    } catch (error) {
      if (session !== this.session || asked !== this.refreshAsked) return;
      // An interrupted recheck must not discard an unfinished Kom in form.
      if (this.state.phase === "join" && !(error instanceof Problem && error.status === 404)) return;
      this.set({ meetName: null, places: [] });
    }
  }

  async join(name: string, level: Level, language: Language, code: string | null): Promise<boolean> {
    const session = this.nextSession();
    this.setLanguage(language);
    const given = (code ?? this.state.code ?? "").replace(/\D/g, "");
    this.set({ busy: true, problem: null });
    try {
      const card = this.state.card;
      await api.join({
        name: name.trim(), level, code: given.length === 6 ? given : null,
        ...(card ? { profile_key: card.profile_key } : {}),
      });
      if (session !== this.session) return false;
      // This opens Tåg. The driver can already choose another tab while
      // refresh reads the new session, so don't navigate again on its reply.
      this.clearDriver("app");
      if (given.length === 6) {
        this.memory.set("kod", given);
        this.set({ code: given });
      }
      this.set({ needsCode: false });
      await this.refresh();
      if (session !== this.session) return false;
      if (card && this.state.me?.driver.linked) await this.keepCard();
      return session === this.session;
    } catch (error) {
      if (session !== this.session) return false;
      const needsCode = error instanceof Problem && (error.status === 422 || error.status === 404);
      this.set({ busy: false, needsCode: needsCode || this.state.needsCode, problem: this.say(error) });
      return false;
    }
  }

  // --- Reading Drift again ------------------------------------------------------------------

  /** Me and my körplan, as Drift has them now. A lost key sends the driver back to Kom in. */
  async refresh(): Promise<void> {
    let session = this.session;
    const asked = ++this.refreshAsked;
    let me: DriverMe;
    try {
      me = await api.me();
    } catch (error) {
      if (session !== this.session || asked !== this.refreshAsked) return;
      if (error instanceof Problem && (error.status === 401 || error.status === 404)) {
        // A visible tab checks /me again. A guest filling in the form has
        // no cookie yet, so 401 is expected and there is no driver to clear.
        if (error.status === 401 && this.state.phase === "join") {
          await this.loadMeet();
          if (session === this.session && asked === this.refreshAsked && !this.state.meetName) this.set({ phase: "nomeet" });
          return;
        }
        const wasIn = this.state.me !== null;
        session = this.nextSession();
        this.clearDriver(error.status === 404 ? "nomeet" : "loading", wasIn);
        if (error.status === 401) {
          await Promise.all([this.loadMeet(), wasIn && this.loadHub()]);
          if (session === this.session && asked === this.refreshAsked) this.set({ phase: this.state.meetName ? "join" : "nomeet" });
        } else {
          this.set({ meetName: null, places: [] });
        }
        return;
      }
      if (this.state.phase === "loading") this.set({ phase: "nomeet" });
      return;
    }
    if (session !== this.session || asked !== this.refreshAsked) return;
    const driver = me.driver.id;
    const previous = this.state.me?.driver.id ?? this.memory.get<string | null>("deltagande", null);
    if (previous && previous !== driver) {
      // A different tab can have replaced the HttpOnly cookie.
      session = this.nextSession();
      this.clearDriver("loading");
      await Promise.all([this.loadMeet(), this.loadHub()]);
      if (session !== this.session || asked !== this.refreshAsked) return;
    }
    if (previous !== driver) this.memory.set("deltagande", driver);
    if (this.superseded(me)) return;
    this.hearClock(me.clock);
    const first = this.state.phase !== "app";
    const decided = first ? null : paperDecided(this.state.me?.paper, me.paper);
    const mapFeedback = this.state.mapFeedback === "unknown" && me.assignment && typeof me.show_on_map === "boolean"
      ? "reread" : this.state.mapFeedback;
    this.set({ me, phase: "app", mapFeedback });
    if (decided) this.set({ sent: null, notice: decided.status === "approved" ? this.text.noticeApproved(decided.train_number ?? "") : this.text.noticeRejected(decided.reason) });
    if (first) {
      this.navigate(this.initial ?? (me.service ? "korplan" : "tag"), true);
      this.initial = null;
    }
    await this.loadKorplan();
    if (session === this.session && asked === this.refreshAsked) await this.link();
  }

  // The clock and the timetable are fetched independently. A working
  // clock is not evidence that the last clearance still holds.
  planOutdated(state = this.state): boolean {
    if (state.planUnavailable) return true;
    const day = this.clock.gameDay();
    const { korplan, me } = state;
    if (korplan && me && me.revision > korplan.revision) {
      // A fresh driver response can withdraw permission while the
      // corresponding timetable read is still in flight.
      if (korplan.settings.reality && !me.settings.reality ||
          korplan.settings.clearances && !me.settings.clearances ||
          korplan.settings.arrival && !me.settings.arrival) return true;
    }
    return !!state.korplan && (this.clock.mode() === "lost" || performance.now() > this.planExpires ||
      (day !== null && state.korplan.clock?.game_day != null && day !== state.korplan.clock.game_day));
  }

  private hearClock(clock: Clock): void {
    // A background tab can miss every tick while disconnected. Latch
    // the loss before accepting /clock or /me, until /korplan confirms.
    this.clockAsked++;
    if (this.state.korplan && !this.state.planUnavailable &&
        (this.planOutdated() || this.state.korplan.clock.game_day !== clock.game_day)) {
      this.set({ planUnavailable: true });
    }
    this.clock.accept(clock);
  }

  async loadKorplan(): Promise<void> {
    const session = this.session;
    const asked = ++this.planAsked;
    // Allow the next scheduled read one clock interval to answer.
    // A working clock by itself cannot confirm the train's location.
    const started = performance.now();
    const current = () => session === this.session && asked === this.planAsked;
    if (!this.state.me?.service) {
      this.set({ korplan: null });
      return;
    }
    try {
      const korplan = await api.korplan();
      if (!current() || !this.state.me?.service) return;
      const day = this.clock.gameDay();
      if (performance.now() - started > LOST_AFTER_MS ||
          korplan.revision < this.state.me.revision ||
          (this.state.korplan && korplan.revision < this.state.korplan.revision) ||
          korplan.clock.game_day !== this.state.me.clock.game_day ||
          (day !== null && day !== korplan.clock.game_day)) {
        this.set({ planUnavailable: true });
        return;
      }
      if (refKey(korplan.service) !== refKey(this.state.me.service.service) ||
          korplan.planRevision !== this.state.me.planRevision ||
          (this.state.me.assignment && korplan.arrivals?.context !== this.state.me.assignment)) {
        this.set({ korplan: null });
        return;
      }
      this.clockAsked++;
      this.clock.accept(korplan.clock);
      this.planExpires = started + KORPLAN_EVERY_MS + CLOCK_EVERY_MS;
      this.marks.note(rowsOf(korplan), this.clock.seconds() ?? korplan.clock.seconds);
      this.set({ korplan, planUnavailable: false });
    } catch (error) {
      if (!current()) return;
      // Keep the paper timetable to read offline. The map must not claim
      // a current location on the strength of an older report.
      if (error instanceof Problem && [401, 403, 404].includes(error.status)) this.set({ korplan: null });
      else this.set({ planUnavailable: true });
    }
  }

  /** Logged in to the hub with TrainMeet ID: the driver is linked to the person (LOK-16). */
  private async link(): Promise<void> {
    const me = this.state.me;
    if (this.linkTried || !me || me.driver.linked || !this.state.hub?.person) return;
    this.linkTried = true;
    const session = this.session;
    const reading = this.refreshAsked;
    try {
      const linked = await api.profile({});
      if (reading !== this.refreshAsked) return;
      if (session === this.session && linked.driver.id === me.driver.id && !this.superseded(linked)) this.set({ me: linked });
    } catch {
      /* the link waits for the next time */
    }
  }

  // The driver list and the search both read offers. A delayed response must
  // not put a train that someone already took back on the handover card.
  private currentList(list: ServiceList): boolean {
    if (list.planRevision !== this.state.me?.planRevision) return false;
    if (list.revision == null) return true; // Older hub.
    return list.revision >= Math.max(this.state.me?.revision ?? 0, this.state.services?.revision ?? 0,
      this.state.presenceServices?.revision ?? 0);
  }

  private readingOffer(): boolean {
    const { route, selected, instructionsFor } = this.state;
    return !!selected && (route === "tjanst" || route === "banan" ||
      (route === "instruktioner" && instructionsFor === refKey(selected.service)));
  }

  async loadServices(query = this.state.query): Promise<void> {
    const session = this.session;
    if (query !== this.state.query) this.set({ query, problem: null });
    const search = this.searchChanged;
    const current = () => session === this.session && search === this.searchChanged;
    try {
      const services = await api.services(query);
      if (current() && this.currentList(services)) {
        // A driver may still be comparing the selected card with a photo
        // when a claim is refused. Refresh that card as well as the list.
        const selected = this.state.selected;
        const updated = selected && this.readingOffer()
          ? services.services?.find(o => refKey(o.service) === refKey(selected.service))
          : null;
        this.set({ services, selected: updated ?? selected });
      }
    } catch (error) {
      if (current()) this.set({ problem: this.say(error) });
    }
  }

  async loadPresence(): Promise<void> {
    const session = this.session;
    this.presenceRequest?.abort();
    const request = new AbortController();
    this.presenceRequest = request;
    const current = () => session === this.session && this.presenceRequest === request;
    const timer = setTimeout(() => request.abort(), 10000);
    try {
      // One retry if an event falls between the two reads. Older Hubs send
      // no list headers, but still have the ordinary service revision checks.
      for (let attempt = 0; attempt < 2; attempt++) {
        const [list, services] = await Promise.all([api.list(request.signal), api.services("", request.signal)]);
        if (!current()) return;
        if (request.signal.aborted || !Array.isArray(list.drivers)) throw new Error();
        if (!this.currentList(services)) break;
        const paired = (list.planRevision === null || list.planRevision === services.planRevision) &&
          (list.revision === null || list.revision === String(services.revision));
        if (!paired) continue;
        const own = list.drivers.find(p => p.me);
        if (own && own.driver.id !== this.state.me?.driver.id) throw new Error();
        this.set({
          presence: list.drivers, presenceServices: services, presenceProblem: null,
          ...(!this.state.query ? { services } : {}),
        });
        return;
      }
      this.set({ presence: null, presenceServices: null, presenceProblem: this.text.failed });
    } catch (error) {
      if (!current()) return;
      const denied = error instanceof Problem && [401, 403, 404].includes(error.status);
      this.set({ presence: null, presenceServices: null,
        ...(denied ? { services: null, selected: null } : {}),
        presenceProblem: request.signal.aborted ? this.text.offline : this.say(error) });
    } finally {
      clearTimeout(timer);
      request.abort();
      if (current()) this.presenceRequest = null;
    }
  }

  /** Only the explicit link resets the Tåg filters. Switching tabs preserves the search. */
  showAvailable(): void {
    this.set({ query: "", serviceFilters: {}, services: this.state.presenceServices, selected: null });
    this.navigate("tag");
  }

  async loadInstructions(): Promise<void> {
    const session = this.session;
    const asked = ++this.instructionsAsked;
    const current = () => session === this.session && asked === this.instructionsAsked;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 10000);
    try {
      const instructions = await api.instructions(request.signal);
      if (!current()) return;
      const { text } = instructions;
      if (instructions.planRevision !== this.state.me?.planRevision ||
        !text || typeof text !== "object" || Array.isArray(text) ||
        Object.values(text).some(value => typeof value !== "string")) {
        this.set({ instructions: null, instructionsUnavailable: true });
        return;
      }
      this.set({ instructions, instructionsUnavailable: false });
    } catch {
      if (current()) this.set({ instructions: null, instructionsUnavailable: true });
    } finally {
      clearTimeout(timer);
    }
  }

  async readClock(): Promise<void> {
    const session = this.session;
    const asked = ++this.clockAsked;
    try {
      const { clock } = await api.clock();
      if (session === this.session && asked === this.clockAsked) this.hearClock(clock);
    } catch {
      /* the clock stands still when the contact is gone (LOK-12) */
    }
  }

  /** Everything the page shows, after one of Drift's events. */
  async again(): Promise<void> {
    if (this.state.phase === "left") return;
    if (this.state.phase === "join" && this.state.busy) return;
    const session = this.session;
    await this.refresh();
    if (session !== this.session || this.state.phase !== "app") return;
    if (this.state.route === "tag" || this.readingOffer() || (this.state.route === "papper" && this.state.comparison)) {
      await this.loadServices();
    }
    if (this.state.route === "forare") await this.loadPresence();
  }

  // --- The long poll and the timers ---------------------------------------------------------

  startLoops(): void {
    if (this.looping) return;
    this.looping = true;
    void this.waitLoop();
    this.timers.push(setInterval(() => void this.readClock(), CLOCK_EVERY_MS));
    this.timers.push(setInterval(() => void this.loadKorplan(), KORPLAN_EVERY_MS));
    this.timers.push(
      setInterval(() => {
        if (this.state.route === "forare" && this.state.phase === "app") void this.loadPresence();
      }, DRIVERS_EVERY_MS),
    );
  }

  stopLoops(): void {
    this.looping = false;
    this.waiting?.abort();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  private async waitLoop(): Promise<void> {
    while (this.looping) {
      if (this.state.phase !== "app") {
        await sleep(WAIT_AGAIN_MS);
        continue;
      }
      const session = this.session;
      this.waiting = new AbortController();
      try {
        const answer = await api.wait(this.state.me?.revision ?? 0, this.waiting.signal);
        if (session !== this.session || !this.looping) continue;
        // A replacement run may have fewer events. Even a quiet long poll
        // must check that the phone still belongs to the current run.
        if (answer.changed) await this.again();
        else await this.refresh();
      } catch (error) {
        if (!this.looping) return;
        if (session !== this.session) continue;
        if (error instanceof Problem && (error.status === 401 || error.status === 404)) await this.refresh();
        if (!(error instanceof DOMException && error.name === "AbortError")) await sleep(WAIT_AGAIN_MS);
      }
    }
  }

  // --- Each second: the countdown and the reminders (LOK-41) ---------------------------------

  /** Called each second. Gives the reminder 20 and 10 game minutes before the start, once each
   * per service, with the real time beside it. */
  tick(): void {
    if (this.state.korplan && !this.state.planUnavailable && this.planOutdated()) {
      this.set({ planUnavailable: true });
    }
    const me = this.state.me;
    const seconds = this.clock.seconds();
    if (!me?.service || !me.start || seconds === null || this.clock.mode() !== "running" || !this.state.remindersOn) return;
    const left = countdown(me.start, seconds, this.clock.speed(), true);
    // The driver's participation belongs to exactly one run. Persist just the
    // current day and keep a copy for phones where local storage is unavailable.
    const owner = JSON.stringify([me.driver.id, me.driver.joined, this.clock.gameDay()]);
    if (this.reminders?.owner !== owner) {
      const stored = this.memory.get<ReminderHistory | null>("aviserat", null);
      this.reminders = stored?.owner === owner && stored.fired ? stored : { owner, fired: {} };
    }
    const key = refKey(me.service.service);
    const fired = this.reminders.fired[key] ?? [];
    const due = dueReminder(left.game, fired);
    if (due === null) return;
    this.reminders.fired[key] = [...fired, due];
    this.memory.set("aviserat", this.reminders);
    const text = this.text;
    const real = left.real !== null ? text.remindReal(wholeMinutes(left.real)) : "";
    const remind = me.service.service.kind === "train" ? text.remindTrain : text.remind;
    const body = remind(due, me.service.number, me.start.time, real) + (due === 10 ? ` ${text.remindOpens}` : "");
    this.sound();
    if (this.notifier.allowed()) this.notifier.show(text.app, body);
    else this.set({ sent: null, notice: body });
  }

  async askNotifications(): Promise<void> {
    const session = this.session;
    await this.notifier.ask();
    if (session === this.session) this.set({});
  }

  notificationsAskable(): boolean {
    return this.notifier.askable();
  }

  notificationsAllowed(): boolean {
    return this.notifier.allowed();
  }

  // --- What the driver does -----------------------------------------------------------------

  private async act<T>(work: () => Promise<T>, apply?: (answer: T) => void | Promise<void>): Promise<boolean> {
    const session = this.session;
    this.set({ busy: true, problem: null });
    try {
      const answer = await work();
      if (session !== this.session) return false;
      if (apply) await apply(answer);
      if (session !== this.session) return false;
      this.set({ busy: false });
      return true;
    } catch (error) {
      if (session !== this.session) return false;
      if (error instanceof Problem && error.reason === "stale_revision") {
        this.set({ busy: false, sheet: null, problem: this.say(error) });
        await this.refresh();
        return false;
      }
      if (error instanceof Problem && error.status === 401) {
        this.set({ busy: false });
        await this.refresh();
        return false;
      }
      this.set({ busy: false, problem: this.say(error) });
      return false;
    }
  }

  /** May the driver take a service now: without one, or running after a paper that waits for
   * Trafikledningen, which the planned service then takes the place of (LF16). */
  mayTake(): boolean {
    const service = this.state.me?.service;
    return !service || service.paper === "waiting";
  }

  /** Ta tjänsten: the first one gets it; the other is told it is taken (LOK-40). The paper's
   * number goes with it when it was not the plan's (LOK-19). Instead of a paper that waits,
   * the paper is let go (LF16). */
  async claim(offer: ServiceOffer, paper: string | null = null): Promise<boolean> {
    const session = this.session;
    const done = await this.act(() => api.claim(offer.service, this.state.me?.assignment), async (me) => {
      const current = this.superseded(me) ? this.state.me : me;
      if (!current || !this.sameAssignment(current, me)) return;
      const key = refKey(offer.service);
      if (paper && paper.trim() && paper.trim() !== offer.number) {
        this.remember("papers", "papper", { ...this.state.papers, [key]: paper.trim() });
      }
      this.remember("seen", "sedda", [...this.state.seen.filter((k) => k !== key), key]);
      if (current === me) this.hearClock(me.clock);
      this.set({ me: current, selected: null, sheet: null, showKorplan: false, paper: null, query: "", pages: [], price: null, comparison: null });
      await this.loadKorplan();
    });
    if (session !== this.session) return false;
    if (done) this.navigate("korplan");
    else await this.loadServices();
    return done;
  }

  /** A service from the dispatcher or the lokledare: seen, and to the körplan. */
  acknowledge(): void {
    const key = this.state.me?.service ? refKey(this.state.me.service.service) : null;
    if (key) this.remember("seen", "sedda", [...this.state.seen.filter((k) => k !== key), key]);
    this.navigate("korplan");
  }

  /** Who gave the service, while the driver has not seen it: the dispatcher or the lokledare. */
  givenBy(): ClaimedBy | null {
    const me = this.state.me;
    if (!me?.service || !me.claimed_by || me.claimed_by === "driver") return null;
    return this.state.seen.includes(refKey(me.service.service)) ? null : me.claimed_by;
  }

  /** Släpp tjänsten, anywhere (LOK-25). On the line, the dispatcher gets the alarm (LOK-35). */
  async release(then: Then | null = null): Promise<boolean> {
    if (then === "leave") return this.leave();
    const session = this.session;
    let released = false;
    const done = await this.act(() => api.release(this.state.me?.assignment), async (me) => {
      if (this.superseded(me) && this.state.me?.service) return;
      released = true;
      if (!this.superseded(me)) this.set({ me, korplan: null, sheet: null, showKorplan: false });
      if (then === "pause") {
        const paused = await api.profile({ state: "pause" }, me.assignment);
        if (session === this.session && !this.superseded(paused)) this.set({ me: paused });
      }
    });
    if (!done || !released || this.state.me?.service) return false;
    this.navigate(then === "pause" ? "forare" : "tag");
    if (then !== "pause") await this.loadServices();
    return true;
  }

  async checkIn(place: string, track: string | null): Promise<boolean> {
    const session = this.session;
    return this.act(() => api.checkIn(place, track?.trim() || null, this.state.me?.assignment), async (me) => {
      if (this.superseded(me)) return;
      this.set({ me, sheet: null });
      await this.loadKorplan();
      if (session === this.session && this.state.route === "forare") await this.loadPresence();
    });
  }

  /** Framme (LOK-04, LOK-39): at the last call the service is done. */
  async framme(call: string): Promise<boolean> {
    const session = this.session;
    const plan = this.state.korplan;
    if (!plan || this.planOutdated()) return false;
    const context = plan.arrivals?.context;
    return this.act(() => api.framme(call, context), async (me) => {
      if (this.superseded(me) || (context && context !== this.state.korplan?.arrivals?.context)) {
        await this.refresh();
        return;
      }
      if (!context) this.remember("framme", "framme", [...this.state.framme, legacyArrivalKey(plan, call)].slice(-50));
      this.set({ me });
      await this.loadKorplan();
      if (session === this.session && !me.service) this.navigate("tag");
    });
  }

  /** Försenad, Står på linjen, Behöver hjälp or Loket krånglar (LOK-23). */
  async send(kind: MessageKind): Promise<boolean> {
    const before = this.state.me;
    return this.act(() => api.send(kind, before?.assignment), (sent) => {
      if (before && (!this.state.me || !this.sameAssignment(before, this.state.me))) return;
      this.set({ sent, sheet: null, notice: this.text.sent(this.text.kinds[kind], sent.model_time) });
    });
  }

  async readMapChoice(): Promise<void> {
    if (this.state.mapFeedback === "unknown" && !this.state.busy) await this.act(() => this.refresh());
  }

  async profile(change: Profile): Promise<boolean> {
    const assignment = change.state || change.clear_state || change.show_on_map != null
      ? this.state.me?.assignment : undefined;
    const sharing = change.show_on_map != null;
    if (sharing && (!assignment || this.state.busy || this.state.mapFeedback === "unknown")) return false;
    const driver = this.state.me?.driver.id;
    const session = this.session;
    let unconfirmed = false;
    const done = await this.act(async () => {
      try {
        const me = await api.profile(change, assignment);
        if (sharing && (me.driver.id !== driver || me.assignment !== assignment ||
            me.show_on_map !== change.show_on_map)) throw new Problem("", 502);
        return me;
      } catch (error) {
        // A lost answer can mean the choice was saved. Read back, never replay.
        if (sharing && session === this.session && error instanceof Problem &&
            (!error.status || error.status === 408 || error.status >= 500)) {
          unconfirmed = true;
          this.set({ mapFeedback: "unknown" });
          await this.refresh();
          return null;
        }
        throw error;
      }
    }, async (me) => {
      if (!me) return;
      // The driver's event counter does not change on a profile edit. Invalidate
      // earlier reads as well as the usual superseded traffic revisions.
      if (sharing) this.refreshAsked++;
      if (this.superseded(me) || (sharing && me.assignment !== this.state.me?.assignment)) {
        if (sharing) this.set({ mapFeedback: "unknown" });
        await this.refresh();
      } else this.set(sharing ? { me, mapFeedback: null } : { me });
      if (this.state.route === "forare" && (change.state || change.clear_state)) await this.loadPresence();
      if (change.name || change.level) await this.keepCard();
    });
    return done && !unconfirmed;
  }

  /** One revision at a time, never retry a stale write with another account's settings.
   * ID being offline must not undo changes that already succeeded at the meet. */
  keepCard(photoChanged = false): Promise<void> {
    const session = this.session;
    const driver = this.state.me?.driver;
    if (!driver?.linked || !this.state.card) return Promise.resolve();
    const current = () => session === this.session && this.state.me?.driver.id === driver.id;
    this.cardWrites = this.cardWrites.then(async () => {
      const card = this.state.card;
      if (!current() || !card) return;
      try {
        const saved = await api.keepCard({
          driver: driver.id, profile_key: card.profile_key,
          language: this.state.language, photo_changed: photoChanged,
        });
        if (current()) this.set({ card: saved, cardError: false });
      } catch {
        if (current()) this.set({ card: null, cardError: true });
      }
    });
    return this.cardWrites;
  }

  changeLanguage(language: Language): Promise<void> {
    this.setLanguage(language);
    return this.keepCard();
  }

  private async updatePhoto(me: DriverMe): Promise<void> {
    if (this.superseded(me)) await this.refresh();
    else this.set({ me });
    return this.keepCard(true);
  }

  async photo(picture: Blob | Promise<Blob>): Promise<boolean> {
    const session = this.session;
    const photo = await picture;
    if (session !== this.session) return false;
    return this.act(() => api.photo(photo), me => this.updatePhoto(me));
  }

  async removePhoto(): Promise<boolean> {
    return this.act(api.removePhoto, me => this.updatePhoto(me));
  }

  /** Lämna träffen: the service goes, the driver is gone from the others' lists, and the phone
   * forgets the driver. The code stays, to come in again. */
  async leave(): Promise<boolean> {
    this.nextSession();
    if (!(await this.act(() => api.leave(this.state.me?.assignment)))) return false;
    this.nextSession();
    // Leaving the meet does not sign out of the other apps. Hide the profile until
    // the person chooses to come back, and offer a way to sign out on a shared device.
    const personal = !!this.state.hub?.person;
    this.set({ card: null, cardError: false, hub: personal ? null : this.state.hub });
    this.clearDriver(personal ? "left" : "join");
    return true;
  }

  async signOut(): Promise<void> {
    if (this.state.phase !== "left" || this.state.busy) return;
    await this.act(api.logout, ({ logout_url }) => window.location.replace(logout_url || BASE));
  }

  // --- Efter pappret (LOK-13, LOK-29, LOK-33) -------------------------------------------------

  /** Photos of the paper's pages, at most four: each drawn anew in the phone, without the
   * camera's data, before anything is sent. Then the price for them. */
  async addPages(files: File[]): Promise<void> {
    const session = this.session;
    const room = PAPER_PAGES - this.state.pages.length;
    const chosen = files.filter((file) => file.type.startsWith("image/") || !file.type);
    this.set({ problem: chosen.length > room ? this.text.pagesMax(PAPER_PAGES) : null });
    const drawn: Page[] = [];
    for (const file of chosen.slice(0, Math.max(0, room))) {
      try {
        drawn.push(await this.redraw(file));
        if (session !== this.session) return;
      } catch {
        if (session !== this.session) return;
        this.set({ problem: this.text.photoBad });
      }
    }
    if (!drawn.length && chosen.length) return;
    this.set({ pages: [...this.state.pages, ...drawn].slice(0, PAPER_PAGES), price: null, comparison: null });
    await this.loadPrice();
  }

  removePage(index: number): void {
    this.set({ pages: this.state.pages.filter((_, i) => i !== index), problem: null, price: null, comparison: null });
    void this.loadPrice();
  }

  /** The price before reading (TOKEN-14): for the pages chosen, or for one page before any,
   * so that the driver knows before photographing whether the paper can be read. */
  async loadPrice(): Promise<void> {
    if (this.state.me?.service || this.state.comparison) return;
    const pages = Math.max(1, this.state.pages.length);
    const asked = ++this.priceAsked;
    try {
      const price = await api.paperPrice(pages);
      if (asked === this.priceAsked) this.set({ price });
    } catch (error) {
      if (asked === this.priceAsked) this.set({ price: null, problem: this.say(error) });
    }
  }

  /** Läs pappret (LOK-29): the photos with the price the driver saw. The reading becomes the
   * driver's service, waiting for Trafikledningen (LOK-13), and the planned services nearest
   * its start come with it (LF16): the page shows them first. */
  async readPaper(front = false): Promise<boolean> {
    const session = this.session;
    const { pages, price, me } = this.state;
    if (!pages.length || !price?.ready || this.state.reading || me?.service) return false;
    if (price.terms && price.pages !== pages.length) return false;
    if (front && (!price.terms || pages.length !== 1)) return false;
    this.set({ busy: true, reading: true, problem: null });
    try {
      if (front) {
        const comparison = await api.compareFront(pages[0]!.picture, price.price, price.terms!);
        if (session !== this.session) return false;
        if (pages !== this.state.pages || comparison.planRevision !== this.state.me?.planRevision) {
          this.set({ busy: false, reading: false, problem: this.text.planChanged });
          return false;
        }
        this.priceAsked++;
        this.set({ comparison, busy: false, reading: false, price: null, query: "" });
        void this.loadServices();
        return true;
      }
      await api.readPaper(pages.map((page) => page.picture), price.price, price.terms);
      if (session !== this.session) return false;
      this.set({ busy: false, reading: false, pages: [], price: null, showKorplan: false });
      await this.refresh();
      return session === this.session;
    } catch (error) {
      if (session !== this.session) return false;
      const changed = error instanceof Problem && error.reason === "paper_terms";
      this.set({ busy: false, reading: false, problem: changed ? this.text.changedPrice : this.say(error, this.text.paperErrors) });
      if (error instanceof Problem && [401, 404].includes(error.status)) await this.refresh();
      else if (error instanceof Problem && error.reason === "one_service") await this.refresh();
      else if (error instanceof Problem && [402, 403, 409].includes(error.status)) {
        this.set({ price:null });
        await this.loadPrice();
      }
      return false;
    }
  }

  closeComparison(list: boolean): void {
    const number = this.state.comparison?.number;
    this.set({ comparison: null, pages: [], price: null, problem: null });
    if (list) {
      this.paperHint(number ?? null);
      this.navigate("tag");
      void this.loadServices("");
    } else {
      void this.loadPrice();
    }
  }

  /** What the price says when it cannot be read: the English for what the app knows, else the
   * hub's own words. */
  priceProblem(price: PaperPrice | null): string | null {
    if (!price || price.ready) return null;
    const text = this.text;
    const short = price.paid_by && price.available !== null && price.available !== undefined && price.available < price.price;
    if (!text.hubFirst && short) return text.shortOf(price.available ?? 0, price.price);
    if (!text.hubFirst && needsLogin(price)) return text.logInFirst;
    return price.message || (short ? text.shortOf(price.available ?? 0, price.price) : text.failed);
  }

  /** Logging in with TrainMeet ID would let the paper be read: the driver's own tokens pay
   * (hub/paper_reading.py LOG_IN), and the hub offers the login. */
  offersLogin(price: PaperPrice | null): boolean {
    return Boolean(price && !price.ready && needsLogin(price) && this.state.hub?.id_login && !this.state.hub.person);
  }

  // --- The phone's own choices --------------------------------------------------------------

  private remember<K extends "papers" | "seen" | "framme">(field: K, key: string, value: LokState[K]): void {
    this.memory.set(key, value);
    this.set({ [field]: value } as Partial<LokState>);
  }

  setLanguage(language: Language): void {
    this.memory.set("sprak", language);
    const sent = this.state.sent;
    const text = TEXT[language];
    this.set({ language, notice: sent ? text.sent(text.kinds[sent.kind], sent.model_time) : this.state.notice });
  }

  setTheme(theme: Theme): void {
    this.memory.set("tema", theme);
    this.set({ theme });
  }

  setReminders(on: boolean): void {
    this.memory.set("paminnelser", on);
    this.set({ remindersOn: on });
    if (on && this.notifier.askable()) void this.askNotifications();
  }

  open(sheet: Sheet): void {
    this.set({ sheet, problem: null });
  }

  select(offer: ServiceOffer | null): void {
    this.set({ selected: offer, problem: null });
    if (offer) this.navigate("tjanst");
  }

  filterServices(serviceFilters: LokState["serviceFilters"]): void {
    this.set({ serviceFilters });
  }

  dismiss(): void {
    this.set({ notice: null, sent: null, problem: null });
  }

  /** The paper's number did not match: look by the start time, and keep the number (LOK-19). */
  paperHint(number: string | null): void {
    this.set({ paper: number && number.trim() ? number.trim() : null });
  }

  seeKorplan(): void {
    this.set({ showKorplan: true });
  }

  /** Paths are /lokforaren/<route>; the hub gives the app's page for each of them. */
  navigate(route: Route, replace = false): void {
    if (route === this.state.route && !replace) return;
    this.set({ route, sheet: null, problem: null });
    if (typeof history === "undefined" || typeof location === "undefined") return;
    const path = BASE + route;
    if (location.pathname === path) return;
    if (replace) history.replaceState(null, "", path + location.hash);
    else history.pushState(null, "", path);
    if (typeof window !== "undefined") window.scrollTo?.(0, 0);
  }

  /** The route the address names, when the driver goes back or forward. */
  follow(pathname: string): void {
    const route = routeOf(pathname);
    if (route) this.set({ route, sheet: null });
  }

  /** The paper's number the driver searched for, beside the plan's (LOK-19). */
  paperOf(offer: ServiceOffer | null | undefined): string | null {
    return offer ? (this.state.papers[refKey(offer.service)] ?? null) : null;
  }
}

/** The driver's own tokens pay and the driver is not logged in (PaperPrice.log_in, LOK-33). */
export function needsLogin(price: PaperPrice): boolean {
  return !price.ready && price.log_in;
}

/** The paper Trafikledningen has just decided on: approved, or rejected with the reason. */
export function paperDecided(before: PaperService | null | undefined, after: PaperService | null | undefined): PaperService | null {
  if (!before || before.status !== "waiting" || !after || after.paper !== before.paper) return null;
  return after.status === "approved" || after.status === "rejected" ? after : null;
}

export function routeOf(pathname: string): Route | null {
  const part = pathname.startsWith(BASE) ? pathname.slice(BASE.length).split("/")[0] : "";
  return ROUTES.find(route => route === part) ?? null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
