import { Skylt } from "@trainmeet/design";
import { hub, outputOf } from "@trainmeet/hubben";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { fetchClock, fetchLayer, fetchPackage, fetchPicture, followPictures, join, joinOutput, PICTURE_TIMEOUT, savedKey, saveKey, type Package, type ScreenPicture } from "./api";
import { BanaView } from "./Bana";
import { DiagramView } from "./Diagram";
import { OversiktView } from "./Oversikt";
import { Klocka, type ClockFace } from "./Klocka";
import { Skarmlas } from "./Las";
import { LanguageButton, t, useLanguage } from "./i18n";

export { clockText } from "./Klocka";

// A meet screen in the browser (SKARM-14): join with the code, wait under Väntar for a view,
// then show it, drawn for 1920 × 1080 and scaled to the screen. On the Pi's own outputs
// (/skarm?utgang=1 and 2) the screen joins the hub on the Pi by itself and lands under Väntar
// (SKARM-10). It is locked, and the hub's PIN unlocks it (S4, Las.tsx).

export type ScreenProps = {
  picture: ScreenPicture | null;
  /** The package the views that draw the line draw on. */
  pkg?: Package | null;
  /** The meet's own clock face, when the analog clock shows custom:<id>. */
  face?: ClockFace | null;
  /** Light or dark: a clock pack's dark layers are used in the dark. */
  theme?: "morkt" | "ljust";
  fetchedAt: number;
  now: number;
  message: string;
  code: string;
  /** The screen's name before it has one: Pi:ns skärm 1 on the Pi's first output. */
  name?: string;
  /** Joining the Hub or waiting for the first picture with a known key. */
  connecting?: boolean;
  /** No valid screen picture over either transport for four intervals. */
  offline?: boolean;
  onReconnect?: () => void;
  onJoin?: (name: string, code: string) => Promise<void> | void;
};

/** What a screen on the Pi's output is called in Klienter until someone renames it. */
export const outputName = (output: number) => t("Pi:ns skärm {output}", { output });

/** A polling generation: as soon as a newer refresh starts, older answers may no longer change the screen. */
export class RefreshGenerations {
  private latest = 0;
  private active?: AbortController;

  start() {
    this.cancel();
    const generation = this.latest;
    return () => generation === this.latest;
  }

  cancel() {
    this.latest += 1;
    this.active?.abort();
  }

  /** Layers are read in order. Give each one four intervals, even when
   * the whole pack takes longer. Decoding can stall after fetch is done. */
  async read<T>(load: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
    const request = new AbortController();
    this.active = request;
    const timeout = setTimeout(() => request.abort(), PICTURE_TIMEOUT);
    const stopped = new Promise<null>(resolve => {
      request.signal.onabort = () => resolve(null);
    });
    try {
      return await Promise.race([stopped, load(request.signal)]);
    } finally {
      clearTimeout(timeout);
      request.signal.onabort = null;
      if (this.active === request) this.active = undefined;
    }
  }
}

/** Everything on the screen, from the state. No fetching here, so it can be rendered in tests. */
export function Screen({ picture, pkg = null, face = null, theme = "morkt", fetchedAt, now, message, code, name = t("Skärm"), connecting = false, offline = false, onJoin, onReconnect }: ScreenProps) {
  if (connecting) {
    return (
      <section id="connecting" className="vantar">
        <Skylt className="skylt" />
        <h1>{t("Ansluter")}</h1>
        <p id="message" role="status">
          {message || t("{name} väntar på hubben.", { name })}
        </p>
        {onReconnect && message && <button type="button" onClick={onReconnect}>{t("Anslut på nytt")}</button>}
      </section>
    );
  }
  if (!picture) return <JoinForm message={message} code={code} given={name} onJoin={onJoin} />;
  if (!picture.view) {
    return (
      <section id="waiting" className="vantar">
        <Skylt className="skylt" />
        <h1>{t("Väntar på en vy")}</h1>
        <p role="status">
          <b id="screen-name">{picture.name}</b>{offline ? t(" väntar på kontakt med Hubben.") : t(" är ansluten.")}
          {!offline && <span>{t("Välj vad den ska visa under Klienter.")}</span>}
        </p>
      </section>
    );
  }
  // The screen can lose the Hub, or the Hub can lose its leader. Keep the
  // original reading and assignment intact. Stop interpolation only on screen.
  const notice = offline ? t("Kontakt saknas") : picture.leader_silent ? t("Inga nya besked") : undefined;
  const reading = {
    picture: notice ? { ...picture, clock: { ...picture.clock, running: false } } : picture,
    fetchedAt, now, notice,
  };
  if (picture.view === "tracks") return <BanaView {...reading} pkg={pkg} />;
  if (picture.view === "graph") return <DiagramView {...reading} pkg={pkg} />;
  if (picture.view === "overview") return <OversiktView {...reading} pkg={pkg} />;
  return <Klocka {...reading} face={face} theme={theme} offline={offline} />;
}

