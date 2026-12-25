import { BottomNav, linkClick, ProductName, Skylt, type NavItem } from "@trainmeet/design";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { connectPicture, hub, type Joining, type Now, type Weekday } from "./api";
import { clockNote, clockText, dayName, leaderSilent, meetTitle, meetVersion, PROVBANAN, weekdayLabels, type MeetChoice } from "./traff";
import { openedOnOutput, openOnOutput, outputAddress, useRelock } from "./utgang";
import { LANGUAGE, LOCALE, t } from "./i18n";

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
export function planningTabs(now: Now | null, viewed?: string | null): [string, string][] {
  const id = viewed !== undefined ? viewed : now && now.meet_id !== "provbanan" ? now.meet_id : null;
  if (!id) return [["Träffar", "/planering"]];
  const meet = `/planering/${encodeURIComponent(id)}`;
  return [
    ["Data", `${meet}/data`],
    ["Bana", `${meet}/bana`],
    ["Graf", `${meet}/graf`],
    ["Versioner", `${meet}/versioner`],
    ["Förarna", `${meet}/forarna`],
    ["Klockan", `${meet}/klockan`],
  ];
}

export type Menu = "byt" | "anslut" | null;

export const LOGIN_FRAGMENT = "#deltagare-login";

// The participant page uses the same destinations as the Swedish tools.
const ENGLISH_TABS: Record<string, string> = {
  Träffar: "Meets", Data: "Data", Bana: "Layout", Graf: "Graph", Versioner: "Versions",
  Förarna: "For drivers", Klockan: "Clock", Nu: "Now", Klienter: "Clients", Logg: "Log", Förare: "Drivers",
};
/** A tab's name in the page's language. The tabs themselves are named in Swedish. */
export const tabLabel = (label: string, language: "sv" | "en" = LANGUAGE) => (language === "en" ? (ENGLISH_TABS[label] ?? label) : label);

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
  language?: "sv" | "en";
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
  const en = (props.language ?? LANGUAGE) === "en";
  const settings = en ? "Settings" : "Inställningar";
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
  const clockState = !now ? (en ? " No meet is running." : " Ingen träff är startad.")
    : now.clock.running ? (en ? " The clock is running." : " Klockan går.") : (en ? " The clock is stopped." : " Klockan står still.");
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
        {props.archive ? <span className="traffval">{t("Loggarkiv")}</span> : owner ? (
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
          {planningTabs(now, viewed).map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {tabLabel(label, en ? "en" : "sv")}
            </a>
          ))}
          <span className="grupp">{en ? "Operations" : "Drift"}</span>
          {DRIFT_TABS.map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {tabLabel(label, en ? "en" : "sv")}
            </a>
          ))}
        </nav>
        <div className="tm-hoger">
          {!props.archive && <span id="clock" className={"klocka" + (stale ? " avbrott" : now?.clock.running ? " gar" : "")} title={progress ?? (en ? "Meet clock" : "Träffklockan")}>
            <span className="lampa" aria-hidden="true" />
            <b>{clockText(now, stale ? 0 : elapsedMs)}</b>
            {stale ? <span className="not" aria-hidden="true">{progress}</span> : now && <span className="not">{clockNote(now, props.language)}</span>}
            <span className="osynlig">{progress ?? clockState}</span>
          </span>}
          <div className="hubbknappar">
            {lockOutput && (
              <button id="lock-output" type="button" className="hknapp" title={t("Pi:ns skärm visar sin vy igen, och tangentbordet och musen låses.")} onClick={lockOutput}>
                {t("Lås skärmen")}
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
                {tokens.toLocaleString(LOCALE)} tokens
              </a>
            ) : null}
            {helpUrl ? (
              <a id="hjalp" className="hknapp" href={`${helpUrl}?${new URLSearchParams({ app: "hub", sida: current, version: build ?? "" })}`}>
                {en ? "Help and faults" : "Hjälp och fel"}
              </a>
            ) : null}
            {loggedIn ? (
              <button id="logout" type="button" className="hknapp" title={person ? t("Inloggad som {person}", { person }) : undefined} onClick={props.onLogOut}>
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
          <div>{props.startNotice} <strong>{progress ?? (now ? runningSince(now) : t("Ingen träff körs."))}</strong></div>
          <button type="button" className="tm-knapp" onClick={props.dismissStartNotice}>{t("Stäng")}</button>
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

function runningSince(now: Now) {
  const started = now.run_started && new Date(now.run_started).toLocaleString(LOCALE);
  return t("Drift kör {meet}, {day}, dag {number}.", { meet: meetTitle(now), day: dayName(now.traffic_day), number: now.game_day }) + (started ? " " + t("Startad {time}.", { time: started }) : "");
}

/** A broken read must not suggest starting an unrelated meet. */
export function LoadingMeets({ retryMeets }: Pick<HeaderProps, "retryMeets">) {
  return (
    <p role="status" className="hamta-traffar">
      {retryMeets ? <>
        {t("Träfflistan kunde inte hämtas.")}
        <button type="button" className="tm-knapp primar" onClick={retryMeets}>{t("Hämta träffarna igen")}</button>
      </>
        : t("Hämtar träffar och versioner …")}
    </p>
  );
}

/** Byt träff (TRAFIK-29): one click changes the meet, and Drift runs the one chosen (H40). */
function BytTraff({ now, nowStatus = "ready", choices, retryMeets, asked, onStart }: HeaderProps) {
  const running = now ? `${now.meet_id}:${now.version}` : null;
  const [day, setDay] = useState<Weekday | "">("");
  const planned = choices.some(choice => choice.startDay);
  const fallback = now?.traffic_day ?? "mon";
  const firstDay = (choice: MeetChoice) => day || choice.startDay || fallback;
  const [armed, setArmed] = useState(false);
  const current = choices.find((choice) => choice.value === running);
  return (
    <div id="byt-traff" className="tm-panel bytpanel" role="dialog" aria-label={t("Byt träff")}>
      <div className="tm-panel-rubrik">
        <h2>{t("Byt träff")}</h2>
      </div>
      {nowStatus !== "ready" ? <p role="status">{t("Hämtar pågående körning …")}</p> :
        now?.run_started && <p className="liten" role="status">{runningSince(now)}</p>}
      {!choices.length ? <LoadingMeets retryMeets={retryMeets} /> : <>
        <ul className="traffar">
          {choices.map((choice) => {
            const runs = choice.value === running;
            return (
              <li key={choice.value}>
                <button type="button" className={"traff" + (choice.value === asked ? " vald" : "")} aria-current={runs ? "true" : undefined} disabled={runs || nowStatus !== "ready"} onClick={() => onStart(choice, firstDay(choice))}>
                  <span className="vad">
                    <b>{choice.name}</b>
                    <span>{choice.note}{choice.startDay && <> · {runs ? t("omstart") : "start"} {dayName(firstDay(choice))}</>}</span>
                  </span>
                  {runs && <span className="kor">{t("Drift kör")}</span>}
                  {!runs && choice === PROVBANAN && <span className="prov">{t("Prov")}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <label className="dag">
          {t("Trafikdag")}{" "}
          <select id="new-day" value={day || (planned ? "" : fallback)} onChange={(event) => { setArmed(false); setDay(event.target.value as Weekday | ""); }}>
            {planned && <option value="">{t("Enligt planen")}</option>}
            {weekdayLabels().map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <p className="liten">{t("Ett klick byter träff, och Drift kör den du väljer. Den gamla arkiveras, och boxar och klienter ansluter med den nya koden. Versionerna publiceras i Planering.")}</p>
      </>}
      <div className="panelfot">
        <a href="/planering">{t("Alla träffar")}</a>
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
            {armed ? t("Tryck igen för att börja om") : t("Börja om med samma träff")}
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
function Anslut({ joining, joinedAt, now, hubName, waiting, navigate, onMenu }: HeaderProps) {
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
          <h2 id="connect-title">{t("Anslut till {meet}", { meet: now?.name || t("träffen") })}</h2>
          <span>{hubName}</span>
          <button type="button" ref={dismiss} aria-label={t("Stäng")} onClick={close}>×</button>
        </div>
        <div className="anslut-val">
          <div className="anslut-sida">
            <h3>{t("På träffnätet")}</h3>
            <dl className="anslut-lokalt">
              <dt>{t("Nätet")}</dt><dd>{t("Anslut enheten till samma nät som Hubben.")}</dd>
              <dt>{t("Kod")}</dt><dd>{t("Behövs inte när enheten själv hittar Hubben.")}</dd>
            </dl>
            <div className="anslut-lista">
              <p><Device kind="box" /><b>{t("Fysisk TMBox")}</b> {t("Söker efter Hubben på nätet. Tilldela driftplats och sida i Klienter.")}</p>
              <p><Device kind="tkl" /><b>{t("TKL och TMBox iPhone")}</b> {t("Om Hubben saknas, kontrollera nätet eller ange adressen. Godkänn driftplatsen i")} <a href="/drift/klienter" onClick={follow("/drift/klienter")}>{t("Klienter")}</a>.</p>
              <p><Device kind="phone" /><b>Lokföraren</b> {t("Förarna har en egen QR-kod under")} <a href="/drift/forare" onClick={follow("/drift/forare")}>{t("Förare")}</a>.</p>
            </div>
          </div>
          <JoiningCode key={joining?.run ?? "loading"} joining={joining} joinedAt={joinedAt} />
        </div>
        <div className="anslut-fot">
          <span>{t("Godkänn eller tilldela nya klienter i Klienter.")}</span>
          <span className={waiting ? "anslut-antal har" : "anslut-antal"}>{t("Väntar {waiting}", { waiting })}</span>
        </div>
      </section>
    </div>
  );
}

// Only the code is replaced by a late answer. Keep focus and scroll in the dialog.
function JoiningCode({ joining, joinedAt }: Pick<HeaderProps, "joining" | "joinedAt">) {
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading");
  return (
    <div className="anslut-sida">
      <h3>{t("Över internet och för telefoner")}</h3>
      {image === "loading" && <p role="status">{t("Hämtar kod och QR …")}</p>}
      {image === "failed" && <p role="alert">{t("Koden kunde inte bekräftas. Stäng Anslut och öppna igen.")}</p>}
      <div className="anslut-bild" hidden={image !== "ready"}>
        {joining && image !== "failed" && <img id="connect-qr" onLoad={() => setImage("ready")} onError={() => setImage("failed")} src={connectPicture(joinedAt, joining.run)} alt={t("QR-kod som öppnar webbläsarboxen")} width={228} height={228} />}
        {image === "ready" && joining && <div>
          <span>{t("Kod")}</span>
          <p id="connect-code" className="anslutkod">{joining.code}</p>
          <p>{t("Över internet anger TKL och TMBox iPhone koden. QR-koden öppnar webbläsarboxen.")}</p>
        </div>}
      </div>
      {image === "ready" && joining && <div className="anslut-lista">
        <p><Device kind="box" /><b>{t("Webbläsarbox")}</b><span id="connect-url" className="tm-mono">{address(joining.url)}</span></p>
        <p><Device kind="screen" /><b>{t("Skärm")}</b><span id="connect-screen" className="tm-mono">{address(joining.url.replace("/box#", "/skarm#"))}</span></p>
      </div>}
    </div>
  );
}
