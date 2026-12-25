import { useDriverIcons, DeladeSpar, ShareCode, clockText, ENGLISH, hub, leaderSilent, LOGIN_FRAGMENT, nextHappenings, numbers, SWEDISH, trafficOf, type Leg, type Now, type Package, type Participant, type Weekday, type Words } from "@trainmeet/hubben";
import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { usePackage } from "./usePackage";
import { keepMapFocus, type MapFocus } from "./mapFocus";
import { IdLogIn } from "./StartPage";
import { HelaBanan } from "./HelaBanan";
import { useLineView } from "./useLineView";
import { Tidtabell } from "./Tidtabell";

// Deltagarna (DELT-01–DELT-20): the page everyone sees without logging in, telephone first and
// two columns on a computer. The clock, the line and the next happenings come from Drift's open
// API, as on the screens (H72). Over the internet, without logging in, only the traffic: no
// Dela träffen, no Anslut din TMBox and no Wi-Fi (S8). Swedish and English first (DELT-14),
// light and dark after the phone (DELT-12).

export type Language = "sv" | "en";

/** The page's language: Swedish for a Swedish browser, English for the rest (DELT-14). */
export function languageOf(languages: readonly string[]): Language {
  return languages.some((language) => language.toLowerCase().startsWith("sv")) ? "sv" : "en";
}