function JoinForm({ message, code, given, onJoin }: { message: string; code: string; given: string; onJoin?: ScreenProps["onJoin"] }) {
  const [name, setName] = useState(given);
  const [typed, setTyped] = useState(code);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const reply = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!message || busy) return;
    // At large text sizes the reply can fall below the fold. Keep the
    // focused control in sight too, without moving focus out of the form.
    const active = document.activeElement;
    if (active !== document.body && !active?.closest("#login-form")) return;
    reply.current?.scrollIntoView({ block: "nearest" });
    if (active !== document.body) active?.scrollIntoView({ block: "nearest" });
  }, [busy, message]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onJoin || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await onJoin(name.trim(), typed.trim());
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <section id="login" className="anslut">
      <Skylt className="skylt" />
      <h1>{t("Anslut skärmen")}</h1>
      <p>{t("Skriv träffens kod. Trafikledningen väljer sedan vad skärmen visar.")}</p>
      <form id="login-form" aria-busy={busy} onSubmit={submit}
        onFocus={event => event.target.scrollIntoView({ block: "nearest" })}>
        <label>
          {t("Skärmens namn")} <input id="name" readOnly={busy} maxLength={40} required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {t("Kod")} <input id="code" readOnly={busy} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {/* The submit guard also blocks Enter. Keep focus here for a deliberate retry. */}
        <button type="submit" aria-disabled={busy}>{busy ? t("Ansluter …") : t("Anslut")}</button>
      </form>
      <p id="message" role="alert" ref={reply}>
        {message}
      </p>
      <LanguageButton />
    </section>
  );
}

