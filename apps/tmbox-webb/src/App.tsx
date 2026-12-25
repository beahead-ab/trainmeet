import { commandId, ProductName, Skylt } from "@trainmeet/design";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { fetchFrame, follow, logIn, readSession, sendKeys, writeSession, type BoxSession, type Frame, type Key } from "./api";
import { columnsOf, displayLines, extras, guardNewView, KeyReply, KEYS, keyFor, labels, press, webDetails, type ReplyLine, type SendKey } from "./box";

// TMBox web (BOXWEB-01–BOXWEB-14): one box per tab. Drift draws the picture (16×2 or 20×4);
// this page shows it, keeps the typed train number until #, and sends the keys.

// The old terminal16 web client's link timeout. Independent of the station's
// staffing status in Drift (F14, 45 seconds).
export const SILENCE_MS = 15_000;

const TONES: Record<string, number[]> = {
  incoming_request: [880, 0, 880],
  request_denied: [392, 0, 262],
  request_approved: [523, 659],
  incoming_train: [660, 0, 660],
};

/** On /provbanan/box the box joins a Provbanan run; on /box the hub's meet. */
export const onProvbanan = (path: string) => path.startsWith("/provbanan");

/** A new assignment changes the entry context, but the same box in the same run
 * keeps its two counters. Older pictures without an identity still use the entry
 * context, as in the firmware. */
export function acceptsFrame(before: Frame | null, next: Frame): boolean {
  if (!before) return true;
  const sameBox = before.device_id && before.device_id === next.device_id
    && before.attention?.epoch && before.attention.epoch === next.attention?.epoch;
  if (before.entry.context !== next.entry.context && !sameBox) return true;
  return next.revision > before.revision || (next.revision === before.revision && next.view_revision >= before.view_revision);
}

export type FrameVisit = {
  current: () => boolean;
  accept: (frame: Frame) => boolean;
  cancel: () => void;
};

/** One receiving context per web-box session; old HTTP, SSE and ack answers expire together. */
export class SessionFrames {
  private generation = 0;

  begin(): FrameVisit {
    const generation = ++this.generation;
    let frame: Frame | null = null;
    const current = () => generation === this.generation;
    return {
      current,
      accept: (next) => {
        if (!current() || !acceptsFrame(frame, next)) return false;
        frame = next;
        return true;
      },
      cancel: () => {
        if (current()) this.generation += 1;
      },
    };
  }

  invalidate() {
    this.generation += 1;
  }
}

export type BoxPageProps = {
  provbanan: boolean;
  hubName: string;
  session: BoxSession | null;
  frame: Frame | null;
  entry: string | null;
  message: string;
  loginError: string;
  joining?: boolean;
  code: string;
  onLogIn?: (name: string, code: string, display: { rows: 2 | 4; cols: 16 | 20 }) => void;
  onPress?: (key: Key) => void;
  reply?: ReplyLine;
  stale?: boolean;
  unconfirmed?: string;
  onDismiss?: () => void;
  onLeave?: () => void;
};

/** Everything on the page, from the state. No fetching here, so it can be rendered in tests. */
export function BoxPage(props: BoxPageProps) {
  const { provbanan, hubName, session } = props;
  if (session && extras(props.frame).waiting) return <main className="tmbox ansluten"><Waiting {...props} session={session} /></main>;
  if (session) return <main className="tmbox ansluten"><Box {...props} session={session} /></main>;
  return (
    <main className="tmbox ansluten">
      <Head provbanan={provbanan} hubName={hubName} />
      <LoginCard {...props} />
      <Steps provbanan={provbanan} />
      <footer className="boxfot">{provbanan ? <a href="/provbanan">← Provbanan</a> : <a href="/">← Hubben</a>}</footer>
    </main>
  );
}