const DAYS: Record<Language, Record<Weekday, string>> = {
  sv: { mon: "Måndag", tue: "Tisdag", wed: "Onsdag", thu: "Torsdag", fri: "Fredag", sat: "Lördag", sun: "Söndag" },
  en: { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" },
};

export const TEXT = {
  sv: {
    title: "Träffen",
    live: "Live",
    loading: "Hämtar träffen",
    checkingAccess: "Kontrollerar vilka uppgifter du får se …",
    checkingLogin: "Väntar på besked om inloggningen.",
    reconnecting: "Återansluter",
    pausedUpdates: "Trafiken uppdateras inte",
    last: "Senast bekräftad tid",
    noMeet: "Ingen träff körs just nu.",
    noMeetHint: "Sidan visar träffen så fort den har startat.",
    running: (speed: number) => `Går · ×${speed}`,
    stopped: "Står still",
    day: (day: string, game: number) => `${day} · dag ${game}`,
    share: "Dela träffen",
    onTheLine: "På banan nu",
    lastView: (time: string) => `Banan kl. ${time}`,
    swipe: "svep i sidled",
    chooseTrain: "Välj tåg",
    showTrain: "Visa tåg",
    stationTrains: "Tåg inne på driftplatserna",
    track: "spår",
    yardCount: (n: number) => `${n} tåg`,
    missingTrain: "Tågnumret syns inte på banan just nu.",
    noMap: "Det gick inte att hämta banan. Sidan försöker igen.",
    happenings: "Nästa händelser",
    planned: (time: string) => `Planerat från ${time}`,
    noUpdates: "Inga händelser i senaste beskedet.",
    jump: "Händelser",
    showAll: (total: number) => `Visa alla ${total}`,
    showTwo: "Visa bara de två närmaste",
    wholeLine: "hela banan",
    nothing: "Inget händer de närmaste tre timmarna.",
    connect: "Anslut din TMBox",
    onlyTraffic: "Du ser trafiken. Namn, foton och träffens Wi-Fi visas på träffens nät eller när du är inloggad.",
    logIn: "Logga in",
    pin: "Hubbens PIN-kod",
    code: "Engångskod från trafikledningen",
    useCode: "Jag har en engångskod",
    idLogIn: "Logga in med TrainMeet ID",
    idFailed: "Inloggningen med TrainMeet ID gick inte. Försök igen.",
    again: (name: string) => `Logga in igen som ${name}`,
    againNote: "Utan internet: biljetten från TrainMeet ID gäller i 30 dagar på den här Pi:n. En roll som tas bort i TrainMeet ID gäller här tills biljetten går ut eller Pi:n får internet.",
    usePin: "Jag har hubbens PIN-kod",
    toDrift: "Till driften",
    close: "Stäng",
    shareHint: "Visa koden för den som står bredvid.",
    wifiQr: "1 · Wi-Fi",
    meetQr: "2 · Träffen",
    waitQr: "Väntar på kod",
    noWifi: "Träffens Wi-Fi har inte lagts in ännu.",
    link: "Länk till träffen",
    copy: "Kopiera",
    copied: "Kopierad",
    selected: "Länken är markerad. Välj Kopiera i enhetens meny.",
    copyManually: "Markera länken och välj Kopiera i enhetens meny.",
    linkBoth: "Länken fungerar på träffnätet och via internet.",
    linkHere: "Länken fungerar på träffens nät.",
    connectOrder: "tre steg, i den här ordningen",
    step1: "Koppla boxen till träffens Wi-Fi",
    network: (name: string) => `Nätverk ${name}`,
    password: (password: string) => `lösenord ${password}`,
    open: "öppet nät, inget lösenord",
    askWifi: "Fråga trafikledningen om träffens Wi-Fi.",
    step2: "Boxen hittar hubben själv",
    step2Text: "Hubben annonserar sig på träffnätet; ingen adress eller kod behövs. Boxen visar sin egen kod på displayen.",
    step3: "Trafikledaren tilldelar driftplats",
    step3Text: "Boxen hamnar under Väntar i Klienter och börjar arbeta när den fått driftplats och sida.",
    noBox: "Ingen box till hands? Kör den i webbläsaren på mobilen, iPaden eller datorn. Trafikledningen ger dig koden.",
    webBox: "TMBox i webbläsaren",
    words: SWEDISH,
  },
  en: {
    title: "The meet",
    live: "Live",
    loading: "Loading the meet",
    checkingAccess: "Checking which details you can see …",
    checkingLogin: "Checking your sign-in status.",
    reconnecting: "Reconnecting",
    pausedUpdates: "No traffic updates",
    last: "Last confirmed time",
    noMeet: "No meet is running just now.",
    noMeetHint: "The page shows the meet as soon as it has started.",
    running: (speed: number) => `Running · ×${speed}`,
    stopped: "Stopped",
    day: (day: string, game: number) => `${day} · day ${game}`,
    share: "Share the meet",
    onTheLine: "On the line now",
    lastView: (time: string) => `Layout at ${time}`,
    swipe: "swipe sideways",
    chooseTrain: "Choose train",
    showTrain: "Show train",
    stationTrains: "Trains at stations",
    track: "track",
    yardCount: (n: number) => n === 1 ? "1 train" : `${n} trains`,
    missingTrain: "The train number is not visible on the layout right now.",
    noMap: "Could not load the track layout. This page will try again.",
    happenings: "Next events",
    planned: (time: string) => `Scheduled from ${time}`,
    noUpdates: "No events in the last update.",
    jump: "Events",
    showAll: (total: number) => `Show all ${total}`,
    showTwo: "Show only the next two",
    wholeLine: "the whole line",
    nothing: "Nothing happens in the next three hours.",
    connect: "Connect your TMBox",
    onlyTraffic: "You see the traffic. Names, photos and the meet's Wi-Fi are shown on the meet's network or when you are logged in.",
    logIn: "Log in",
    pin: "The hub's PIN",
    code: "One-time code from the dispatchers",
    useCode: "I have a one-time code",
    idLogIn: "Log in with TrainMeet ID",
    idFailed: "Logging in with TrainMeet ID did not work. Try again.",
    again: (name: string) => `Log in again as ${name}`,
    againNote: "Without internet: the ticket from TrainMeet ID holds for 30 days on this Pi. A role taken away in TrainMeet ID holds here until the ticket runs out or the Pi has internet.",
    usePin: "I have the hub's PIN",
    toDrift: "To operations",
    close: "Close",
    shareHint: "Show the code to the one next to you.",
    wifiQr: "1 · Wi-Fi",
    meetQr: "2 · The meet",
    waitQr: "Waiting for code",
    noWifi: "The meet's Wi-Fi has not been entered yet.",
    link: "Link to the meet",
    copy: "Copy",
    copied: "Copied",
    selected: "The link is selected. Choose Copy from your device’s menu.",
    copyManually: "Select the link and choose Copy from your device’s menu.",
    linkBoth: "The link works on the meet's network and over the internet.",
    linkHere: "The link works on the meet's network.",
    connectOrder: "three steps, in this order",
    step1: "Connect the box to the meet's Wi-Fi",
    network: (name: string) => `Network ${name}`,
    password: (password: string) => `password ${password}`,
    open: "open network, no password",
    askWifi: "Ask the dispatcher for the meet's Wi-Fi.",
    step2: "The box finds the hub by itself",
    step2Text: "The hub announces itself on the meet's network; no address or code is needed. The box shows its own code on its display.",
    step3: "The dispatcher gives it a place",
    step3Text: "The box waits under Väntar in Klienter and starts working when it has a place and a side.",
    noBox: "No box at hand? Run it in the browser on your phone, iPad or computer. The dispatcher gives you the code.",
    webBox: "TMBox in the browser",
    words: ENGLISH as Words,
  },
};

type Text = (typeof TEXT)["sv"];

export type DeltagareProps = {
  now: Now | null;
  nowStatus?: "loading" | "ready" | "stale";
  elapsedMs: number;
  message: string;
  language?: Language;
  /** Given in tests; the page reads it from the hub itself. */
  initial?: { participant: Participant; pkg: Package | null };
  /** Changes as soon as the hub changes this browser's authentication state. */
  accessKey?: string | number | boolean | null;
  /** Do not ask with the old session while a logout is pending. */
  checkingLogin?: boolean;
  showLogin?: Ref<() => void>;
  onLogIn: (pin: string) => void;
  /** Engångskoden från trafikledningen (H56). */
  onLogInWithCode?: (code: string) => void;
  /** The hub logs in with TrainMeet ID (#78). */
  idLogin?: boolean;
  /** On the meet's Pi: whose ticket from ID this browser has, and Logga in igen (KONTO-11). */
  ticketName?: string | null;
  onLogInAgain?: () => void;
};

/** Only the newest access read may change the page. A response started before login must not
 * put the participant back in the anonymous state (#488). */
export class ParticipantReads {
  private pending?: AbortController;

  get busy() { return !!this.pending; }

  async read(read: (signal: AbortSignal) => Promise<Participant>, write: (participant: Participant) => void, unavailable: () => void = () => {}): Promise<void> {
    this.cancel();
    const request = new AbortController();
    this.pending = request;
    // A stalled recheck must not keep an old password or QR code visible.
    const timeout = setTimeout(() => {
      if (this.pending !== request) return;
      this.cancel();
      unavailable();
    }, 5000);
    let found: Participant;
    try {
      found = await read(request.signal);
    } catch {
      if (!request.signal.aborted) unavailable();
      return;
    } finally {
      clearTimeout(timeout);
      if (this.pending === request) this.pending = undefined;
    }
    if (request.signal.aborted) return;
    if (typeof found?.full !== "boolean") return unavailable();
    write(found);
  }

  cancel(): void {
    this.pending?.abort();
    this.pending = undefined;
  }
}

// Keep the start of the notice below the sticky header. At 200% text the
// next control can still be partly outside the viewport when Tab reaches it.
function revealAccessTarget(target: HTMLElement) {
  const header = document.querySelector(".tm-sidhuvud");
  const visibleTop = (header?.getBoundingClientRect().bottom ?? 0) + 8;
  const rect = target.getBoundingClientRect();
  const top = Math.max(visibleTop, Math.min(rect.top, window.innerHeight - rect.height - 8));
  if (top !== rect.top) window.scrollBy({ top: rect.top - top, behavior: "instant" });
  return { target, top: target.getBoundingClientRect().top, y: window.scrollY, width: window.innerWidth };
}

type LoginChoice = { access: DeltagareProps["accessKey"]; withCode: boolean };

export function DeltagarePage(props: DeltagareProps) {
  // The line is public (S8). Keep it during a change of login. A new run,
  // version or driftändring still invalidates it in usePackage.
  const line = usePackage(props.initial ? null : props.now, props.now?.run_key ?? "");
  // When the very first traffic picture arrives we remount below, even if
  // the visitor has already opened the login. Carry only the choice of field.
  const [early, remember] = useState<LoginChoice | null>(null);
  const waiting = !props.now;
  useLayoutEffect(() => {
    if (!waiting) remember(null);
  }, [waiting]);
  // Drop the open sheet and its contents on the very render that changes access or meet.
  return <ParticipantView key={JSON.stringify([props.now?.meet_id, props.accessKey])} {...props} line={line}
    firstChoice={early?.access === props.accessKey ? early?.withCode : undefined}
    remember={waiting ? remember : undefined} />;
}

type ParticipantProps = DeltagareProps & {
  line: ReturnType<typeof usePackage>;
  firstChoice?: boolean;
  remember?: (choice: LoginChoice) => void;
};

// A wrapped sticky header can cover a control that the browser considers visible.
function revealControl(target: Element) {
  const header = document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().bottom ?? 0;
  const { top, bottom } = target.getBoundingClientRect();
  // Scroll just enough for the outline. For a row taller than the available
  // space, show its number first and leave the rest to the reader.
  const shift = Math.min(top - header - 8, Math.max(0, bottom + 8 - window.innerHeight));
  if (shift) window.scrollBy({ top: shift, behavior: "instant" });
  return window.scrollY;
}

function ParticipantView({
  now, nowStatus = "ready", elapsedMs, message,
  language = languageOf(typeof navigator === "undefined" ? ["sv"] : navigator.languages ?? [navigator.language]),
  initial, line, showLogin, accessKey, checkingLogin, firstChoice, remember, onLogIn, onLogInWithCode,
  idLogin = false, ticketName = null, onLogInAgain,
}: ParticipantProps) {
  const t = TEXT[language];
  const quiet = leaderSilent(now);
  const stale = nowStatus !== "ready" || quiet;
  const [participant, setParticipant] = useState<Participant | null>(initial?.participant ?? null);
  const [sheet, setSheet] = useState<"share" | "connect" | null>(null);
  const showingCodes = useEffectEvent(() => sheet !== null);
  const readAccess = useRef<(() => void) | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const openSheet = (next: "share" | "connect") => {
    if (checkingLogin || !participant?.full) return;
    // A mobile network change need not fire an event. Show only the close
    // button until this opening has its own answer from the hub (S8).
    setSheet(next);
    if (!initial) {
      setCheckingAccess(true);
      readAccess.current?.();
    }
  };
  // Both ways in use the same form. A repeated request focuses the current
  // input without resetting the choice of one-time code or submitting it.
  const [loginRequest, openLogin] = useReducer((n: number) => n + 1, 0, () =>
    firstChoice !== undefined || (typeof window !== "undefined" && (window.location.hash === LOGIN_FRAGMENT ||
      new URLSearchParams(window.location.search).has("inloggning"))) ? 1 : 0);
  const [withCode, setWithCode] = useState(firstChoice ?? false);
  useLayoutEffect(() => {
    if (loginRequest) remember?.({ access: accessKey, withCode });
  }, [loginRequest, remember, accessKey, withCode]);
  useEffect(() => {
    const follow = () => { if (window.location.hash === LOGIN_FRAGMENT) openLogin(); };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useImperativeHandle(showLogin, () => openLogin, [openLogin]);
  const { failed } = line;
  const pkg = initial ? initial.pkg : line.pkg;
  const focusNotice = useRef(false);

  useEffect(() => {
    if (initial) return;
    if (checkingLogin) {
      setSheet(null);
      setParticipant(null);
      setCheckingAccess(false);
      return;
    }
    const reads = new ParticipantReads();
    let lastRead: number | null = null;
    const closeForAccessLoss = () => {
      // Offline can arrive before Enter, or while the dialog is open.
      // Only replace focus that would disappear with these controls.
      focusNotice.current = !document.hidden && (showingCodes()
        || !!document.activeElement?.matches("#dela-traffen, #snabb-anslut, #anslut-box"));
      setSheet(null);
    };
    const hide = () => {
      reads.cancel();
      lastRead = null;
      setCheckingAccess(false);
      setParticipant(null);
      closeForAccessLoss();
    };
    const read = () => {
      // A local Pi can still answer on the meet network without internet.
      if (document.hidden) return hide();
      lastRead = performance.now();
      void reads.read(hub.participant, (found) => {
        setCheckingAccess(false);
        setParticipant(found);
        if (!found.full) closeForAccessLoss();
      }, hide);
    };
    readAccess.current = read;
    read();
    // Some mobile browsers give no signal at all when switching to mobile data.
    // Recheck the open sheet or lost contact on the next tick, even
    // when the Pi is on a Wi-Fi with no internet.
    const timer = window.setInterval(() => {
      if (!reads.busy && (lastRead === null || showingCodes() || performance.now() - lastRead >= 30000)) read();
    }, 6000);
    // A phone can change network without ever reporting "offline". Invalidate
    // the old answer first, including a page restored from the back/forward cache.
    const recheck = () => {
      hide();
      read();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) recheck(); };
    const network = (navigator as Navigator & { connection?: EventTarget }).connection;
    network?.addEventListener("change", recheck);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    window.addEventListener("offline", hide);
    window.addEventListener("online", recheck);
    document.addEventListener("visibilitychange", read);
    return () => {
      readAccess.current = null;
      window.clearInterval(timer);
      network?.removeEventListener("change", recheck);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("offline", hide);
      window.removeEventListener("online", recheck);
      document.removeEventListener("visibilitychange", read);
      reads.cancel();
    };
  }, [initial, checkingLogin]);

  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = language;
    return () => { document.documentElement.lang = previous; };
  }, [language]);

  const full = participant?.full ?? false;
  const login = useRef<HTMLElement>(null);
  function revealAccessFocus({ currentTarget, target, relatedTarget }: React.FocusEvent<HTMLElement>) {
    // Capture focus immediately. When access changes, the listener for the
    // new layout may not be attached yet. Leave pointer presses alone.
    const fromNotice = relatedTarget === currentTarget && target.matches(":focus-visible");
    if (target === currentTarget || fromNotice) reading.current = revealAccessTarget(target);
  }
  useLayoutEffect(() => {
    // With a map on screen the clock above it can change independently.
    const focus = reading.current;
    if (focus && !document.hidden && focus.y === window.scrollY && focus.target === document.activeElement &&
        focus.target instanceof HTMLElement && login.current?.contains(focus.target) && !focus.target.matches(":active")) {
      reading.current = revealAccessTarget(focus.target);
    }
  }, [stale]);
  useLayoutEffect(() => {
    // The section stays mounted even if the next check restores the button.
    const notice = login.current;
    if (notice && focusNotice.current && !sheet && !full && !checkingLogin && !document.hidden) {
      notice.focus({ preventScroll: true });
    }
    focusNotice.current = false;
  }, [sheet, full, checkingLogin]);
  useLayoutEffect(() => {
    if (!loginRequest) return;
    const field = login.current?.querySelector("input");
    if (!field) return;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
    // A direct link focuses the field before the first map or focus listener.
    if (field === document.activeElement) reading.current = revealAccessTarget(field);
  }, [loginRequest]);
  // The notice, the line and the timetable all arrive above the login.
  // Remember a visible control, never a field the reader left off screen.
  const reading = useRef<MapFocus | null>(null);
  useLayoutEffect(() => {
    const page = login.current?.closest(".deltagarsida");
    if (page) return keepMapFocus(page, "#deltagare-handelser, #fler-handelser, .deltagare-anslut", reading);
  }, [!!pkg, full]);

  const timetableFocus = useRef<{ target: Element; y: number } | null>(null);
  function showFocus(target: Element) {
    timetableFocus.current = null;
    if (!target.matches(":is(button, summary, .tidtabell-sok input):focus-visible") ||
        target.matches(":active") || target.closest("dialog")) return;
    const y = revealControl(target);
    if (target.closest(".tidtabell")) timetableFocus.current = { target, y };
  }
  // The clock and events can change height when the connection changes.
  // Leave the reader alone if they scrolled away or chose another control.
  useLayoutEffect(() => {
    const focus = timetableFocus.current;
    if (focus && !document.hidden && focus.target === document.activeElement && focus.y === window.scrollY)
      focus.y = revealControl(focus.target);
  }, [stale, full]);
  return (
    <div className="deltagarsida" lang={language} onFocusCapture={event => showFocus(event.target)}>
      <section className="kort deltagare-klocka" aria-labelledby="deltagare-traff">
        {(now || nowStatus !== "ready") && (
          <p className="liten deltagare-live" role="status" data-waiting={stale}>
            {nowStatus === "stale" ? t.reconnecting : nowStatus === "loading" ? t.loading
              : quiet ? t.pausedUpdates : <><span className="prick" aria-hidden="true" /> {t.live}</>}
          </p>
        )}
        <h1 id="deltagare-traff">{now?.name ?? t.title}</h1>
        {now ? (
          <>
            <p className="stor-klocka" aria-live="off">
              {clockText(now, stale ? 0 : elapsedMs)}
            </p>
            <p className="liten">
              <span data-running={!stale && now.clock.running}>{stale ? t.last : now.clock.running ? t.running(now.clock.speed) : t.stopped}</span>{" "}
              {t.day(DAYS[language][now.traffic_day], now.game_day)}
            </p>
          </>
        ) : nowStatus === "ready" && (
          <>
            <p id="deltagare-ingen">{t.noMeet}</p>
            <p className="liten">{t.noMeetHint}</p>
          </>
        )}
        {(full || now) && (
          <p className="knapprad deltagare-val">
            {now && (
              <button id="visa-handelser" type="button" className="tm-knapp" onClick={() => {
                const heading = document.getElementById("deltagare-handelser");
                heading?.focus({ preventScroll: true });
                heading?.scrollIntoView({ block: "center" });
              }}>{t.jump}</button>
            )}
            {full && (
              <>
                <button id="dela-traffen" type="button" className="tm-knapp" onClick={() => openSheet("share")}>
                  {t.share}
                </button>
                <button id="snabb-anslut" className="tm-knapp primar" type="button" aria-label={t.connect} onClick={() => openSheet("connect")}>
                  TMBox
                </button>
              </>
            )}
          </p>
        )}
      </section>

      {now && pkg && <TrafficLine showDrivers={full && !checkingLogin && !checkingAccess} now={now} pkg={pkg} t={t} language={language} elapsedMs={elapsedMs} stale={stale} />}
      {now && !pkg && failed && <p role="status">{t.noMap}</p>}
      {now && <Happenings now={now} pkg={pkg} t={t} stale={stale}>
        {pkg && <Tidtabell key={JSON.stringify([now.run_key, now.game_day, now.traffic_day, now.version, now.switch_revision])}
          now={now} pkg={pkg} language={language} stale={stale} />}
      </Happenings>}

      <section className="kort deltagare-anslut" ref={login} tabIndex={-1} onFocus={revealAccessFocus}
        aria-labelledby={checkingLogin ? undefined : full ? "anslut-box" : "bara-trafiken"}>
        {checkingLogin ? <p role="status">{t.checkingLogin}</p> : full ? (
          <button id="anslut-box" type="button" className="tm-knapp primar bred" onClick={() => openSheet("connect")}>
            {t.connect}
          </button>
        ) : (
          <p id="bara-trafiken">{t.onlyTraffic}</p>
        )}
        {checkingLogin ? null : participant?.logged_in ? (
          <p className="lankar">
            <a href="/drift">{t.toDrift}</a>
          </p>
        ) : loginRequest || ticketName ? (
          <>
            <LogIn t={t} message={message} onLogIn={onLogIn} onLogInWithCode={onLogInWithCode}
              withCode={withCode} onSwitch={() => setWithCode(!withCode)} />
            {idLogin && <IdLogIn language={language} label={t.idLogIn} failedText={t.idFailed} ticketName={ticketName} againLabel={t.again} againNote={t.againNote} onAgain={onLogInAgain} />}
          </>
        ) : (
          <button id="deltagare-logga-in" type="button" className="tm-knapp" onClick={openLogin}>
            {t.logIn}
          </button>
        )}
      </section>

      {sheet && !checkingLogin && participant?.full && (
        <Sheet title={sheet === "share" ? t.share : t.connect} subtitle={sheet === "share" ? t.shareHint : t.connectOrder} close={t.close} onClose={() => setSheet(null)}>
          {checkingAccess ? <p role="status">{t.checkingAccess}</p>
            : sheet === "share" ? <Share participant={participant} t={t} /> : <Connect participant={participant} t={t} />}
        </Sheet>
      )}
    </div>
  );
}

