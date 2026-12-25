import { language as currentLanguage, LanguageChoice, type Language } from "@trainmeet/design";
import { BottomNav, linkClick, ProductName, Skylt, type NavItem } from "@trainmeet/design";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { connectPicture, hub, type Joining, type Now, type Weekday } from "./api";
import { clockNote, clockText, dayName, leaderSilent, meetTitle, meetVersion, PROVBANAN, WEEKDAYS, type MeetChoice } from "./traff";
import { openedOnOutput, openOnOutput, outputAddress, useRelock } from "./utgang";

// The header (S2, TRAFIK-12): the same for everyone. It always has the meet with Byt träff,
// the meet clock, Anslut and Väntar; logged in, one also gets the buttons (S1). Planering and
// Drift are tabs side by side, as in the spec's picture of the header.

// Förare and Förarna came with Lokföraren: ten pages in all (TRAFIK-14, H77).
export const DRIFT_TABS: [string, string][] = [
  ["Nu", "/drift"],
  ["Klienter", "/drift/klienter"],
  ["Logg", "/drift/logg"],
  ["Förare", "/drift/forare"],
];

/** Planering's tabs for the meet in view (null: the list of meets is in view), or else the
 * meet that runs; without one (or on Provbanan, which has no plan) only the list of meets. */
export function planningTabs(now: Now | null, viewed?: string | null, lang: Language = "sv"): [string, string][] {
  const id = viewed !== undefined ? viewed : now && now.meet_id !== "provbanan" ? now.meet_id : null;
  if (!id) return [[lang === "en" ? ENGLISH_TABS["Träffar"]! : "Träffar", "/planering"]];
  const meet = `/planering/${encodeURIComponent(id)}`;
  const links: [string, string][] = [
    ["Data", `${meet}/data`],
    ["Bana", `${meet}/bana`],
    ["Graf", `${meet}/graf`],
    ["Versioner", `${meet}/versioner`],
    ["Förarna", `${meet}/forarna`],
    ["Klockan", `${meet}/klockan`],
  ];
  return lang === "en" ? links.map(([title, link]) => [ENGLISH_TABS[title] ?? title, link]) : links;
}

export type Menu = "byt" | "anslut" | null;

export const LOGIN_FRAGMENT = "#deltagare-login";

// The participant page uses the same destinations as the Swedish tools.
const ENGLISH_TABS: Record<string, string> = {
  Träffar: "Meets", Data: "Data", Bana: "Layout", Graf: "Graph", Versioner: "Versions",
  Förarna: "For drivers", Klockan: "Clock", Nu: "Now", Klienter: "Clients", Logg: "Log", Förare: "Drivers",
};

// Both strings are required. The header can also be embedded with an explicit
// language, e.g. on the participant page.
const words = (language: Language = currentLanguage()) =>
  (sv: string, en: string) => language === "en" ? en : sv;

export type HeaderProps = {
  /** The address of the page shown, which marks its tab and the gear. */
  current: string;
  /** The meet Planering shows, for Planering's tabs (null on the list of meets); left out, the
   * meet that runs. */
  viewed?: string | null;
  /** The tabs at the bottom on the phone, if the page has them. */
  bottom?: { label: string; items: NavItem[] };
  hubName: string;
  /** While reading an earlier run the live clock and commands belong to a different meet. */
  archive?: boolean;
  /** May run the traffic: Anslut, Väntar and Logga ut. */
  admin: boolean;
  /** The one with the hub's PIN (H18): Byt träff too. Someone let in with a one-time code runs
   * the meet that runs, and no other (H56). */
  owner?: boolean;
  /** Logged in at all: also with TrainMeet ID and no role at the meet yet (#78). */
  loggedIn?: boolean;
  /** The name of the one logged in with TrainMeet ID, shown by Logga ut (S1). */
  person?: string | null;
  /** Saldot (TOKEN-01): the tokens left on the person's account in ID, with Tokens there. */
  tokens?: number | null;
  tokensUrl?: string | null;
  /** Hjälp och fel in TrainMeet ID (KONTO-06), when the person is logged in with ID. */
  helpUrl?: string | null;
  build?: string | null;
  now: Now | null;
  nowStatus?: "loading" | "ready" | "stale";
  startNotice?: string;
  dismissStartNotice?: () => void;
  clockMessages?: { loading: string; reconnecting: string };
  language?: Language;
  selectLanguage?: boolean;
  /** On the participant page the login belongs to the current view (DELT-05). */
  showLogin?: () => void;
  /** On first start there is no local login yet (H52). */
  firstStart?: boolean;
  /** Milliseconds since Nu came from the hub, for the clock between its answers. */
  elapsedMs: number;
  waiting: number;
  choices: MeetChoice[];
  retryMeets?: (() => void) | undefined;
  asked: string | null;
  menu: Menu;
  joining: (Joining & { run: string }) | null;
  joinedAt: number;
  navigate: (href: string) => void;
  onMenu: (menu: Menu) => void;
  onStart: (choice: MeetChoice, day: Weekday) => void;
  onLogOut: () => void;
  /** Leaves the app for another page of the hub's, as Lås skärmen does; left out, the browser
   * goes there. */
  leave?: (href: string) => void;
};

