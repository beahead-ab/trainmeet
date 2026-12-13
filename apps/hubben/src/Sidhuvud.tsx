import { BottomNav, linkClick, ProductName, Skylt, type NavItem } from "@trainmeet/design";
import { useState } from "react";
import { connectPicture, hub, type Joining, type Now, type Weekday } from "./api";
import { clockNote, clockText, meetTitle, PROVBANAN, WEEKDAYS, type MeetChoice } from "./traff";
import { openedOnOutput, openOnOutput, outputAddress, useRelock } from "./utgang";

// The header (S2, TRAFIK-12): the same for everyone. It always has the meet with Byt träff,
// the meet clock, Anslut and Väntar; logged in, one also gets the buttons (S1). Planering and
// Drift are tabs side by side, as in the spec's picture of the header.

// Förare and Förarna came with Lokföraren: nine pages in all (TRAFIK-14, H77).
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

export function Sidhuvud(props: HeaderProps) {
  const { current, viewed, bottom, hubName, admin, owner = admin, loggedIn = admin, person, tokens, tokensUrl, now, elapsedMs, waiting, menu, navigate, onMenu } = props;
  const toggle = (which: Menu) => onMenu(menu === which ? null : which);
  const lockOutput = useOutputLock(props.leave ?? goTo);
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
            <button id="change-meet" type="button" className="traffval" aria-expanded={menu === "byt"} aria-controls="byt-traff" onClick={() => toggle("byt")}>
              <span className="osynlig">Byt träff: </span>
              {now ? meetTitle(now) : hubName} <span aria-hidden="true">▾</span>
            </button>
            {menu === "byt" && <BytTraff key={JSON.stringify([now?.meet_id, now?.version, now?.traffic_day, now?.game_day, now?.withdrawn, currentAvailable, owner, admin, person])} {...props} />}
          </div>
        ) : (
          <span id="meet-name" className="traffval">
            {now ? meetTitle(now) : hubName}
          </span>
        )}
        <nav className="tm-flikar" aria-label="Hubben" onFocus={event => event.target.scrollIntoView({block: "nearest", inline: "nearest"})}>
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
        <span className="tm-fyll" />
        <div className="tm-hoger">
          {!props.archive && <span id="clock" className={"klocka" + (now?.clock.running ? " gar" : "")} title="Träffklockan">
            <span className="lampa" aria-hidden="true" />
            <b>{clockText(now, elapsedMs)}</b>
            {now && <span className="not">{clockNote(now)}</span>}
            <span className="osynlig">{now ? (now.clock.running ? " Klockan går." : " Klockan står still.") : " Ingen träff är startad."}</span>
          </span>}
          {lockOutput && (
            <button id="lock-output" type="button" className="hknapp" title="Pi:ns skärm visar sin vy igen, och tangentbordet och musen låses." onClick={lockOutput}>
              Lås skärmen
            </button>
          )}
          {/* Inställningar, always to the left of the account (TRAFIK-30, H48). */}
          <a id="gear" className="hknapp kugge" href="/installningar" aria-label="Inställningar" title="Inställningar" {...tab("/installningar")}>
            <Gear />
          </a>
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
      {admin && !props.archive && menu === "anslut" && <Anslut key={props.joining?.run ?? "loading"} joining={props.joining} at={props.joinedAt} />}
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

/** Byt träff (TRAFIK-29): one click changes the meet, and Drift runs the one chosen (H40). */
function BytTraff({ now, choices, asked, onStart }: HeaderProps) {
  const running = now ? `${now.meet_id}:${now.version}` : null;
  const [day, setDay] = useState<Weekday>(now?.traffic_day ?? "mon");
  const [armed, setArmed] = useState(false);
  const current = choices.find((choice) => choice.value === running);
  return (
    <div id="byt-traff" className="tm-panel bytpanel" role="dialog" aria-label="Byt träff">
      <div className="tm-panel-rubrik">
        <h2>Byt träff</h2>
      </div>
      <ul className="traffar">
        {choices.map((choice) => {
          const runs = choice.value === running;
          return (
            <li key={choice.value}>
              <button type="button" className={"traff" + (choice.value === asked ? " vald" : "")} aria-current={runs ? "true" : undefined} disabled={runs} onClick={() => onStart(choice, day)}>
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

/** Anslut (S2): the meet's code, the address a box and a screen open, and the QR code. */
function Anslut({ joining, at }: { joining: (Joining & { run: string }) | null; at: number }) {
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading");
  if (image === "failed") {
    return <section id="connect-panel" className="anslut" role="alert">Koden kunde inte bekräftas. Stäng Anslut och öppna igen.</section>;
  }
  return (
    <section id="connect-panel" className="anslut" aria-label="Anslut">
      <div>
        <p className="etikett">På träffnätet</p>
        <p className="liten">TKL hittar en annonserande hubb själv. Godkänn driftplatsen i Klienter.</p>
        <p className="etikett">Kod för webbläsare, telefoner och TKL över internet</p>
        {image === "loading" && <p role="status">Hämtar kod och QR …</p>}
        <div hidden={image !== "ready"}>
          <p id="connect-code" className="anslutkod">
            {joining?.code ?? "------"}
          </p>
          <p className="liten">
            Eller skanna koden med telefonen. Boxen öppnas på{" "}
            <span id="connect-url" className="tm-mono">
              {joining?.url ?? ""}
            </span>
          </p>
          <p className="liten">
            En skärm öppnar{" "}
            <span id="connect-screen" className="tm-mono">
              {joining?.url.replace("/box#", "/skarm#") ?? ""}
            </span>
          </p>
        </div>
      </div>
      {joining && <img id="connect-qr" hidden={image !== "ready"} onLoad={() => setImage("ready")} onError={() => setImage("failed")} src={connectPicture(at, joining.run)} alt="QR-kod som öppnar boxen med koden" width={180} height={180} />}
    </section>
  );
}