export function TrafficLine({ now, pkg, t, language, elapsedMs, stale, showDrivers }: {
  showDrivers?: boolean;
  now: Now; pkg: Package; t: Text; language: Language; elapsedMs: number; stale: boolean;
}) {
  const traffic = trafficOf(pkg, now);
  const prefix = useId();
  const counts = numbers(traffic, t.words).slice(0, 3);
  const drivers = useDriverIcons(showDrivers && !stale ? now.switch_revision : null);
  const canFind = !stale && counts[1]![0] > 0;
  const label = stale ? t.lastView(now.clock.time) : t.onTheLine;
  const { title, toggle, map, enlarge } = useLineView({
    drivers, pkg, now, traffic, label, language, sectionPrefix: prefix, participant: true,
  });
  return (
    <section className="kort deltagare-bana" aria-labelledby="deltagare-bana">
      <div ref={title} className="banrubrik">
        <h2 id="deltagare-bana">
          {label} <span className="liten bana-tips">{t.swipe}</span>
        </h2>
        {toggle}
        <HelaBanan drivers={drivers} label={language === "en" ? "Whole layout" : "Hela banan"} language={language}
          now={now} pkg={pkg} traffic={traffic} elapsedMs={elapsedMs} stale={stale} />
        {!stale && traffic.online.length > 0 && (
          <FindTrain key={JSON.stringify([now.run_key, now.version, now.switch_revision, now.game_day, traffic.online.map(l => l.leg)])}
            prefix={prefix} trains={traffic.online} pkg={pkg} t={t} />
        )}
      </div>
      {map}
      <DeladeSpar pkg={pkg} traffic={traffic} language={language} />
      <TrainCounts key={JSON.stringify([now.meet_id, now.run_key, now.version, now.switch_revision, now.game_day, canFind])}
        counts={counts} pkg={pkg} traffic={traffic} canFind={canFind} t={t} language={language} enlarge={enlarge} />
    </section>
  );
}

