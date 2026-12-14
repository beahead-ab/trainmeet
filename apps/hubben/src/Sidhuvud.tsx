import { BottomNav, linkClick, ProductName, Skylt, type NavItem } from "@trainmeet/design";
import { useEffect, useRef, useState } from "react";
import { connectPicture, hub, type Joining, type Now, type Weekday } from "./api";
import { clockNote, clockText, dayName, meetTitle, PROVBANAN, WEEKDAYS, type MeetChoice } from "./traff";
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
  now: Now | null;
  nowStatus?: "loading" | "ready" | "stale";
  startNotice?: string;
  dismissStartNotice?: () => void;
  clockMessages?: { loading: string; reconnecting: string };
  /** Milliseconds since Nu came from the hub, for the clock between its answers. */
  elapsedMs: number;
  waiting: number;
  choices: MeetChoice[];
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
  const { current, viewed, bottom, hubName, admin, owner = admin, loggedIn = admin, person, tokens, tokensUrl, now, elapsedMs, waiting, menu, navigate, onMenu } = props;
  const toggle = (which: Menu) => onMenu(menu === which ? null : which);
  const tabs = useVisibleTab(current, viewed === undefined ? now?.meet_id : viewed);
  const lockOutput = useOutputLock(props.leave ?? goTo);
  const stale = props.nowStatus === "stale";
  const progress = stale ? props.clockMessages?.reconnecting ?? "Återansluter"
    : props.nowStatus === "loading" ? props.clockMessages?.loading ?? "Hämtar träffen" : null;
  // A delayed meet list must not revive an earlier restart confirmation when
  // the running version disappears from the choices and then returns.
  const currentAvailable = props.choices.some((choice) => choice.meet === now?.meet_id && choice.version === now?.version);
  const tab = (href: string) => ({ "aria-current": href === current ? ("page" as const) : undefined, onClick: linkClick(navigate, href) });
  return (
    <>
      <a className="tm-hoppa" href="#innehall">
        Hoppa till innehållet
      </a>
      <header className="tm-sidhuvud hubbhuvud">
        <a className="tm-marke" href="/" onClick={linkClick(navigate, "/")}>
          <Skylt />
          <ProductName name="HUB" label="TrainMeet Hub" />
        </a>
        <span className="tm-streck" aria-hidden="true" />
        {props.archive ? <span className="traffval">Loggarkiv</span> : owner ? (
          <div className="tm-meny-ankare">
            <button id="change-meet" type="button" className="traffval" title={now ? meetTitle(now) : hubName} aria-expanded={menu === "byt"} aria-controls="byt-traff" onClick={() => toggle("byt")}>
              <span className="osynlig">Byt träff: </span>
              {now ? meetTitle(now) : hubName} <span aria-hidden="true">▾</span>
            </button>
            {menu === "byt" && <BytTraff key={JSON.stringify([now?.run_key, now?.meet_id, now?.version, now?.traffic_day, now?.game_day, now?.withdrawn, props.nowStatus, currentAvailable, owner, admin, person])} {...props} />}
          </div>
        ) : (
          <span id="meet-name" className="traffval" title={now ? meetTitle(now) : hubName}>
            {now ? meetTitle(now) : hubName}
          </span>
        )}
        <nav ref={tabs} className="tm-flikar" aria-label="Hubben" onFocus={event => event.target.scrollIntoView({block: "nearest", inline: "nearest"})}>
          <span className="grupp">Planering</span>
          {planningTabs(now, viewed).map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {label}
            </a>
          ))}
          <span className="grupp">Drift</span>
          {DRIFT_TABS.map(([label, href]) => (
            <a key={href} href={href} {...tab(href)}>
              {label}
            </a>
          ))}
        </nav>
        <div className="tm-hoger">
          {!props.archive && <span id="clock" className={"klocka" + (stale ? " avbrott" : now?.clock.running ? " gar" : "")} title={progress ?? "Träffklockan"}>
            <span className="lampa" aria-hidden="true" />
            <b>{clockText(now, elapsedMs)}</b>
            {stale ? <span className="not" aria-hidden="true">{progress}</span> : now && <span className="not">{clockNote(now)}</span>}
            <span className="osynlig">{progress ?? (now ? (now.clock.running ? " Klockan går." : " Klockan står still.") : " Ingen träff är startad.")}</span>
          </span>}
          {lockOutput && (
            <button id="lock-output" type="button" className="hknapp" title="Pi:ns skärm visar sin vy igen, och tangentbordet och musen låses." onClick={lockOutput}>
              Lås skärmen
            </button>
          )}
          {admin && !props.archive && (
            <>
              <button id="connect" type="button" className="hknapp" aria-expanded={menu === "anslut"} aria-controls="connect-panel" onClick={() => toggle("anslut")}>
                Anslut
              </button>
              <a id="waiting" className={"hknapp" + (waiting > 0 ? " har" : "")} href="/drift/klienter" onClick={linkClick(navigate, "/drift/klienter")}>
                Väntar <b id="waiting-count">{waiting}</b>
              </a>
            </>
          )}
          {/* Inställningar, always to the left of the account (TRAFIK-30, H48). */}
          <a id="gear" className="hknapp kugge" href="/installningar" aria-label="Inställningar" title="Inställningar" {...tab("/installningar")}>
            <Gear />
          </a>
          {loggedIn && tokens != null && tokensUrl ? (
            <a id="tokens" className="hknapp" href={tokensUrl} title="Saldot i TrainMeet ID. Där köper du fler.">
              {tokens.toLocaleString("sv-SE")} tokens
            </a>
          ) : null}
          {loggedIn ? (
            <button id="logout" type="button" className="hknapp" title={person ? `Inloggad som ${person}` : undefined} onClick={props.onLogOut}>
              {person ? <span className="tm-person">{person} · </span> : null}Logga ut
            </button>
          ) : (
            <a className="tm-knapp primar loggain" href="/" onClick={linkClick(navigate, "/")}>
              Logga in
            </a>
          )}
        </div>
      </header>
      {owner && props.startNotice && (
        <div className="startbesked" role="alert">
          <div>{props.startNotice} <strong>{progress ?? (now ? runningSince(now) : "Ingen träff körs.")}</strong></div>
          <button type="button" className="tm-knapp" onClick={props.dismissStartNotice}>Stäng</button>
        </div>
      )}
      {admin && !props.archive && menu === "anslut" && <Anslut key={props.joining?.run ?? "loading"} {...props} />}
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
  const started = now.run_started && new Date(now.run_started).toLocaleString("sv-SE");
  return `Drift kör ${meetTitle(now)}, ${dayName(now.traffic_day)}, dag ${now.game_day}.${started ? " Startad " + started + "." : ""}`;
}