/** The head until the box has its place (bild web-vantar). */
function Head({ provbanan, hubName }: Pick<BoxPageProps, "provbanan" | "hubName">) {
  return (
    <header className="boxhuvud boxhuvud-fore">
      <a href={provbanan ? "/provbanan" : "/"} className="tm-marke" aria-label={provbanan ? "Till Provbanan" : "Till Hubben"}>
        <Skylt />
        <ProductName name="TMBOX" label="TMBox" />
      </a>
      <h1>TMBox web</h1>
      <div className="boxnamn">{hubName} · i webbläsaren</div>
    </header>
  );
}

function Steps({ provbanan }: Pick<BoxPageProps, "provbanan">) {
  const steps = provbanan
    ? [
        ["Öppna boxen", "Med koden som står på Provbanan under Boxar."],
        ["Ge den en plats", "Välj driftplats och sida för boxen på Provbanan."],
      ]
    : [
        ["Öppna boxen", "Från deltagarvyn eller med koden under Anslut."],
        ["Visa boxens namn", "Trafikledningen ger boxen en driftplats och en sida."],
      ];
  return (
    <section className="boxsteg" aria-labelledby="tre-steg">
      <h2 id="tre-steg">Anslut din TMBox i tre steg</h2>
      <ol>
        {[...steps, ["Klarera", "Med samma knappar som den riktiga boxen."]].map(([title, text]) => (
          <li key={title}>
            <b>{title}</b>
            <span>{text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Connected but without a place: no key does anything yet, so the box shows its name and its
 * own display, and the steps say what happens next (BOXWEB-02). */
function Waiting({ provbanan, hubName, session, frame, stale, onLeave }: BoxPageProps & { session: BoxSession }) {
  return (
    <section id="box" className="boxvantar" aria-labelledby="box-name">
      <Head provbanan={provbanan} hubName={hubName} />
      {stale && (
        <div className="boxkvitto avbrott" role="alert">
          <strong>Hubben svarar inte</strong>
          Bilden kan vara gammal. Boxen fortsätter försöka.
        </div>
      )}
      <div className="boxvantkort" role="status">
        <span className="boxrubrik">Väntar på station</span>
        <strong id="box-name">{session.name}</strong>
        <p>
          {provbanan ? "Ge boxen en driftplats under Boxar på Provbanan." : "Visa namnet för trafikledningen."} Boxen öppnas när den har fått driftplats och sida.
        </p>
        {provbanan ? null : <p className="boxlage">Ansluten · trafikledningen ser boxen under Väntar</p>}
      </div>
      <div className="boxskarm">
        <Display lines={displayLines(frame, null, null)} />
      </div>
      <Steps provbanan={provbanan} />
      <footer className="boxfot">
        <a href={provbanan ? "/provbanan" : "/"}>{provbanan ? "Provbanan" : "Hubben"}</a>
        <button id="logout" type="button" className="lank" onClick={onLeave}>Koppla från</button>
      </footer>
    </section>
  );
}

function Display({ lines }: { lines: string[] }) {
  const columns = columnsOf(lines);
  return (
    <div className="lcd-frame">
      <div id="lcd" className="lcd" role="img" aria-label={lines.join(". ")}>
        {lines.map((line, row) => (
          <div key={row} className="lcd-row" style={columns > 16 ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
            {[...line.normalize("NFC")].map((character, cell) => (
              <span key={cell} className="lcd-cell" style={columns > 16 ? { fontSize: `clamp(10px, ${(128 / columns).toFixed(2)}cqi, 19px)` } : undefined}>
                {character}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function LoginCard({ provbanan, loginError, joining, code, onLogIn }: BoxPageProps) {
  const [name, setName] = useState(() => `Box ${Math.floor(Math.random() * 90 + 10)}`);
  const [typed, setTyped] = useState(code);
  const [display, setDisplay] = useState("2x16");
  const error = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = error.current;
    if (!loginError || !el) return;
    // A failed request can finish below the keyboard. Leave focus alone if the
    // visitor has already moved to the header while waiting for the answer.
    if (document.activeElement !== document.body && !el.closest("#login")?.contains(document.activeElement)) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }, [loginError]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const [rows, cols] = display.split("x").map(Number);
    onLogIn?.(name.trim(), typed.trim(), { rows: rows === 4 ? 4 : 2, cols: cols === 20 ? 20 : 16 });
  };
  return (
    <section id="login" className="kort">
      <p className="ingress">
        Anslut boxen till {provbanan ? "en provkörning med koden som står på Provbanan under Boxar" : "träffen med koden som trafikledningen visar under Anslut"}. Varje flik blir en egen box.
      </p>
      <form id="login-form" className="falt" onSubmit={submit} aria-busy={joining}>
        <label>
          Boxens namn <input id="name" disabled={joining} maxLength={40} required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Kod <input id="code" disabled={joining} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <label>
          Display{" "}
          <select id="display" disabled={joining} value={display} onChange={(e) => setDisplay(e.target.value)}>
            <option value="2x16">16 × 2, som de flesta boxar</option>
            <option value="4x20">20 × 4</option>
          </select>
        </label>
        <button type="submit" disabled={joining}>{joining ? "Ansluter …" : "Anslut"}</button>
      </form>
      <p ref={error} tabIndex={-1} id="login-error" className="fel" role="alert">
        {loginError}
      </p>
    </section>
  );
}

function Box({ provbanan, session, frame, entry, message, reply, stale, unconfirmed, onDismiss, onPress, onLeave }: BoxPageProps & { session: BoxSession }) {
  const shown = labels(frame, entry);
  const extra = extras(frame);
  const lines = displayLines(frame, entry, reply ?? null);
  const web = webDetails(frame);
  const time = web && typeof frame?.web_time === "string" ? frame.web_time : null;
  const home = provbanan ? "/provbanan" : "/";
  const side = web && { both: "båda sidor", left: "vänster sida", right: "höger sida" }[web.side];
  return (
    <section id="box" aria-labelledby="box-name">
      <header className="boxhuvud">
        <a href={home} className="tm-marke" aria-label={provbanan ? "Till Provbanan" : "Till Hubben"}>
          <Skylt />
          <ProductName name="TMBOX" label="TMBox" />
        </a>
        {time && <time className="boxtid">{stale ? "–" : time}</time>}
        {web && frame ? (
          <>
            <h1 id="box-name">{frame.station} <span>{frame.station_code}</span></h1>
            <span className={web.running && !stale ? "boxfart gar" : "boxfart"}>{stale ? "Ingen kontakt" : web.running ? `Går · ×${web.speed.toLocaleString("sv-SE")}` : "Paus"}</span>
            <div className="boxnamn">TMBox web · {side} · {session.name}</div>
          </>
        ) : (
          <h1 id="box-name" className="boxnamn">{session.name + (frame && !extra.waiting ? ` · ${frame.station}` : "")}</h1>
        )}
      </header>
      {stale && (
        <div className="boxkvitto avbrott" role="alert">
          <strong>Hubben svarar inte</strong>
          {frame && "Bilden kan vara gammal. "}Knapparna är spärrade tills en ny bild kommer.
        </div>
      )}
      <p id="status" className="boxstatus">
        {entry !== null ? "Skriv tågnumret och tryck #. B suddar, * avbryter." : extra.status}
      </p>
      <p id="queue" className={`boxko${extra.queued ? " vantar" : ""}`} role="status">
        {extra.queue}
      </p>
      {unconfirmed && (
        <section className="boxkvitto">
          <div role="alert">
            <strong>Bekräftelse saknas</strong>
            {unconfirmed} Kontrollera läget innan du trycker igen.
          </div>
          <button type="button" className="lank" onClick={onDismiss}>Dölj beskedet</button>
        </section>
      )}
      <div className="tmbox-case">
        <Display lines={lines} />
        <div id="keypad" className="keypad">
          {/* With a current picture every key can be pressed, as on the box. */}
          {KEYS.map((key) => (
            <button key={key} type="button" disabled={stale || !frame} className={"key" + (/[A-D]/.test(key) ? " function" : "")} data-key={key} aria-label={shown[key] ? `${key} · ${shown[key]}` : key} onClick={() => onPress?.(key)}>
              {key}
            </button>
          ))}
        </div>
      </div>
      <div id="hints" className="key-hints">
        {Object.entries(shown).map(([key, label]) => (
          <span key={key}>
            <b>{key}</b>
            {label}
          </span>
        ))}
      </div>
      <p id="message" className="fel" role="status">
        {message}
      </p>
      {web && frame && web.upcoming.length > 0 && (
        <section className="boxtabell" aria-labelledby="tidtabell">
          <h2 id="tidtabell">Tidtabell · {frame.station}</h2>
          <ul>
            {web.upcoming.map((call, index) => (
              <li key={index}>
                <time>{call.time}</time>
                <span>{call.kind === "departure" ? "Avg" : "Ank"}</span>
                <b>{call.number}</b>
                <span>{call.kind === "departure" ? "mot" : "från"} {call.other}</span>
                <span>{call.track ? `spår ${call.track}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer className="boxfot">
        <a href={home}>{provbanan ? "Provbanan" : "Hubben"}</a>
        <button id="logout" type="button" className="lank" onClick={onLeave}>Koppla från</button>
      </footer>
      <p className="ingress tips">Använd siffror, A–D, * och # på tangentbordet. Backsteg är B och Esc är *. Enter aktiverar en markerad knapp eller länk och är annars #.</p>
    </section>
  );
}

/** The page: logs the tab in as a box, follows the picture and sends the keys. */
export function App() {
  const provbanan = onProvbanan(window.location.pathname);
  const [hubName, setHubName] = useState("Hubben");
  const [session, setSession] = useState<BoxSession | null>(readSession);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [entry, setEntry] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [unconfirmed, setUnconfirmed] = useState("");
  const [loginError, setLoginError] = useState("");
  const [joining, setJoining] = useState(false);
  const connecting = useRef(false);
  const shownAt = useRef(0);
  const updatedAt = useRef(0);
  const [stale, setStale] = useState(false);
  const [reply, setReply] = useState<ReplyLine>(null);
  const [keyReply] = useState(() => new KeyReply(setReply));
  const lost = useRef(false);
  const canPress = useRef<(() => boolean) | null>(null);
  const attention = useRef<Frame["attention"] | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const messageTimer = useRef(0);
  const frameRef = useRef<Frame | null>(null);
  const entryRef = useRef<string | null>(null);
  const sessionFrames = useRef(new SessionFrames());
  const activeSession = useRef<FrameVisit | null>(null);
  const code = new URLSearchParams(window.location.hash.slice(1)).get("kod") ?? "";

  useEffect(() => {
    fetch("/api/version")
      .then((r) => r.json())
      .then((v: { hub_name?: unknown }) => {
        if (typeof v.hub_name === "string") setHubName(v.hub_name);
      })
      .catch(() => undefined);
  }, []);

  const say = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(messageTimer.current);
    if (text) messageTimer.current = window.setTimeout(() => setMessage(""), 4000);
  }, []);

  const beep = useCallback((kind: string) => {
    try {
      audio.current ??= new AudioContext();
      let at = audio.current.currentTime;
      for (const tone of TONES[kind] ?? [660]) {
        if (tone) {
          const oscillator = audio.current.createOscillator();
          const gain = audio.current.createGain();
          oscillator.frequency.value = tone;
          gain.gain.value = 0.08;
          oscillator.connect(gain).connect(audio.current.destination);
          oscillator.start(at);
          oscillator.stop(at + 0.12);
        }
        at += 0.16;
      }
    } catch {
      // No sound in this browser; the picture still says it.
    }
  }, []);

  const show = useCallback(
    (next: Frame) => {
      const before = frameRef.current;
      if (before && next.entry.context !== before.entry.context) {
        keyReply.clear();
        entryRef.current = null;
        setEntry(null);
      }
      if (lost.current || guardNewView(before, next)) shownAt.current = performance.now();
      lost.current = false;
      setStale(false);
      const last = attention.current;
      const now = next.attention;
      if (last && now && now.epoch === last.epoch && now.seq > last.seq && now.kind) beep(now.kind);
      attention.current = now;
      frameRef.current = next;
      updatedAt.current = Date.now();
      setFrame(next);
    },
    [beep, keyReply],
  );

  const leave = useCallback((text: string) => {
    sessionFrames.current.invalidate();
    activeSession.current = null;
    writeSession(null);
    frameRef.current = null;
    entryRef.current = null;
    attention.current = null;
    setUnconfirmed("");
    window.clearTimeout(messageTimer.current);
    setMessage("");
    setSession(null);
    setFrame(null);
    setEntry(null);
    setLoginError(text);
  }, []);

  // The picture comes over the event stream; one that stops coming is fetched instead.
  useEffect(() => {
    if (!session) return;
    const visit = sessionFrames.current.begin();
    activeSession.current = visit;
    frameRef.current = null;
    entryRef.current = null;
    attention.current = null;
    setFrame(null);
    setEntry(null);
    updatedAt.current = Date.now();
    lost.current = false;
    setStale(false);
    let stream: AbortController | undefined;
    let snapshot: AbortController | undefined;
    const gone = () => {
      if (visit.current()) leave(provbanan ? "Provkörningen har gått ut. Anslut igen." : "Boxen är inte längre ansluten. Anslut igen.");
    };
    // The tab can be asleep for longer than the interval. Check again at
    // the key and before accepting an answer from an old connection.
    const currentPicture = () => {
      const age = Date.now() - updatedAt.current;
      if (!lost.current && (age < 0 || age >= SILENCE_MS)) {
        lost.current = true;
        keyReply.clear();
        setStale(true);
        entryRef.current = null;
        setEntry(null);
        stream?.abort();
        snapshot?.abort();
      }
      return !lost.current;
    };
    canPress.current = currentPicture;
    const receive = (next: Frame, signal: AbortSignal) => {
      if (!visit.current()) return;
      currentPicture();
      if (!signal.aborted && visit.accept(next)) show(next);
    };
    const read = async () => {
      if (!visit.current()) return;
      currentPicture();
      if (snapshot) return;
      const request = new AbortController();
      snapshot = request;
      const timeout = window.setTimeout(() => request.abort(), 5000);
      try {
        const got = await fetchFrame(session, request.signal);
        if (request.signal.aborted || !visit.current()) return;
        if (got === "gone") return gone();
        if (got) receive(got, request.signal);
      } finally {
        window.clearTimeout(timeout);
        snapshot = undefined;
      }
    };
    void read();
    void (async () => {
      while (visit.current()) {
        const connection = new AbortController();
        stream = connection;
        try {
          const result = await follow(session, connection.signal, picture => receive(picture, connection.signal));
          if (result === "gone" && !connection.signal.aborted) return gone();
        } catch {
          if (!visit.current()) return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 1000));
      }
    })();
    const fallback = window.setInterval(() => {
      if (!currentPicture() || Date.now() - updatedAt.current > 2500) void read();
    }, 1000);
    const refresh = () => { if (!document.hidden) void read(); };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
      canPress.current = null;
      keyReply.clear();
      stream?.abort();
      snapshot?.abort();
      visit.cancel();
      if (activeSession.current === visit) activeSession.current = null;
      window.clearInterval(fallback);
    };
  }, [session, show, leave, provbanan, keyReply]);

  const send = useCallback(
    async (key: SendKey) => {
      const current = frameRef.current;
      const visit = activeSession.current;
      if (!session || !current || !visit?.current()) return;
      const id = commandId();
      keyReply.begin(id, !key.train_number && current.keys[key.key]?.acts === false);
      const sent = await sendKeys(session, {
        command_id: id,
        view_token: current.view_token,
        key: key.key,
        train_number: key.train_number ?? null,
        entry_context: key.entry_context ?? null,
        boot: null,
      });
      if (!visit.current()) return;
      if (sent === "gone") return leave("Boxen är inte längre ansluten. Anslut igen.");
      const samePlace = keyReply.finish(id, sent === "unconfirmed");
      if (sent === "unconfirmed") {
        if (samePlace && key.train_number && canPress.current?.()) {
          entryRef.current = key.train_number;
          setEntry(key.train_number);
        }
        // The key may already have changed traffic. Never repeat it, or treat
        // a later picture from the stream as proof of what happened.
        const label = key.train_number ? "Sök tåg " + key.train_number : current.keys[key.key]?.label ?? key.key;
        setUnconfirmed(previous => previous ? "Flera knapptryck kan ha gått fram." : `”${label}” i ${current.station} kan ha gått fram.`);
        return;
      }
      if (!samePlace) return;
      if ("problem" in sent) return say(sent.problem);
      if (!canPress.current?.() || !visit.accept(sent.ack.frame)) return;
      if (sent.ack.status === "rejected" && sent.ack.message) say(sent.ack.message);
      show(sent.ack.frame);
    },
    [session, leave, say, show, keyReply],
  );

  const onPress = useCallback(
    (key: Key) => {
      if (!canPress.current?.()) return;
      try {
        audio.current ??= new AudioContext();
      } catch {
        // no sound
      }
      const pressed = press(frameRef.current, entryRef.current, key, performance.now() - shownAt.current);
      if (!keyReply.permits(pressed)) return;
      entryRef.current = pressed.entry;
      setEntry(pressed.entry);
      if (pressed.send) void send(pressed.send);
    },
    [send, keyReply],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!frameRef.current || event.target instanceof HTMLInputElement || event.metaKey || event.ctrlKey) return;
      const key = keyFor(event.key);
      if (!key) return;
      // Holding a key is one press, even if the next frame offers a new action.
      // Also suppress the browser's repeated activation of a focused button.
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      // Enter on a focused control must activate it, never send a second key to Drift.
      if (event.key === "Enter" && event.target instanceof Element && event.target.closest("button, a")) return;
      event.preventDefault();
      onPress(key);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onPress]);

  const onLogIn = async (name: string, typed: string, display: { rows: 2 | 4; cols: 16 | 20 }) => {
    // Each POST registers a separate box, even if only one reply reaches the tab.
    if (connecting.current) return;
    connecting.current = true;
    setJoining(true);
    const attempt = sessionFrames.current.begin();
    activeSession.current = null;
    try {
      audio.current ??= new AudioContext();
    } catch {
      // no sound
    }
    setLoginError("");
    const request = new AbortController();
    const timer = window.setTimeout(() => request.abort(), SILENCE_MS);
    try {
      const answer = await logIn({ name, code: typed, display }, request.signal);
      if (!attempt.current()) return;
      if (!answer.session) {
        const where = provbanan ? "Boxar på Provbanan" : "Väntar i Klienter";
        setLoginError(answer.unconfirmed
          ? answer.problem + " Kontrollera först om boxen syns under " + where + "."
          : answer.problem);
        return;
      }
      const box = { ...answer.session, name };
      writeSession(box);
      setSession(box);
    } finally {
      window.clearTimeout(timer);
      connecting.current = false;
      setJoining(false);
    }
  };

  return (
    <BoxPage
      provbanan={provbanan}
      hubName={hubName}
      session={session}
      frame={frame}
      entry={entry}
      message={message}
      reply={reply}
      stale={stale}
      unconfirmed={unconfirmed}
      onDismiss={() => setUnconfirmed("")}
      loginError={loginError}
      joining={joining}
      code={code}
      onLogIn={onLogIn}
      onPress={onPress}
      onLeave={() => leave("")}
    />
  );
}