const goTo = (href: string) => window.location.assign(href);

/** Lås skärmen (S4): on one of the Pi's outputs, the hub's pages lock again by the button or
 * after two minutes without a key or a click. The PIN's session ends, and the output shows its
 * view. */
function useOutputLock(leave: (href: string) => void): (() => void) | null {
  const output = openedOnOutput();
  const lock = () => {
    if (output === null) return;
    void hub
      .logOut()
      .catch(() => undefined)
      .finally(() => {
        openOnOutput(null);
        leave(outputAddress(output));
      });
  };
  useRelock(output !== null, lock);
  return output === null ? null : lock;
}

// A direct link can open Drift before the six planning tabs have arrived.
// Scroll this row only. Leave the user's own scroll alone on every clock tick.
function useVisibleTab(current: string, plan: string | null | undefined) {
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = tabs.current;
    if (!row) return;
    function reveal(link: Element | null) {
      if (!row || !link || !row.clientWidth) return;
      const bounds = row.getBoundingClientRect();
      const tab = link.getBoundingClientRect();
      if (tab.left < bounds.left) row.scrollLeft -= Math.ceil(bounds.left - tab.left);
      else if (tab.right > bounds.right) row.scrollLeft += Math.ceil(tab.right - bounds.right);
    }
    const selected = row.querySelector('a[aria-current="page"]');
    reveal(selected);
    const resize = new ResizeObserver(() => {
      const focus = document.activeElement;
      reveal(focus && row.contains(focus) ? focus : selected);
    });
    resize.observe(row);
    for (const child of row.children) resize.observe(child);
    return () => resize.disconnect();
  }, [current, plan]);
  return tabs;
}