/** Follow this screen's picture, falling back to HTTP. Move the clock on every second. */
export function App() {
  useLanguage();
  const [key, setKey] = useState<string | null>(savedKey);
  const [picture, setPicture] = useState<ScreenPicture | null>(null);
  const [pkg, setPkg] = useState<Package | null>(null);
  const [face, setFace] = useState<ClockFace | null>(null);
  const [theme, setTheme] = useState<"morkt" | "ljust">(() => (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "ljust" : "morkt"));
  const [fetchedAt, setFetchedAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [message, setMessage] = useState("");
  const pkgKey = useRef<string | null>(null);
  const faceKey = useRef<string | null>(null);
  const refreshGenerations = useRef(new RefreshGenerations());
  const sessions = useRef(new RefreshGenerations());
  const stopWatching = useRef<() => void>(() => {});
  const code = new URLSearchParams(window.location.hash.slice(1)).get("kod") ?? "";
  const output = outputOf(window.location.search);
  // Anslut på nytt asks for the code. Until then a Pi output joins by itself.
  const [manual, setManual] = useState(false);
  const automatic = output !== null && !manual;
  const connecting = !picture && (automatic || key !== null);
  // Locked until the hub says it has no PIN yet; out of reach, it stays locked.
  const [setUp, setSetUp] = useState(true);

  useEffect(() => {
    if (output === null) return;
    // Both displays can be running before the organiser finishes first
    // setup on a different device. Stop checking as soon as it is confirmed.
    let stopped = false;
    let timer = 0;
    let request: AbortController;
    const check = async () => {
      request = new AbortController();
      timer = window.setTimeout(() => request.abort(), PICTURE_TIMEOUT);
      const info = await hub.info(request.signal).catch(() => null);
      if (stopped) return;
      window.clearTimeout(timer);
      // Only an explicit "no PIN yet" permits the setup link on the display.
      setSetUp(info?.set_up !== false);
      if (info?.set_up !== true) timer = window.setTimeout(check, 2000);
    };
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      request.abort();
    };
  }, [output]);

  useEffect(() => {
    const session = sessions.current;
    if ((output !== 1 && output !== 2) || key || manual) return () => session.cancel();
    const current = session.start();
    let timer = 0;
    const attempt = async () => {
      if (!current()) return;
      // The fixed output reuses its row on each attempt (SKARM-10).
      const joined = await session.read(signal => joinOutput(output, signal)) ?? { retry: t("Hubben svarar inte.") };
      if (!current()) return;
      if ("key" in joined) {
        saveKey(joined.key);
        setMessage("");
        setKey(joined.key);
        return;
      }
      if ("form" in joined) {
        setMessage("");
        setManual(true);
        return;
      }
      setMessage(t("{retry} Försöker igen.", { retry: joined.retry }));
      timer = window.setTimeout(() => void attempt(), 2000);
    };
    // Do not register an output from an effect already cleaned up.
    void Promise.resolve().then(attempt);
    return () => {
      session.cancel();
      window.clearTimeout(timer);
    };
  }, [output, key, manual]);

  const refreshAssets = useCallback(async (picture: ScreenPicture) => {
    if (!key) return;
    const assets = refreshGenerations.current;
    const current = assets.start();
    if (picture.view === "clock") {
      const shown = await assets.read(signal => fetchClock(key, signal));
      if (!current()) return;
      const mark = shown?.style?.startsWith("custom:") ? shown.sha256 : null;
      if (mark !== faceKey.current) {
        faceKey.current = null;
        setFace(null);
      }
      if (shown?.id && shown.motion && mark && mark !== faceKey.current) {
        // Do not display or remember an incomplete pack. A later poll retries it.
        const id = shown.id;
        const names = shown.layers;
        if (!Array.isArray(names) || !["dial", "hour", "minute"].every((name) => names.includes(name))) return;
        if (shown.dark && !Array.isArray(shown.dark)) return;
        const layers: Record<string, string> = {};
        const dark: Record<string, string> = {};
        for (const name of names) {
          const url = await assets.read(signal => fetchLayer(key, id, name, mark, signal));
          if (!current() || !url) return;
          layers[name] = url;
        }
        for (const name of shown.dark ?? []) {
          const url = await assets.read(signal => fetchLayer(key, id, `dark-${name}`, mark, signal));
          if (!current() || !url) return;
          dark[name] = url;
        }
        faceKey.current = mark;
        setFace({ id: shown.id, name: shown.name ?? shown.id, motion: shown.motion, layers, dark });
      }
    } else if (faceKey.current) {
      faceKey.current = null;
      setFace(null);
    }
    // The package is fetched once, and again when the version or a driftändring changes it.
    const wanted = picture.package;
    const seen = picture.now;
    // Older hubs can use the same package key for different meets. Hide the previous
    // map in the same render as the new picture, before waiting for a replacement.
    const map = wanted && seen ? JSON.stringify([seen.meet_id, seen.version, wanted]) : null;
    if (map !== pkgKey.current) {
      pkgKey.current = null;
      setPkg(null);
    }
    if (map && wanted && seen && map !== pkgKey.current) {
      const read = await assets.read(signal => fetchPackage(key, wanted, seen.meet_id, signal));
      if (!current()) return;
      if (read) {
        pkgKey.current = map;
        setPkg(read);
      }
    }
  }, [key]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => setTheme(media.matches ? "ljust" : "morkt");
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!key) return;
    let stopped = false;
    let asking = 0;
    let connection: AbortController | null = null;
    let loading: { mark: string } | null = null;
    const show = (next: ScreenPicture) => {
      if (stopped) return;
      setMessage("");
      setPicture(next);
      setFetchedAt(Date.now());
      // Do not starve a slow map or dial on every tick. A different view or
      // package must nevertheless replace it immediately, even during a read.
      const mark = JSON.stringify([next.view, next.package, next.now?.meet_id, next.now?.version]);
      if (loading?.mark === mark) return;
      const read = { mark };
      loading = read;
      void refreshAssets(next).finally(() => {
        if (loading === read) loading = null;
      });
    };
    const gone = () => {
      refreshGenerations.current.cancel();
      saveKey(null);
      setKey(null);
      setPicture(null);
      setPkg(null);
      pkgKey.current = null;
      setFace(null);
      faceKey.current = null;
      setMessage(automatic ? "" : t("Skärmen är inte ansluten längre. Anslut igen med koden."));
    };
    const again = () => { asking = window.setTimeout(() => void ask(), 2000); };
    const ask = async () => {
      if (stopped || document.hidden) return;
      const current = new AbortController();
      connection = current;
      const timeout = window.setTimeout(() => current.abort(), PICTURE_TIMEOUT);
      const fetched = await fetchPicture(key, current.signal);
      window.clearTimeout(timeout);
      if (stopped || current !== connection) return;
      if (fetched && !current.signal.aborted) {
        if ("gone" in fetched) return gone();
        show(fetched.picture);
        if (fetched.events) {
          const result = await followPictures(key, current, picture => {
            if (current === connection) show(picture);
          });
          if (stopped || current !== connection) return;
          if (result === "gone") return gone();
        }
      } else {
        setMessage(t("Väntar på den första bilden från Hubben. Försöker igen."));
      }
      again();
    };
    const cancel = () => {
      window.clearTimeout(asking);
      connection?.abort();
      connection = null;
      refreshGenerations.current.cancel();
      loading = null;
    };
    // A stream still reports the network on which it was opened. Never
    // restore its Wi-Fi code, even if an old picture arrives after abort.
    const hide = () => {
      cancel();
      setPicture(p => p?.share?.wifi ? { ...p, share: { wifi: false, link: p.share.link } } : p);
    };
    const refresh = () => { hide(); void ask(); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    // A Pi can be reached on the meet's Wi-Fi even without internet.
    const offline = () => { hide(); again(); };
    const network = (navigator as Navigator & { connection?: EventTarget }).connection;
    network?.addEventListener("change", refresh);
    window.addEventListener("offline", offline);
    window.addEventListener("online", refresh);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", refresh);
    void ask();
    const ticking = window.setInterval(() => setNow(Date.now()), 1000);
    stopWatching.current = () => {
      stopped = true;
      cancel();
      window.clearInterval(ticking);
      network?.removeEventListener("change", refresh);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", refresh);
    };
    return stopWatching.current;
  }, [key, refreshAssets, automatic]);

  const onJoin = async (name: string, typed: string) => {
    // Joining by code creates a new row. Never send it again on a timer.
    setMessage("");
    const session = sessions.current;
    const current = session.start();
    const joined = await session.read(signal => join({ name, code: typed }, signal));
    if (!current()) return;
    if (!joined || "problem" in joined) {
      setMessage(joined?.problem ?? t("Svaret uteblev. Kontrollera Klienter innan du försöker igen."));
      return;
    }
    saveKey(joined.key);
    setMessage("");
    setKey(joined.key);
  };

  /** Forget the key and ask for the code. On the Pi this requires an unlocked output. */
  const reconnect = () => {
    stopWatching.current();
    saveKey(null);
    setKey(null);
    setPicture(null);
    setPkg(null);
    pkgKey.current = null;
    setFace(null);
    faceKey.current = null;
    setMessage("");
    setManual(true);
  };

  return (
    <main>
      <Screen picture={picture} pkg={pkg} face={face} theme={theme} fetchedAt={fetchedAt} now={now} message={message} code={code}
        offline={now - fetchedAt >= PICTURE_TIMEOUT}
        name={output === null ? undefined : outputName(output)} connecting={connecting} onJoin={onJoin}
        onReconnect={output === null ? reconnect : undefined} />
      {output !== null && <Skarmlas output={output} setUp={setUp} joined={key !== null} onReconnect={reconnect} />}
    </main>
  );
}