// Use exactly the trains counted as inside. An approaching train is still
// on the line, and a shadow yard only shows its total (H47, H49, S8).
function TrainCounts({ counts, traffic, pkg, t, language, canFind, enlarge }: {
  enlarge: () => void;
  counts: [number, string][]; traffic: ReturnType<typeof trafficOf>; pkg: Package; t: Text; language: Language; canFind: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shortLabels = language === "sv" ? ["på linjen", "inne"] : [];
  const list = useRef<HTMLUListElement>(null);
  const pending = useRef<string | null>(null);
  const jump = (place: string) => {
    pending.current = place;
    enlarge();
    setOpen(false);
  };
  // Resolve the station in the full-size strip after React has replaced the
  // overview. Subsequent traffic updates must not steal focus or move it.
  useLayoutEffect(() => {
    const place = pending.current;
    if (!place) return;
    pending.current = null;
    const pan = list.current?.closest(".deltagare-bana")?.querySelector<HTMLElement>(".bana-svep");
    if (!pan) return;
    const box = Array.from(pan.querySelectorAll<SVGGElement>("[data-station]")).find(el => el.dataset.station === place);
    if (!box) return;
    pan.focus({ preventScroll: true });
    // The timing label may extend far beyond the station itself.
    (box.querySelector(".ruta") ?? box).scrollIntoView({ block: "center", inline: "center" });
  }, [open]);
  return (
    <>
      <ul className="chips" id="deltagare-tal">
        {counts.map(([count, label], index) => {
          const text = <><b>{count}</b> {shortLabels[index] ? (
            <><span className="tal-hela">{label}</span><span className="tal-kort" title={label}>{shortLabels[index]}{index === 1 && <span className="osynlig"> på driftplatserna</span>}</span></>
          ) : label}</>;
          return (
            <li key={index} className="chip" data-active={count > 0}>
              {index === 1 && canFind ? (
                <button type="button" aria-expanded={open} aria-controls="deltagare-inne"
                  onClick={() => setOpen(!open)}>{text}</button>
              ) : text}
            </li>
          );
        })}
      </ul>
      {canFind && <ul ref={list} hidden={!open} id="deltagare-inne" aria-label={t.stationTrains}>
        {open && pkg.places.map(place => {
          const yard = traffic.yards.get(place.id);
          const tracks = Array.from(traffic.tracks.get(place.id) ?? []).flatMap(([track, entries]) => {
            const inside = entries.filter(entry => entry.state !== "coming");
            if (!inside.length) return [];
            return [<span key={track}>{inside.map(entry => entry.number).join(", ")}{track && ` · ${t.track} ${track}`}</span>];
          });
          if (!yard && !tracks.length) return null;
          return (
            <li key={place.id}>
              <button type="button" className="tm-knapp" onClick={() => jump(place.id)}>
                <b>{place.name}</b>
                <span>{yard ? t.yardCount(yard) : tracks}</span>
              </button>
            </li>
          );
        })}
      </ul>}
    </>
  );
}

// H49. Move the existing strip just once, when asked. A section may have
// several fields, and an occupied field can only display one train number.
function FindTrain({ trains, prefix, pkg, t }: { trains: Leg[]; prefix: string; pkg: Package; t: Text }) {
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState(false);
  const jump = (leg: Leg) => {
    const section = document.getElementById(prefix + leg.section);
    const field = section && Array.from(section.querySelectorAll("rect[data-leg]"))
      .find(r => r.getAttribute("data-leg") === leg.leg);
    setMissing(!field);
    if (!field) return;
    const pan = field.closest<HTMLElement>(".bana-svep");
    pan?.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center", inline: "center" });
    // On a divided horizontal line leave room for the station at this end
    // of the section. Keep the number and the adjacent halt in view.
    const rail = section.querySelector("polyline.spar")?.getBoundingClientRect();
    if (!pan || !rail || rail.height > 1) return;
    const box = field.getBoundingClientRect();
    const side = (box.left + box.right - rail.left - rail.right) / 2;
    // Aim for a third of the width, with space on both sides of the number.
    const shift = Math.min(pan.clientWidth / 6, (pan.clientWidth - box.width) / 2 - 36);
    if (Math.abs(side) > 1 && shift > 0) pan.scrollLeft += Math.sign(side) * shift;
  };
  const single = trains.length === 1 ? trains[0] : undefined;
  const names = new Map(pkg.places.map(p => [p.id, p.name]));
  return (
    <>
      {single ? (
        <button className="tm-knapp hitta-tag" type="button" onClick={() => jump(single)}>
          {t.showTrain} {single.train_number}
        </button>
      ) : (
        <button className="tm-knapp hitta-tag" type="button" aria-expanded={open} onClick={() => {
          setOpen(!open);
          setMissing(false);
        }}>{t.chooseTrain} ({trains.length})</button>
      )}
      {open && (
        <ul className="hitta-stracka">
          {trains.map(leg => (
            <li key={leg.leg}>
              <button className="tm-knapp" type="button" onClick={() => jump(leg)}>
                <span><b>{t.showTrain} {leg.train_number}</b> · {names.get(leg.from_place)} – {names.get(leg.to_place)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {missing && <p className="hitta-saknas liten" role="status">{t.missingTrain}</p>}
    </>
  );
}

function Happenings({ now, pkg, t, stale, children }: { now: Now; pkg: Package | null; t: Text; stale: boolean; children: ReactNode }) {
  const names = pkg
    ? new Map(pkg.places.map(place => [place.id, place.name]))
    : new Map(now.places.map(place => [place.place, place.name]));
  const found = nextHappenings(now, names, 8, t.words, pkg);
  const [expanded, setExpanded] = useState(false);
  const time = (minute: number) => `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return (
    <section className="kort deltagare-handelser" aria-labelledby="deltagare-handelser">
      <h2 id="deltagare-handelser" tabIndex={-1}>
        {stale ? t.planned(now.clock.time) : t.happenings} <span className="liten">· {t.wholeLine}</span>
      </h2>
      {found.length ? (
        <ol id="nasta-handelser" className="handelser" data-all={expanded}>
          {found.map((item) => (
            <li key={`${item.leg.leg}:${item.text}`}>
              <span>{time(item.minute)}</span>
              <b>{item.number}</b>
              <span>{item.text}</span>
              {!stale && item.note && <span className="liten" data-waiting={item.leg.state === "requested"}>{item.note}</span>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="liten">{stale ? t.noUpdates : t.nothing}</p>
      )}
      {found.length > 2 && (
        <button id="fler-handelser" className="tm-knapp" type="button" aria-controls="nasta-handelser"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t.showTwo : t.showAll(found.length)}
        </button>
      )}
      {children}
    </section>
  );
}

function LogIn({ t, message, onLogIn, onLogInWithCode, withCode, onSwitch }: {
  t: Text; message: string; onLogIn: (pin: string) => void; onLogInWithCode?: (code: string) => void;
  withCode: boolean; onSwitch: () => void;
}) {
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  // The PIN, or the one-time code the dispatchers gave (H56): one at a time, so a wrong guess
  // never counts twice.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (withCode) onLogInWithCode?.(code);
    else onLogIn(pin);
  };
  return (
    <form id="deltagare-login" className="formular" onSubmit={submit}>
      {withCode ? (
        <label>
          {t.code}
          <input id="deltagare-code" type="text" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
        </label>
      ) : (
        <label>
          {t.pin}
          <input id="deltagare-pin" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} required autoComplete="current-password" value={pin} onChange={(event) => setPin(event.target.value)} />
        </label>
      )}
      <button type="submit" className="tm-knapp primar">
        {t.logIn}
      </button>
      {onLogInWithCode && (
        <button id="deltagare-kodval" type="button" className="tm-knapp" onClick={onSwitch}>
          {withCode ? t.usePin : t.useCode}
        </button>
      )}
      <p className="meddelande" role="alert">
        {message}
      </p>
    </form>
  );
}

/** A sheet from the bottom, as a modal dialog: Escape and Stäng close it. */
function Sheet({ title, subtitle, close, onClose, children }: { title: string; subtitle: string; close: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  }, []);
  const dismiss = () => {
    // Let the browser return focus before unmounting. Its queued close event
    // can otherwise arrive after the participant has opened another sheet.
    ref.current?.close();
    onClose();
  };
  return (
    <dialog ref={ref} className="blad" aria-labelledby="blad-rubrik" onCancel={(event) => {
      event.preventDefault();
      dismiss();
    }}>
      <header>
        <div>
          <h2 id="blad-rubrik">{title}</h2>
          <p className="liten">{subtitle}</p>
        </div>
        <button type="button" className="tm-knapp" onClick={dismiss}>
          {close}
        </button>
      </header>
      {children}
    </dialog>
  );
}

/** Dela träffen (DELT-02): QR 1 · Wi-Fi and QR 2 · Träffen, and the link to copy. */
export function Share({ participant, t, origin = typeof window === "undefined" ? "http://trainmeet.local" : window.location.origin }: { participant: Participant; t: Text; origin?: string }) {
  const link = participant.link ?? `${origin}/`;
  return (
    <div className="dela">
      <div className="qr-par">
        {participant.wifi ? (
          <figure>
            <ShareCode src={hub.wifiPicture(participant.wifi.qr_revision)} alt={t.network(participant.wifi.name)} answer={participant} size={180} waiting={t.waitQr} />
            <figcaption>{t.wifiQr}</figcaption>
          </figure>
        ) : (
          <p className="liten" id="inget-wifi">
            {t.noWifi}
          </p>
        )}
        <figure>
          <ShareCode src={`/api/deltagare/traffen.svg?address=${encodeURIComponent(link)}`} alt={t.link} answer={participant} size={180} waiting={t.waitQr} />
          <figcaption>{t.meetQr}</figcaption>
        </figure>
      </div>
      <MeetLink key={link} link={link} t={t} />
      <p className="liten">{participant.link ? t.linkBoth : t.linkHere}</p>
    </div>
  );
}

// On the Pi's local HTTP address the browser may not offer the Clipboard API.
// Keep both the answer and a late selection tied to the link the visitor chose.
function MeetLink({ link, t }: { link: string; t: Text }) {
  const address = useRef<HTMLElement>(null);
  const attempt = useRef(0);
  const [result, setResult] = useState<"copied" | "selected" | "copyManually" | null>(null);
  async function copy() {
    const current = ++attempt.current;
    setResult(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        if (current === attempt.current) setResult("copied");
        return;
      }
    } catch {
      // Clipboard permission denied. Let the visitor copy just the address.
    }
    if (current !== attempt.current || !address.current) return;
    const selection = window.getSelection();
    selection?.selectAllChildren(address.current);
    setResult(selection?.toString() === link ? "selected" : "copyManually");
  }
  return (
    <p className="lank-rad">
      <span className="liten">{t.link}</span>
      <code id="traff-lank" ref={address}>{link}</code>
      <button type="button" className="tm-knapp" aria-live="polite" onClick={copy}>
        {result === "copied" ? t.copied : t.copy}
      </button>
      <span className="liten" role="status">{result && result !== "copied" && t[result]}</span>
    </p>
  );
}

/** Anslut din TMBox (DELT-03): three steps, the Wi-Fi as text, since a box cannot scan. */
export function Connect({ participant, t }: { participant: Participant; t: Text }) {
  const wifi = participant.wifi;
  return (
    <div className="anslut-steg">
      <ol className="steg">
        <li>
          <b>{t.step1}</b>
          <span id="anslut-wifi">{wifi ? `${t.network(wifi.name)} · ${wifi.open ? t.open : wifi.password ? t.password(wifi.password) : t.askWifi}` : t.askWifi}</span>
        </li>
        <li>
          <b>{t.step2}</b>
          <span>{t.step2Text}</span>
        </li>
        <li>
          <b>{t.step3}</b>
          <span>{t.step3Text}</span>
        </li>
      </ol>
      <p className="liten">{t.noBox}</p>
      <p className="knapprad">
        <a className="tm-knapp" href="/box">
          {t.webBox}
        </a>
      </p>
    </div>
  );
}