export function Sidhuvud(props: HeaderProps) {
  const { current, viewed, bottom, hubName, admin, owner = admin, loggedIn = admin, person, tokens, tokensUrl, helpUrl, build, now, elapsedMs, waiting, menu, navigate, onMenu } = props;
  const toggle = (which: Menu) => onMenu(menu === which ? null : which);
  const tabs = useVisibleTab(current, viewed === undefined ? now?.meet_id : viewed);
  const lockOutput = useOutputLock(props.leave ?? goTo);
  const loginHref = (current === "/deltagare" ? current : "/") + LOGIN_FRAGMENT;
  const language = props.language ?? currentLanguage();
  const say = words(language);
  const en = language === "en";
  const settings = en ? "Settings" : "Inställningar";
  const tabLabel = (label: string) => en ? ENGLISH_TABS[label] ?? label : label;
  const version = now && meetVersion(now);
  const meetLabel = (
    <span className="traff-etikett">
      <span className="traff-namn">{now ? now.name : hubName}</span>
      {version && <span className="traff-version">{version}</span>}
    </span>
  );
  const disconnected = props.nowStatus === "stale";
  const stale = disconnected || leaderSilent(now);
  const progress = disconnected ? props.clockMessages?.reconnecting ?? (en ? "Reconnecting" : "Återansluter")
    : props.nowStatus === "loading" ? props.clockMessages?.loading ?? (en ? "Loading the meet" : "Hämtar träffen")
    : stale ? (en ? "Last known time" : "Senast kända tid") : null;
  const clockState = en
    ? (now ? (now.clock.running ? " The clock is running." : " The clock is stopped.") : " No meet is running.")
    : (now ? (now.clock.running ? " Klockan går." : " Klockan står still.") : " Ingen träff är startad.");
  // A delayed meet list must not revive an earlier restart confirmation when
  // the running version disappears from the choices and then returns.
  const currentChoice = props.choices.find((choice) => choice.meet === now?.meet_id && choice.version === now?.version);
  const tab = (href: string) => ({ "aria-current": href === current ? ("page" as const) : undefined, onClick: linkClick(navigate, href) });
  return (
    <>
      <a className="tm-hoppa" href="#innehall">
        {en ? "Skip to content" : "Hoppa till innehållet"}
      </a>
      <header className="tm-sidhuvud hubbhuvud">
        <a className="tm-marke" href="/" onClick={linkClick(navigate, "/")}>
          <Skylt />
          <ProductName name="HUB" label="TrainMeet Hub" />
        </a>
        <span className="tm-streck" aria-hidden="true" />
        {props.archive ? <span className="traffval">{say("Loggarkiv", "Log archive")}</span> : owner ? (
          <div className="tm-meny-ankare">
            <button id="change-meet" type="button" className="traffval" title={now ? meetTitle(now) : hubName} aria-expanded={menu === "byt"} aria-controls="byt-traff" onClick={() => toggle("byt")}>
              <span className="osynlig">{en ? "Change meet: " : "Byt träff: "}</span>
              {meetLabel} <span aria-hidden="true">▾</span>
            </button>
            {menu === "byt" && <BytTraff key={JSON.stringify([now?.run_key, now?.meet_id, now?.version, now?.traffic_day, now?.game_day, now?.withdrawn, props.nowStatus, currentChoice?.value, currentChoice?.startDay, owner, admin, person])} {...props} />}
          </div>
        ) : (
          <span id="meet-name" className="traffval" title={now ? meetTitle(now) : hubName}>
            {meetLabel}
          </span>
        )}
        <nav ref={tabs} className="tm-flikar" aria-label={en ? "Hub" : "Hubben"} onFocus={event => event.target.scrollIntoView({block: "nearest", inline: "nearest"})}>
          <span className="grupp">{en ? "Planning" : "Planering"}</span>
          {planningTabs(now, viewed, language).map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {label}
            </a>
          ))}
          <span className="grupp">{en ? "Operations" : "Drift"}</span>
          {DRIFT_TABS.map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {tabLabel(label)}
            </a>
          ))}
        </nav>
        <div className="tm-hoger">
          {!props.archive && <span id="clock" className={"klocka" + (stale ? " avbrott" : now?.clock.running ? " gar" : "")} title={progress ?? (en ? "Meet clock" : "Träffklockan")}>
            <span className="lampa" aria-hidden="true" />
            <b>{clockText(now, stale ? 0 : elapsedMs)}</b>
            {stale ? <span className="not" aria-hidden="true">{progress}</span> : now && <span className="not">{clockNote(now, language)}</span>}
            <span className="osynlig">{progress ?? clockState}</span>
          </span>}
          <div className="hubbknappar">
            {props.selectLanguage && <LanguageChoice compact className="hknapp" />}
            {lockOutput && (
              <button id="lock-output" type="button" className="hknapp" title={say("Pi:ns skärm visar sin vy igen, och tangentbordet och musen låses.", "Return to the Pi display and lock the keyboard and mouse.")} onClick={lockOutput}>
                {say("Lås skärmen", "Lock screen")}
              </button>
            )}
            {admin && !props.archive && (
              <>
                <button id="connect" type="button" className="hknapp" aria-expanded={menu === "anslut"} aria-haspopup="dialog" aria-controls="connect-panel" onClick={() => toggle("anslut")}>
                  {en ? "Connect" : "Anslut"}
                </button>
                <a id="waiting" className={"hknapp" + (waiting > 0 ? " har" : "")} href="/drift/klienter" onClick={linkClick(navigate, "/drift/klienter")}>
                  {en ? "Waiting" : "Väntar"} <b id="waiting-count">{waiting}</b>
                </a>
              </>
            )}
            {/* Inställningar, always to the left of the account (TRAFIK-30, H48). */}
            <a id="gear" className="hknapp kugge" href="/installningar" aria-label={settings} title={settings} {...tab("/installningar")}>
              <Gear />
            </a>
            {loggedIn && tokens != null && tokensUrl ? (
              <a id="tokens" className="hknapp" href={tokensUrl} title={en ? "Check your balance or buy more tokens in TrainMeet ID." : "Saldot i TrainMeet ID. Där köper du fler."}>
                {tokens.toLocaleString(en ? "en-GB" : "sv-SE")} tokens
              </a>
            ) : null}
            {helpUrl ? (
              <a id="hjalp" className="hknapp" href={`${helpUrl}?${new URLSearchParams({ app: "hub", sida: current, version: build ?? "" })}`}>
                {en ? "Help and faults" : "Hjälp och fel"}
              </a>
            ) : null}
            {loggedIn ? (
              <button id="logout" type="button" className="hknapp" title={person ? (en ? `Logged in as ${person}` : `Inloggad som ${person}`) : undefined} onClick={props.onLogOut}>
                {person ? <span className="tm-person">{person} · </span> : null}{en ? "Log out" : "Logga ut"}
              </button>
            ) : props.firstStart ? null : (
              <a className="tm-knapp primar loggain" href={loginHref} onClick={linkClick(props.showLogin, loginHref)}>
                {en ? "Log in" : "Logga in"}
              </a>
            )}
          </div>
        </div>
      </header>
      {owner && props.startNotice && (
        <div className="startbesked" role="alert">
          <div>{props.startNotice} <strong>{progress ?? (now ? runningSince(now, language) : say("Ingen träff körs.", "No meet running."))}</strong></div>
          <button type="button" className="tm-knapp" onClick={props.dismissStartNotice}>{say("Stäng", "Close")}</button>
        </div>
      )}
      {admin && !props.archive && menu === "anslut" && <Anslut {...props} />}
      {bottom && <BottomNav items={bottom.items} label={bottom.label} navigate={navigate} />}
    </>
  );
}

