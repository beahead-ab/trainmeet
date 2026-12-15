// TrainMeet TKL's web app. Ställverket, Studio and Inställningar under one header; first start
// and the PIN lock before anything else (TKL18). Ställverket is level 0's list without a station
// model, and the panel at level 1–2 with one (#84). The place's snapshot is fetched when the hub
// hints that it changed, and every ten seconds besides; the last good one stays, marked old,
// when the hub cannot be reached. TKL started as a remote interlocking has its own pages
// (Fjarr.tsx, #36 del c), and a station's TKL gets the tab Fjärr while it controls a neighbour.
// TKL in the cloud with TrainMeet ID (#88, Konto.tsx) starts with the login instead, then Dina
// stationer; the account row stands over the pages, and a preview run is marked PROV.
import { BottomNav, commandId, Header, TrackQuestions, type NavItem } from "@trainmeet/design";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, Problem, TKL, type Action, type CallHere, type Clearance, type Connection, type Snapshot, type TrackAnswer, type State, type Studio as StudioData, type View } from "./api";
import { usePlaceView } from "./usePlaceView";
import { useConnection } from "./useConnection";
import { DelaStationen } from "./DelaStationen";
import { DelSida } from "./Delar.tsx";
import { FirstStartChoice, FjarrApp, FjarrSida } from "./Fjarr.tsx";
import { fjarrApi } from "./fjarrapi";
import { Locked } from "./Forsta";
import { happenings, type Happening } from "./handelser";
import { Installningar, type Part } from "./Installningar";
import { newer, useProgram } from "./Uppdatering";
import { DinaStationer, Inloggning, Kontorad, STATIONER } from "./Konto";
import { KopplaIn } from "./KopplaIn.tsx";
import { Rita } from "./Rita.tsx";
import { play, readSounds, saveSounds, soundKey, type Sounds } from "./ljud";
import { clockAt, revisionOf } from "./niva0";
import { Prova } from "./Prova";
import { ProvChip, ProvRad } from "./Provmarkering";
import { screenNumber } from "./skal";
import { Sparplan } from "./Sparplan.tsx";
import { StallverketSida } from "./Stallverk12";
import { StudioInstallningar } from "./StreamDeckStudio";
import { Stallverket } from "./Stallverket";
import { Studio } from "./Studio";

type Page = "stallverket" | "studio" | "installningar" | "fjarr";
const PAGES: Record<Page, string> = { stallverket: "/", studio: "/studio", installningar: "/installningar", fjarr: "/fjarr" };
const pageOf = (path: string): Page =>
  path.startsWith("/studio") ? "studio" : path.startsWith("/installningar") ? "installningar" : path.startsWith("/fjarr") ? "fjarr" : "stallverket";
/** Fjärr (#36 del c, FR3): the neighbours the station's TKL controls, with the same fjärrbild as
 * a remote interlocking, and Tåg och klarering for them. */