/** Byt träff (TRAFIK-29): one click changes the meet, and Drift runs the one chosen (H40). */
function BytTraff({ now, nowStatus = "ready", choices, asked, onStart }: HeaderProps) {
  const running = now ? `${now.meet_id}:${now.version}` : null;
  const [day, setDay] = useState<Weekday>(now?.traffic_day ?? "mon");
  const [armed, setArmed] = useState(false);
  const current = choices.find((choice) => choice.value === running);
  return (
    <div id="byt-traff" className="tm-panel bytpanel" role="dialog" aria-label="Byt träff">
      <div className="tm-panel-rubrik">
        <h2>Byt träff</h2>
      </div>
      {nowStatus !== "ready" ? <p role="status">Hämtar pågående körning …</p> :
        now?.run_started && <p className="liten" role="status">{runningSince(now)}</p>}
      <ul className="traffar">
        {choices.map((choice) => {
          const runs = choice.value === running;
          return (
            <li key={choice.value}>
              <button type="button" className={"traff" + (choice.value === asked ? " vald" : "")} aria-current={runs ? "true" : undefined} disabled={runs || nowStatus !== "ready"} onClick={() => onStart(choice, day)}>
                <span className="vad">
                  <b>{choice.name}</b>
                  <span>{choice.note}</span>
                </span>
                {runs && <span className="kor">Drift kör</span>}
                {!runs && choice === PROVBANAN && <span className="prov">Prov</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <label className="dag">
        Trafikdag{" "}
        <select id="new-day" value={day} onChange={(event) => { setArmed(false); setDay(event.target.value as Weekday); }}>
          {WEEKDAYS.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="liten">Ett klick byter träff, och Drift kör den du väljer. Den gamla arkiveras, och boxar och klienter ansluter med den nya koden. Versionerna publiceras i Planering.</p>
      <div className="panelfot">
        <a href="/planering">Alla träffar</a>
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
              onStart(current, day);
            }}
          >
            {armed ? "Tryck igen för att börja om" : "Börja om med samma träff"}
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

/** Anslut (S2): the meet's code, the address a box and a screen open, and the QR code. */
function Anslut({ joining, joinedAt, now, navigate, onMenu }: HeaderProps) {
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading");
  const close = () => {
    onMenu(null);
    document.getElementById("connect")?.focus();
  };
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
    <section id="connect-panel" className="anslut" aria-label="Anslut">
      <div className="anslut-rubrik">
        <h2>Anslut till {now?.name || "träffen"}</h2>
        <button type="button" className="tm-knapp" onClick={close}>Stäng</button>
      </div>
      <div className="anslut-val">
        <div className="anslut-steg">
          <h3>På träffnätet</h3>
          <p><b>Fysisk TMBox</b> söker efter Hubben på nätet. Tilldela driftplats och sida i Klienter.</p>
          <p><b>TKL och TMBox iPhone</b> kan hitta Hubben utan kod. Om den saknas, kontrollera nätet eller ange adressen. Godkänn driftplatsen i <a href="/drift/klienter" onClick={follow("/drift/klienter")}>Klienter</a>.</p>
          <p><b>Lokföraren</b> har en egen QR-kod under <a href="/drift/forare" onClick={follow("/drift/forare")}>Förare</a>.</p>
        </div>
        <div className="anslut-steg">
          <h3>Kod och länkar</h3>
          {image === "loading" && <p role="status">Hämtar kod och QR …</p>}
          {image === "failed" && <p role="alert">Koden kunde inte bekräftas. Stäng Anslut och öppna igen.</p>}
          <div className="anslut-bild" hidden={image !== "ready"}>
            {joining && image !== "failed" && <img id="connect-qr" onLoad={() => setImage("ready")} onError={() => setImage("failed")} src={connectPicture(joinedAt, joining.run)} alt="QR-kod som öppnar webbläsarboxen" width={152} height={152} />}
            {image === "ready" && joining && <div>
              <p id="connect-code" className="anslutkod">{joining.code}</p>
              <p>Över internet anger TKL och TMBox iPhone koden. QR-koden öppnar webbläsarboxen.</p>
            </div>}
          </div>
          {image === "ready" && joining && <div>
            <p><b>Webbläsarbox</b> <span id="connect-url" className="tm-mono">{address(joining.url)}</span></p>
            <p><b>Skärm</b> <span id="connect-screen" className="tm-mono">{address(joining.url.replace("/box#", "/skarm#"))}</span></p>
          </div>}
        </div>
      </div>
    </section>
  );
}