function Gear() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}

function runningSince(now: Now, language: Language) {
  const started = now.run_started && new Date(now.run_started).toLocaleString(language === "en" ? "en-GB" : "sv-SE");
  if (language === "en") return `Running ${meetTitle(now)}, ${dayName(now.traffic_day, language)}, day ${now.game_day}.${started ? " Started " + started + "." : ""}`;
  return `Drift kör ${meetTitle(now)}, ${dayName(now.traffic_day, language)}, dag ${now.game_day}.${started ? " Startad " + started + "." : ""}`;
}

/** A broken read must not suggest starting an unrelated meet. */
export function LoadingMeets({ retryMeets, language }: Pick<HeaderProps, "retryMeets" | "language">) {
  const say = words(language);
  return (
    <p role="status" className="hamta-traffar">
      {retryMeets ? <>
        {say("Träfflistan kunde inte hämtas.", "Could not load the list of meets.")}
        <button type="button" className="tm-knapp primar" onClick={retryMeets}>{say("Hämta träffarna igen", "Reload meets")}</button>
      </>
        : say("Hämtar träffar och versioner …", "Loading meets and versions …")}
    </p>
  );
}

/** Byt träff (TRAFIK-29): one click changes the meet, and Drift runs the one chosen (H40). */
function BytTraff({ now, nowStatus = "ready", choices, retryMeets, asked, onStart, language = currentLanguage() }: HeaderProps) {
  const say = words(language);
  const running = now ? `${now.meet_id}:${now.version}` : null;
  const [day, setDay] = useState<Weekday | "">("");
  const planned = choices.some(choice => choice.startDay);
  const fallback = now?.traffic_day ?? "mon";
  const firstDay = (choice: MeetChoice) => day || choice.startDay || fallback;
  const [armed, setArmed] = useState(false);
  const current = choices.find((choice) => choice.value === running);
  return (
    <div id="byt-traff" className="tm-panel bytpanel" role="dialog" aria-label={say("Byt träff", "Change meet")}>
      <div className="tm-panel-rubrik">
        <h2>{say("Byt träff", "Change meet")}</h2>
      </div>
      {nowStatus !== "ready" ? <p role="status">{say("Hämtar pågående körning …", "Loading current session …")}</p> :
        now?.run_started && <p className="liten" role="status">{runningSince(now, language)}</p>}
      {!choices.length ? <LoadingMeets retryMeets={retryMeets} language={language} /> : <>
        <ul className="traffar">
          {choices.map((choice) => {
            const runs = choice.value === running;
            return (
              <li key={choice.value}>
                <button type="button" className={"traff" + (choice.value === asked ? " vald" : "")} aria-current={runs ? "true" : undefined} disabled={runs || nowStatus !== "ready"} onClick={() => onStart(choice, firstDay(choice))}>
                  <span className="vad">
                    <b>{choice.name}</b>
                    <span>{choice === PROVBANAN ? say("för prov", "for practice") : choice.note}{choice.startDay && <> · {runs ? say("omstart", "restart") : "start"} {dayName(firstDay(choice), language)}</>}</span>
                  </span>
                  {runs && <span className="kor">{say("Drift kör", "Running")}</span>}
                  {!runs && choice === PROVBANAN && <span className="prov">{say("Prov", "Practice")}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <label className="dag">
          {say("Trafikdag", "Operating day")}{" "}
          <select id="new-day" value={day || (planned ? "" : fallback)} onChange={(event) => { setArmed(false); setDay(event.target.value as Weekday | ""); }}>
            {planned && <option value="">{say("Enligt planen", "As planned")}</option>}
            {WEEKDAYS.map(([key, name]) => (
              <option key={key} value={key}>
                {language === "en" ? dayName(key, language) : name}
              </option>
            ))}
          </select>
        </label>
        <p className="liten">{say("Ett klick byter träff, och Drift kör den du väljer. Den gamla arkiveras, och boxar och klienter ansluter med den nya koden. Versionerna publiceras i Planering.", "Select a meet to start it immediately in Operations. The previous session is archived. Boxes and clients reconnect with the new code. Publish versions in Planning.")}</p>
      </>}
      <div className="panelfot">
        <a href="/planering">{say("Alla träffar", "All meets")}</a>
        {current && !now?.withdrawn && (
          // Two presses to start the running meet over: the old run is archived and its
          // clients let go.
          <button
            id="restart-meet"
            disabled={nowStatus !== "ready"}
            type="button"
            className={"lankknapp" + (armed ? " fara" : "")}
            onClick={() => {
              if (!armed) return setArmed(true);
              setArmed(false);
              onStart(current, firstDay(current));
            }}
          >
            {armed ? say("Tryck igen för att börja om", "Press again to restart") : say("Börja om med samma träff", "Restart the same meet")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Keep the entire code together when an address wraps on a phone. */
function address(url: string) {
  const fragment = url.indexOf("#");
  return fragment < 0 ? url : <>{url.slice(0, fragment)}<wbr />{url.slice(fragment)}</>;
}

function Device({ kind }: { kind: "box" | "tkl" | "phone" | "screen" }) {
  return (
    <svg className="anslut-enhet" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {kind === "box" && <><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M6 10h12M6 14h7" /></>}
      {kind === "tkl" && <path d="M2 7h20M2 16h6l6-9M19 11v6" />}
      {kind === "phone" && <><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2" /></>}
      {kind === "screen" && <><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M12 17v4M7 21h10" /></>}
    </svg>
  );
}

/** Anslut (S2): open above the current place in the list, even after scrolling (#704). */
function Anslut({ joining, joinedAt, now, hubName, waiting, navigate, onMenu, language }: HeaderProps) {
  const say = words(language);
  const layer = useRef<HTMLDivElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const close = () => {
    onMenu(null);
    document.getElementById("connect")?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const header = document.getElementById("connect")?.closest("header");
    const cover = layer.current;
    if (!header || !cover) return;
    // Leave the header (and its toggle) reachable when it wraps on a phone.
    const place = () => cover.style.setProperty("--anslut-topp", Math.max(0, header.getBoundingClientRect().bottom) + "px");
    place();
    const observer = new ResizeObserver(place);
    observer.observe(header);
    dismiss.current?.focus({ preventScroll: true });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onMenu]);
  const follow = (href: string) => linkClick((target) => {
    onMenu(null);
    navigate(target);
  }, href);
  return (
    <div ref={layer} className="anslut-yta" onClick={(event) => {
      if (event.target === event.currentTarget) close();
    }}>
      <section id="connect-panel" className="anslut" role="dialog" aria-labelledby="connect-title" onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const items = event.currentTarget.querySelectorAll<HTMLElement>("button, a[href]");
        const first = items[0], last = items[items.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
        <div className="anslut-rubrik">
          <h2 id="connect-title">{say("Anslut till", "Connect to")} {now?.name || say("träffen", "the meet")}</h2>
          <span>{hubName}</span>
          <button type="button" ref={dismiss} aria-label={say("Stäng", "Close")} onClick={close}>×</button>
        </div>
        <div className="anslut-val">
          <div className="anslut-sida">
            <h3>{say("På träffnätet", "On the meet network")}</h3>
            <dl className="anslut-lokalt">
              <dt>{say("Nätet", "Network")}</dt><dd>{say("Anslut enheten till samma nät som Hubben.", "Connect the device to the same network as the Hub.")}</dd>
              <dt>{say("Kod", "Code")}</dt><dd>{say("Behövs inte när enheten själv hittar Hubben.", "No code needed when the device finds the Hub automatically.")}</dd>
            </dl>
            <div className="anslut-lista">
              <p><Device kind="box" /><b>{say("Fysisk TMBox", "Physical TMBox")}</b> {say("Söker efter Hubben på nätet. Tilldela driftplats och sida i Klienter.", "Finds the Hub on the network. Assign an operating point and side in Clients.")}</p>
              <p><Device kind="tkl" /><b>{say("TKL och TMBox iPhone", "TKL and TMBox iPhone")}</b> {say("Om Hubben saknas, kontrollera nätet eller ange adressen. Godkänn driftplatsen i", "If the Hub is missing, check the network or enter the address. Approve the operating point in")} <a href="/drift/klienter" onClick={follow("/drift/klienter")}>{say("Klienter", "Clients")}</a>.</p>
              <p><Device kind="phone" /><b>Lokföraren</b> {say("Förarna har en egen QR-kod under", "Drivers have their own QR code under")} <a href="/drift/forare" onClick={follow("/drift/forare")}>{say("Förare", "Drivers")}</a>.</p>
            </div>
          </div>
          <JoiningCode key={joining?.run ?? "loading"} joining={joining} joinedAt={joinedAt} language={language} />
        </div>
        <div className="anslut-fot">
          <span>{say("Godkänn eller tilldela nya klienter i Klienter.", "Approve or assign new clients in Clients.")}</span>
          <span className={waiting ? "anslut-antal har" : "anslut-antal"}>{say("Väntar", "Waiting")} {waiting}</span>
        </div>
      </section>
    </div>
  );
}

// Only the code is replaced by a late answer. Keep focus and scroll in the dialog.
function JoiningCode({ joining, joinedAt, language }: Pick<HeaderProps, "joining" | "joinedAt" | "language">) {
  const say = words(language);
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading");
  return (
    <div className="anslut-sida">
      <h3>{say("Över internet och för telefoner", "Online and on phones")}</h3>
      {image === "loading" && <p role="status">{say("Hämtar kod och QR …", "Loading code and QR …")}</p>}
      {image === "failed" && <p role="alert">{say("Koden kunde inte bekräftas. Stäng Anslut och öppna igen.", "Could not confirm the code. Close Connect and open it again.")}</p>}
      <div className="anslut-bild" hidden={image !== "ready"}>
        {joining && image !== "failed" && <img id="connect-qr" onLoad={() => setImage("ready")} onError={() => setImage("failed")} src={connectPicture(joinedAt, joining.run)} alt={say("QR-kod som öppnar webbläsarboxen", "QR code to open the browser box")} width={228} height={228} />}
        {image === "ready" && joining && <div>
          <span>{say("Kod", "Code")}</span>
          <p id="connect-code" className="anslutkod">{joining.code}</p>
          <p>{say("Över internet anger TKL och TMBox iPhone koden. QR-koden öppnar webbläsarboxen.", "When online, enter the code in TKL or TMBox iPhone. The QR code opens the browser box.")}</p>
        </div>}
      </div>
      {image === "ready" && joining && <div className="anslut-lista">
        <p><Device kind="box" /><b>{say("Webbläsarbox", "Browser box")}</b><span id="connect-url" className="tm-mono">{address(joining.url)}</span></p>
        <p><Device kind="screen" /><b>{say("Skärm", "Display")}</b><span id="connect-screen" className="tm-mono">{address(joining.url.replace("/box#", "/skarm#"))}</span></p>
      </div>}
    </div>
  );
}