const FJARR_KLARERING = "/fjarr/klarering";
const SPARPLAN = "/studio/sparplan";
const KOPPLA_IN = "/studio/koppla-in";
const RITA = "/studio/rita";
/** Studio › Dela stationen (#87 del b): the station's parts, next to Rita. */
const DELA = "/studio/dela";
const PROVA = "/studio/prova";
const STUDIO_INSTALLNINGAR = "/studio/installningar";
/** A part's own screen (TKL102): /del/<id>, behind the same PIN as TKL. */
const PART = /^\/del\/([^/?#]+)/;
const REFRESH_MS = 10_000;
const REQUEST_AGAIN_MS = 30_000;

// A visit to Inställningar and a reload must keep the same numbered screen.
function onScreen(href: string) {
  const target = new URL(href, location.origin);
  if (new URLSearchParams(location.search).has("skarm")) {
    target.searchParams.set("skarm", String(screenNumber(location.search)));
  }
  return target.pathname + target.search + target.hash;
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [page, setPage] = useState<Page>(pageOf(location.pathname));
  const [path, setPath] = useState(location.pathname);
  const [screen, setScreen] = useState(() => screenNumber(location.search));
  const [message, setMessage] = useState("");
  const unsaved = useRef<string | null>(null);
  const position = useRef<number>(history.state?.tklPosition ?? 0);
  const onDirty = useCallback((dirty: boolean) => {
    unsaved.current = dirty ? location.href : null;
  }, []);
  const mayLeave = useCallback((next: string) => !unsaved.current || unsaved.current === next ||
    window.confirm("Du har ändrat listan i Utsidan. Vill du lämna sidan utan att spara?"), []);
  // A working copy read in anew from the cloud (#88): every page starts over with it.
  const [copy, setCopy] = useState(0);
  useEffect(() => {
    api
      .state()
      .then(setState)
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "TKL svarar inte."));
    const back = () => {
      // Unlike a tab, Back and Forward move through history before the event.
      // Return to the draft on cancel without losing entries in either direction.
      const next = history.state?.tklPosition ?? 0;
      if (next !== position.current && !mayLeave(location.href)) {
        history.go(position.current - next);
        return;
      }
      position.current = next;
      setScreen(screenNumber(location.search));
      setPage(pageOf(location.pathname));
      setPath(location.pathname);
    };
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, [mayLeave]);
  const navigate = (href: string, replace = false) => {
    const to = onScreen(href);
    if (!mayLeave(new URL(to, location.origin).href)) return;
    if (replace) history.replaceState(history.state, "", to);
    else history.pushState({ tklPosition: ++position.current }, "", to);
    setPage(pageOf(location.pathname));
    setPath(location.pathname);
  };
  if (!state) return <p className="tom">{message || "Startar TKL …"}</p>;
  // TKL in the cloud with TrainMeet ID (#88): the login first, one for everything (TKLMOLN-10).
  if (state.login && (!state.account || (state.set_up && !state.unlocked))) {
    return (
      <Frame state={state} page={page} navigate={navigate}>
        <Inloggning state={state} failed={new URLSearchParams(location.search).get("id") === "fel"} />
      </Frame>
    );
  }
  if (state.login && (!state.set_up || path.startsWith(STATIONER))) {
    return (
      <Frame state={state} page={page} navigate={navigate} stations>
        <DinaStationer
          state={state}
          onRefresh={setState}
          onState={(next, destination = "/") => {
            setState(next);
            navigate(destination);
          }}
          onBack={state.set_up ? () => navigate("/") : null}
        />
      </Frame>
    );
  }
  if (!state.set_up) {
    return (
      <Frame state={state} page={page} navigate={navigate}>
        <FirstStartChoice
          cloud={state.mode === "cloud"}
          onSetUp={async (name, station_id, pin, showId) => {
            setState(await api.setUp({ name, station_id, pin }));
            if (showId) navigate("/installningar/molnet");
          }}
          onRemote={async (name, area, places, pin) => setState(await fjarrApi.setUp({ name, area, places, pin }))}
        />
      </Frame>
    );
  }
  if (!state.unlocked) {
    return (
      <Frame state={state} page={page} navigate={navigate}>
        <Locked state={state} onUnlock={async (pin) => setState(await api.unlock(pin))} />
      </Frame>
    );
  }
  // TKL in the remote role: a remote interlocking with no station of its own (FR1, TKL47).
  if (state.remote) return <FjarrApp state={state} path={path} navigate={navigate} onLocked={setState} />;
  const part = PART.exec(path);
  if (part) return <PartScreen state={state} part={decodeURIComponent(part[1] ?? "")} />;
  return (
    <Unlocked
      key={JSON.stringify([copy, state.station?.station_id, state.account?.instance, screen])}
      onDirty={onDirty}
      screen={screen}
      state={state}
      page={page}
      path={path}
      navigate={navigate}
      onLocked={setState}
      onOpened={(next) => {
        setState(next);
        setCopy((n) => n + 1);
      }}
    />
  );
}

/** Delställverk (#87, TKL102): a part's own screen, a role with an area against the station's
 * one interlocking. No tabs and no Lås: Fika locks only the part. */
function PartScreen({ state, part }: { state: State; part: string }) {
  return (
    <>
      <Header product="TKL" productLabel="TKL" place={state.station?.name ?? ""} home={`/del/${encodeURIComponent(part)}`} navLabel="TKL" tabs={[]} navigate={() => undefined} />
      <main className="tkl">
        <DelSida partId={part} />
      </main>
    </>
  );
}

function Frame({ state, page, navigate, connection, clock, onLock, onUpdate, remote = false, stations = false, children }: {
  state: State; page: Page; navigate: (href: string) => void; connection?: Connection | null;
  clock?: string; onLock?: () => void; onUpdate?: () => void; remote?: boolean; stations?: boolean; children: React.ReactNode;
}) {
  const open = state.set_up && state.unlocked;
  const first = !state.set_up && !state.login;
  const person = stations ? state.account?.person : null;
  const initials = person?.trim().split(/\s+/).slice(0, 2).map(part => [...part][0]).join("").toLocaleUpperCase("sv");
  const place = stations ? (
    <span className="molnplats">Mina stationer {!open ? <span>{location.host}</span> : null}</span>
  ) : first ? <span className="startplats">Första start</span> : state.station?.name ?? "Ny station";
  const tabs: NavItem[] = open
    ? [
        { href: PAGES.stallverket, label: "Ställverket", current: !stations && page === "stallverket" },
        ...(remote || page === "fjarr" ? [{ href: PAGES.fjarr, label: "Fjärr", current: page === "fjarr" }] : []),
        { href: PAGES.studio, label: "Studio", current: page === "studio" },
        { href: PAGES.installningar, label: "Inställningar", current: page === "installningar" },
      ]
    : [];
  const links = tabs.map((tab) => ({ ...tab, href: onScreen(tab.href) }));
  const approved = connection?.connected && connection.status === "approved";
  return (
    <>
      <Header product="TKL" productLabel="TKL" place={place} home={onScreen("/")} navLabel="TKL" tabs={links} navigate={navigate}>
        {first ? <span className="startdator">{state.mode === "cloud" ? "Den här webbläsaren" : "Den här datorn"}</span> : null}
        {person ? <span className="molnagare"><span>{person}</span><b aria-hidden="true">{initials}</b></span> : null}
        {onUpdate ? <button type="button" className="tm-chip gul" onClick={onUpdate}>Ny version finns</button> : null}
        {connection?.connected ? (
          <span className={`tm-chip ${approved ? "gron" : "gul"}`}>
            {connection.hub_name ?? "Hubben"} · {approved ? "godkänd" : connection.status === "waiting" ? "väntar" : "inte godkänd"}
          </span>
        ) : null}
        {connection?.connected && connection.preview ? <ProvChip /> : null}
        {clock ? <span className="klocka tm-mono">{clock}</span> : null}
        {onLock ? (
          <button type="button" className="lank ljus" onClick={onLock}>
            Lås
          </button>
        ) : null}
      </Header>
      <main className="tkl">{children}</main>
      {open ? <BottomNav items={links} label="TKL" navigate={navigate} /> : null}
    </>
  );
}

function Unlocked({ state, screen, page, path, navigate, onDirty, onLocked, onOpened }: { state: State; screen: number; page: Page; path: string; navigate: (href: string, replace?: boolean) => void; onDirty: (dirty: boolean) => void; onLocked: (state: State) => void; onOpened: (state: State) => void }) {
  const { connection, readConnection, changedConnection } = useConnection();
  const [studio, setStudio] = useState<StudioData | null>(null);
  const studioRead = useRef(0);
  const rememberStudio = useCallback((data: StudioData) => {
    studioRead.current++;
    setStudio(data);
  }, []);
  const refreshStudio = useCallback(async () => {
    const request = ++studioRead.current;
    const next = await api.studio();
    if (request === studioRead.current) setStudio(next);
  }, []);
  const [progress, setProgress] = useState("");
  const [heardAt, setHeardAt] = useState(0);
  const [journal, setJournal] = useState<Happening[]>([]);
  const changingConnection = useRef(false);
  const key = soundKey(state.station?.station_id ?? "", screen);
  const [sounds, setSounds] = useState<Sounds>(() => readSounds(key));
  useEffect(() => saveSounds(key, sounds), [key, sounds]);
  const [part, setPart] = useState<Part>(path === "/installningar/uppdatering" ? "uppdatering" : path === "/installningar/molnet" ? "molnet" : "anslutning");
  const program = useProgram(state.mode === "local", !!connection?.connected, page === "installningar" && part === "uppdatering");
  useEffect(() => {
    if (path === "/installningar/uppdatering") setPart("uppdatering");
    else if (path === "/installningar/molnet") setPart("molnet");
    else if (path === PAGES.installningar) setPart(previous => previous === "uppdatering" || previous === "molnet" ? "anslutning" : previous);
  }, [path]);
  const [notice, setNotice] = useState("");
  const [, tick] = useState(0);
  const last = useRef<Snapshot | null>(null);
  const soundsRef = useRef(sounds);
  soundsRef.current = sounds;
  // The station's own place: with parts that are their own driftplatser, TKL runs several.
  // An explicit null means that no home place has been approved. A part may
  // already have its own approval. Only pre-parts servers omit place altogether.
  const place = connection?.connected && connection.status === "approved"
    ? (connection.place === undefined ? connection.places?.[0] ?? null : connection.place)
    : null;

  const fail = (error: unknown) => {
    if (error instanceof Problem && error.status === 401 && /PIN|TrainMeet ID/.test(error.message)) {
      void api.state().then(onLocked);
      return;
    }
    setNotice(error instanceof Error ? error.message : "Något gick fel.");
  };

  // The clock above ticks every second. It must not restart Studio's reads.
  const testChanged = useCallback(() => {
    void api.state().then(onLocked).catch(() => setNotice("Kunde inte läsa stationens läge."));
  }, [onLocked]);

  const show = useCallback((_at: string, next: View) => {
    if (next.snapshot && !next.stale) {
      setHeardAt(Date.now());
      const found = happenings(last.current, next.snapshot);
      last.current = next.snapshot;
      if (found.length) {
        setJournal((before) => [...found, ...before].slice(0, 200));
        for (const sound of new Set(found.map((h) => h.sound).filter((s) => !!s))) if (sound) play(sound, soundsRef.current);
      }
    }
  }, []);

  const readFailed = useCallback((error: unknown) => {
    if (error instanceof Problem && (error.status === 401 || error.status === 409)) {
      void readConnection().catch(() => undefined);
    }
    if (!(error instanceof Problem && error.status === 0)) setNotice(error instanceof Error ? error.message : "");
  }, [readConnection]);
  const { view, busy, read: readPlace, write, command } = usePlaceView(place, api.place, show, readFailed, connection?.address);

  useEffect(() => {
    void readConnection().catch(fail);
    if (path !== PAGES.studio) void refreshStudio().catch(fail);
    const second = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(second);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The place: at once, on every hint from the hub, and every ten seconds.
  useEffect(() => {
    if (!place) return;
    void readPlace();
    const every = setInterval(() => void readPlace(), REFRESH_MS);
    const hints = typeof EventSource === "undefined" ? null : new EventSource(`${TKL}/places/${encodeURIComponent(place)}/events`);
    hints?.addEventListener("changed", () => void readPlace());
    return () => {
      clearInterval(every);
      hints?.close();
    };
  }, [place, readPlace]);

  // An unanswered request rings again every 30 seconds (old TKL).
  useEffect(() => {
    const waiting = view?.snapshot?.clearances.some((c) => c.to_place === view.snapshot?.place.place && c.status === "waiting");
    if (!waiting) return;
    const again = setInterval(() => play("request", soundsRef.current), REQUEST_AGAIN_MS);
    return () => clearInterval(again);
  }, [view]);

  // Keep the guard above the settings tabs. Switching tabs and returning must
  // not send a second request while the first one is still being processed.
  const changeConnection = async (send: () => Promise<Connection>) => {
    if (changingConnection.current) throw new Error("Vänta på svar från TKL.");
    changingConnection.current = true;
    setNotice("");
    try {
      changedConnection(await send());
      setJournal([]);
      last.current = null;
    } catch (error) {
      // We may have lost the reply to a successful operation. Look, never resend.
      if (error instanceof Problem && (error.status === 0 || error.status >= 500)) {
        await readConnection().catch(() => undefined);
      }
      throw error;
    } finally {
      changingConnection.current = false;
    }
  };

  const send = async (action: Action, payload: Record<string, unknown>, call?: CallHere, clearance?: Clearance) => {
    const snapshot = view?.snapshot;
    if (!snapshot || !place) return;
    setNotice("");
    await command(() => api.command({
      message_id: `tkl-${commandId()}`,
      place,
      context: snapshot.context,
      action,
      expected_revision: revisionOf(action, call, clearance),
      payload,
    }), fail);
  };

  const answerTrack = async (at: string, answer: TrackAnswer) => {
    if (busy || at !== place || view?.stale) return;
    setNotice("");
    await write(() => api.answerTrack(at, answer), fail);
  };

  const answerExit = async (section: string, exit: string) => {
    if (!place || busy || view?.stale) return;
    setNotice("");
    await write(() => api.answerExit(place, section, exit), fail);
  };

  const snapshot = view?.snapshot ?? null;
  const clock = snapshot ? clockAt(snapshot, heardAt, Date.now()) : undefined;
  let body;
  if (page === "fjarr") {
    const klarering = path.startsWith(FJARR_KLARERING);
    body = !place ? (
      <NotConnected onGo={() => navigate(PAGES.installningar)} text="TKL är inte ansluten och godkänd för en träff." />
    ) : (
      <>
        <nav className="studio-flikar" aria-label="Fjärr">
          <button type="button" aria-current={klarering ? undefined : "page"} onClick={() => navigate(PAGES.fjarr)}>
            Fjärrbild
          </button>
          <button type="button" aria-current={klarering ? "page" : undefined} onClick={() => navigate(FJARR_KLARERING)}>
            Tåg och klarering
          </button>
        </nav>
        <FjarrSida part={klarering ? "klarering" : "bild"} onProblem={fail} />
      </>
    );
  } else if (page === "studio") {
    const plan = path.startsWith(SPARPLAN);
    const koppla = path.startsWith(KOPPLA_IN);
    const rita = path.startsWith(RITA);
    const dela = path.startsWith(DELA);
    const prova = path.startsWith(PROVA);
    const installningar = path.startsWith(STUDIO_INSTALLNINGAR);
    const outside = !(plan || rita || dela || koppla || prova || installningar);
    const steps = rita || koppla || prova || outside;
    const changedModel = () => {
      void api.state().then(onLocked);
      void refreshStudio().catch(fail);
    };
    const links = [
      { title: "Utsidan", to: PAGES.studio, here: outside },
      { title: "Spårplan", to: SPARPLAN, here: plan },
      { title: "Rita", to: RITA, here: rita, step: 1 },
      { title: "Dela stationen", to: DELA, here: dela },
      { title: "Koppla in", to: KOPPLA_IN, here: koppla, step: 2 },
      { title: "Prova", to: PROVA, here: prova, step: 3 },
      { title: "Inställningar", to: STUDIO_INSTALLNINGAR + "/stream-deck", here: installningar },
    ];
    const tab = ({ title, to, here, step }: typeof links[number]) => (
      <button key={to} type="button" aria-current={here ? "page" : undefined} onClick={() => navigate(to)}>
        {steps && step ? <span aria-hidden="true">{step}</span> : null}{title}
        {outside && here && studio && !studio.station_model ? <span className="steg-antal" aria-hidden="true">nivå 0</span> : null}
        {outside && step ? <span className="steg-antal" aria-hidden="true">nivå {["", "1–2", "3", "1–3"][step]}</span> : null}
        {koppla && here && progress ? <span className="steg-antal" title="Gröna objekt av alla" aria-hidden="true">{progress}</span> : null}
      </button>
    );
    body = (
      <>
        <nav className="studio-flikar" aria-label="Studio">
          {steps ? (
            <>
              <span className="overrad">Stationen</span>
              {links.filter(link => !link.step && link.to === PAGES.studio).map(tab)}
              {outside && studio?.versions?.length ? (
                <button type="button" onClick={() => {
                  const list = document.querySelector<HTMLDetailsElement>(".utsidan .utsida-versioner");
                  if (list) {
                    list.open = true;
                    list.querySelector("summary")?.focus();
                    list.scrollIntoView({ block: "center" });
                  }
                }}>Versioner <span className="steg-antal" aria-hidden="true">{studio.versions.length}</span></button>
              ) : null}
              {links.filter(link => !link.step && link.to !== PAGES.studio).map(tab)}
              <span className="overrad">Stegen</span>
              {links.filter(link => link.step).map(tab)}
              <strong className="studio-station">{state.station?.name}
                {outside ? <small>{state.software} · {state.mode === "local" ? "lokal" : "i molnet"}</small> : null}
              </strong>
            </>
          ) : links.map(tab)}
        </nav>
        {installningar ? (
          <StudioInstallningar part={path.startsWith(`${STUDIO_INSTALLNINGAR}/fjarrstyrning`) ? "fjarrstyrning" : "stream-deck"} onPart={(to) => navigate(`${STUDIO_INSTALLNINGAR}/${to}`)} />
        ) : rita ? (
          <Rita onChanged={changedModel} onLeaveSource={() => navigate(RITA, true)}
            start={path === RITA + "/cad" ? "cad" : path === RITA + "/ritning" ? "upload" : "rita"} />
        ) : dela ? (
          <DelaStationen onChanged={changedModel} />
        ) : prova ? (
          <Prova onChanged={testChanged} onOpen={() => navigate(PAGES.stallverket)} />
        ) : koppla ? (
          <KopplaIn onProgress={setProgress} />
        ) : plan ? (
          <Sparplan onChanged={changedModel} />
        ) : (
          <Studio onChanged={rememberStudio} onLocked={testChanged} onDirty={onDirty} navigate={navigate} />
        )}
      </>
    );
    if (steps) body = <div className="studio-steg">{body}</div>;
  } else if (page === "installningar") {
    body = (
      <Installningar
        program={program}
        screen={screen}
        part={part}
        state={state}
        connection={connection}
        view={snapshot && place !== snapshot.place.place ? null : view}
        busy={busy}
        onRead={() => void readConnection().catch(fail)}
        onTrack={(at, answer) => void answerTrack(at, answer)}
        sounds={sounds}
        version={studio?.versions?.[0]?.number ?? null}
        onPart={(next) => {
          setPart(next);
          if (next === "uppdatering" || next === "molnet") navigate(`/installningar/${next}`);
          else if (part === "uppdatering" || part === "molnet") navigate(PAGES.installningar);
        }}
        onConnect={async (address, code) => {
          await changeConnection(() => api.connect(address, code));
          void refreshStudio().catch(fail);
        }}
        onDisconnect={() => changeConnection(api.disconnect)}
        onExit={(section, exit) => void answerExit(section, exit)}
        onSounds={setSounds}
        onPin={async (old, pin) => api.changePin(old, pin)}
      />
    );
  } else if ((state.station?.level ?? 0) >= 1) {
    // Level 1–2 (#84): the panel works on the station's own computer with or without the meet;
    // Tåg and Klarering need the hub, and say so when it is not there.
    const hubNote = !connection?.connected
      ? "TKL är inte ansluten till en träff. Anslut i Inställningar › Anslutning."
      : connection.status !== "approved"
        ? connection.status === "waiting"
          ? "Väntar på att trafikledningen godkänner TKL i Klienter."
          : (connection.message ?? "TKL är inte godkänd. Anslut igen.")
        : view
          ? null
          : `Hämtar ${place} från hubben …`;
    body = (
      <StallverketSida
        level={state.station?.level ?? 0}
        view={connection?.status === "approved" ? view : null}
        hubNote={hubNote}
        connection={connection}
        outside={studio?.draft ?? null}
        journal={journal}
        sounds={sounds}
        busy={busy}
        onSend={(a, p, c, cl) => void send(a, p, c, cl)}
        onExit={(s, e) => void answerExit(s, e)}
      />
    );
  } else if (!connection?.connected) {
    body = <NotConnected onGo={() => navigate(PAGES.installningar)} text="TKL är inte ansluten till en träff." />;
  } else if (connection.status !== "approved") {
    body = (
      <NotConnected
        onGo={() => navigate(PAGES.installningar)}
        text={connection.status === "waiting" ? "Väntar på att trafikledningen godkänner TKL i Klienter." : connection.message ?? "TKL är inte godkänd. Anslut igen."}
      />
    );
  } else if (!place) {
    body = <NotConnected onGo={() => navigate(PAGES.installningar)} text="TKL saknar godkännande för stationens egen driftplats. Kontrollera platserna i Anslutning." />;
  } else if (view) {
    body = <Stallverket view={view} outside={studio?.draft ?? null} journal={journal} screen={screen} sounds={sounds} busy={busy} onSend={(a, p, c, cl) => void send(a, p, c, cl)} onExit={(s, e) => void answerExit(s, e)} />;
  } else {
    body = <p className="tom">Hämtar {place} från hubben …</p>;
  }
  return (
    <Frame state={state} page={page} navigate={navigate} connection={connection} clock={clock} onLock={() => void api.lock().then(onLocked)} remote={remoteTab(snapshot)}
      onUpdate={newer(program.status) ? () => navigate("/installningar/uppdatering") : undefined}>
      {state.login && state.account ? <Kontorad state={state} onState={onLocked} onOpened={onOpened} onStations={() => navigate(STATIONER)} /> : null}
      {notice ? (
        <p className="notis" role="alert">
          {notice}{" "}
          <button type="button" className="lank" onClick={() => setNotice("")}>
            Stäng
          </button>
        </p>
      ) : null}
      {snapshot && place === snapshot.place.place && page === "stallverket" ? (
        <TrackQuestions
          questions={snapshot.track_questions}
          placeName={() => snapshot.place.name}
          busy={busy || view?.stale}
          onAnswer={(at, answer) => void answerTrack(at, answer)}
        />
      ) : null}
      {page === "stallverket" && connection?.connected && connection.preview ? <ProvRad hub={connection.hub_name} /> : null}
      {page === "stallverket" && (state.station?.level ?? 0) >= 1 && !state.station?.tried ? <Untried onGo={() => navigate(PROVA)} /> : null}
      {body}
    </Frame>
  );
}

/** The tab Fjärr (FR3): while the station's TKL controls a neighbour, or one is offered to it. */
export function remoteTab(snapshot: Snapshot | null): boolean {
  return !!snapshot && ((snapshot.controls ?? []).length > 0 || (snapshot.offers ?? []).length > 0);
}

/** Klart in Studio › Prova (STUDIO-05): until then Ställverket shows this note; never a lock. */
function Untried({ onGo }: { onGo: () => void }) {
  return (
    <p className="notis" role="note">
      Stationen är inte provad i Studio › Prova.{" "}
      <button type="button" className="lank" onClick={onGo}>
        Prova
      </button>
    </p>
  );
}

function NotConnected({ text, onGo }: { text: string; onGo: () => void }) {
  return (
    <div className="tom-sida">
      <p>{text}</p>
      <button type="button" className="primar" onClick={onGo}>
        Inställningar › Anslutning
      </button>
    </div>
  );
}
