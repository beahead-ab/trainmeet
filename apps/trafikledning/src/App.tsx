import type { Language } from "@trainmeet/design";
import { DRIFT_TABS, hub, Sidhuvud, tabLabel, useHub } from "@trainmeet/hubben";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AiService, type AiServiceChange, type ClockControl, type NewDay, type TakeOver } from "./api";
import type { DriftChange } from "./changes";
import { usePackage } from "./usePackage";
import { useMeetSettings } from "./useMeetSettings";
import { Issuer, issuerOf } from "./useOneTimeCode";
import { SettingsPage } from "./Installningar";
import { KlienterPage, type ClientAction } from "./Klienter";
import { LoggPage } from "./Logg";
import { NuPage } from "./Nu";
import { SwitchPanel } from "./SwitchPanel";
import { ProvbananPage } from "./Provbanan";
import { DeltagarePage, TEXT } from "./Deltagare";
import { LANGUAGE, t, useLanguage } from "./i18n";
import { ForarePage } from "./Forare";
import { StartPage } from "./StartPage";

// Trafikledningen (TRAFIK-21): the start page, Provbanan, Inställningar, and Nu, Klienter,
// Logg and Förare (TRAFIK-14, TRAFIK-33), under the Hub's header (@trainmeet/hubben). Automatiken is read every third second and
// the log every fifth, as the old pages did; Nu and the clients come with the header.

export type Page = "start" | "deltagare" | "nu" | "klienter" | "logg" | "forare" | "provbanan" | "installningar";

export function pageOf(path: string): Page {
  const clean = path.replace(/\/+$/, "");
  if (clean === "/drift/klienter") return "klienter";
  if (clean === "/drift/logg") return "logg";
  if (clean === "/drift/forare") return "forare";
  if (clean === "/drift" || clean.startsWith("/drift/")) return "nu";
  if (clean === "/provbanan") return "provbanan";
  if (clean === "/installningar") return "installningar";
  if (clean === "/deltagare") return "deltagare";
  return "start";
}

/** Nu, Klienter, Logg and Förare: Drift's own pages, in Kontrollrummet. */
export const isDrift = (page: Page) => page === "nu" || page === "klienter" || page === "logg" || page === "forare";

/** The addresses this app draws itself; the rest (Planering, the boxes) are other pages. */
export const isOwn = (path: string) => ["/", "/deltagare", "/provbanan", "/installningar", "/drift"].includes(path) || path.startsWith("/drift/");

const ADDRESS: Record<Page, string> = {
  start: "/",
  deltagare: "/deltagare",
  nu: "/drift",
  klienter: "/drift/klienter",
  logg: "/drift/logg",
  forare: "/drift/forare",
  provbanan: "/provbanan",
  installningar: "/installningar",
};

const MAIN: Partial<Record<Page, string>> = { start: "startsida", klienter: "klientsida", logg: "loggsida", deltagare: "deltagare", provbanan: "provsida", installningar: "installningssida" };

export function App() {
  useLanguage();
  const [path, setPath] = useState(() => window.location.pathname);
  const page = pageOf(path);
  const hubState = useHub();
  const { admin, owner, now, clients, info, act, say, readInfo, readClients } = hubState;
  const settings = useMeetSettings(page, hubState);
  const [archived, setArchived] = useState(false);
  const { automation, onPlace } = settings;
  const issuer = issuerOf(info);
  const [login, setLogin] = useState(0);
  const showLogin = useRef<() => void>(null);
  const afterSetup = useRef(false);
  // SYNK-01. Continue to the exercise on this device, without starting or
  // replacing a run. Other windows and returning users keep their focus.
  const setUp = async (name: string, pin: string) => {
    await act(() => hub.setUp(name, pin));
    // Someone else could have finished first. Never retry their setup or
    // try the PIN as a login. Check which page the Hub now offers.
    afterSetup.current = true;
    await readInfo();
  };
  useEffect(() => {
    if (page !== "start") afterSetup.current = false;
    if (!afterSetup.current || !info) return;
    afterSetup.current = false;
    if (info.admin) document.getElementById("open-practice")?.focus();
    else if (info.set_up && !info.logged_in) showLogin.current?.();
  }, [page, info]);
  useEffect(() => {
    const visitor = page === "start" || page === "deltagare";
    if (!visitor && page !== "klienter" && page !== "forare") return;
    const check = () => { if (!document.hidden) void readInfo(); };
    // Even two consecutive code logins can have the same displayed role.
    const stop = hub.onLoginChange(() => {
      setLogin(n => n + 1);
      void readInfo(visitor ? "login-changed" : undefined);
    });
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stop();
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [page, readInfo]);
  const logDenied = useCallback((exporting: boolean) => {
    say(exporting ? t("Exporten avbröts. Du har inte längre tillgång till loggen.") : t("Du har inte längre tillgång till loggen."));
    void readInfo();
  }, [say, readInfo]);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.body.classList.toggle("kontrollrummet", isDrift(page));
  }, [page]);

  // The package Drift goes by, for Ny driftändring and Logg's words: read again when a change
  // is made or let go (TRAFIK-02).
  const { pkg, failed: lineFailed } = usePackage(admin && (page === "nu" || page === "logg") ? now : null, settings.scope);

  // Egen AI (H58) under Den här hubben: read under the gear, by the administrator only.
  const [ai, setAi] = useState<AiService | null | undefined>(undefined);
  const readAi = useCallback(async () => {
    try {
      setAi(await hub.ai());
    } catch {
      setAi(null);
    }
  }, []);
  useEffect(() => {
    if (!owner || page !== "installningar") return setAi(undefined);
    void readAi();
  }, [owner, page, readAi]);
  const onAi = async (change: AiServiceChange) => {
    const kept = await act(() => hub.connectAi(change));
    if (kept) say(t("AI-tjänsten är inkopplad. Modellen läste provbilden."));
    await readAi();
    return kept;
  };
  const onDefaultLanguage = async (value: Language | null) => {
    const saved = await act(() => hub.defaultLanguage(value));
    await readInfo();
    return saved;
  };
  const onRename = async (name: string) => {
    const kept = await act(() => hub.rename(name));
    if (kept) say(t("Hubben heter nu {name}.", { name }));
    await readInfo();
    return kept;
  };
  const onPin = async (pin: string, newPin: string) => {
    const changed = await act(() => hub.changePin(pin, newPin));
    if (changed) say(t("PIN-koden är bytt. Alla andra inloggningar har slutat gälla."));
    return changed;
  };
  const onAiOff = async () => {
    if (await act(() => hub.disconnectAi())) say(t("AI-tjänsten är bortkopplad, och nyckeln är borta ur hubben."));
    await readAi();
  };

  const navigate = useCallback(
    (href: string) => {
      const target = new URL(href, window.location.origin);
      if (!isOwn(target.pathname)) {
        window.location.assign(href);
        return;
      }
      window.history.pushState(null, "", href);
      setPath(target.pathname);
      say("");
      window.scrollTo(0, 0);
    },
    [say],
  );

  const run = now?.run_key;
  const { onControl } = settings;
  const onClock = (control: ClockControl) => onControl(() => api.clock(control, run));
  const onNewDay = (request: NewDay) => onControl(() => api.newDay(request, run));
  const onUnlock = () => onControl(() => api.unlock(run));
  const onTakeOver = (choice: TakeOver) => onControl(() => api.takeOver(choice, run));
  const onChange = (change: DriftChange) => onControl(() => api.makeChange({ change, force: false }, run));
  const onDrop = (id: string) => onControl(() => api.dropChange(id, run));
  const onForce = (id: string) => onControl(() => api.forceChange(id, run));

  const onClient = async (change: ClientAction) => {
    const sent = await act(() => {
      switch (change.action) {
        case "assign":
          return api.assign({ client_id: change.client_id, places: change.places, side: change.side, language: change.language as never });
        case "approve":
          return api.approve({ client_id: change.client_id, places: change.places });
        case "refuse":
          return api.refuse({ client_id: change.client_id, places: change.places });
        case "revoke":
          return api.revoke({ client_id: change.client_id });
        case "view":
          return api.view({ client_id: change.client_id, view: change.view as never });
        case "track":
          return api.coupleTrack({ client_id: change.client_id, place: change.place, answer: change.answer });
        case "exit":
          return api.coupleExit({ client_id: change.client_id, section: change.section, exit: change.exit });
      }
    });
    if (sent || change.action === "track") await readClients();
  };

  const onLogOut = async () => {
    await hubState.logOut();
    navigate("/");
  };

  const bottom = isDrift(page) ? { label: t("Drift"), items: DRIFT_TABS.map(([label, href]) => ({ label: tabLabel(label), href, current: href === ADDRESS[page] })) } : undefined;
  const participant = page === "deltagare" || (page === "start" && info?.set_up && !info.logged_in);
    const byLeader = page === "nu" && !!now?.leader;
  const notice = <p id="message" className="meddelande" role="alert">{hubState.message}</p>;

  return (
    <>
      <Sidhuvud {...hubState.header({ current: ADDRESS[page], navigate, bottom })} archive={page === "logg" && archived}
        firstStart={page === "start" && info?.set_up === false}
        clockMessages={participant ? TEXT[LANGUAGE] : undefined} showLogin={participant ? () => showLogin.current?.() : undefined} />
      <main key={page === "forare" ? JSON.stringify([admin, owner, info?.meet_role]) : undefined} id="innehall" className={MAIN[participant ? "deltagare" : page] ?? "drift"}>
        {/* Deltagarna (DELT-01, S1): what everyone sees without logging in, on / and on /deltagare. */}
        {participant && (
          <DeltagarePage
            showLogin={showLogin}
            now={now}
            elapsedMs={hubState.elapsedMs}
            nowStatus={hubState.nowStatus}
            message={hubState.message}
            checkingLogin={!info}
            accessKey={JSON.stringify([login, info?.logged_in, info?.person, info?.meet_role])}
            onLogIn={(pin) => void act(() => hub.logIn(pin)).then((done) => (done ? readInfo() : undefined))}
            onLogInWithCode={(code) => void act(() => hub.logInWithCode(code)).then((done) => (done ? readInfo() : undefined))}
            idLogin={info?.id_login ?? false}
            ticketName={info?.ticket_name ?? null}
            onLogInAgain={() => void act(() => hub.logInAgain()).then((done) => (done ? readInfo() : undefined))}
          />
        )}
        {page === "start" && !participant && (
          <StartPage
            info={info}
            version={hubState.version}
            message={hubState.message}
            navigate={navigate}
            onSetUp={setUp}
            onLogIn={(pin) => void act(() => hub.logIn(pin)).then((done) => (done ? readInfo() : undefined))}
            onLogInWithCode={(code) => void act(() => hub.logInWithCode(code)).then((done) => (done ? readInfo() : undefined))}
            onLogInAgain={() => void act(() => hub.logInAgain()).then((done) => (done ? readInfo() : undefined))}
            onLogOut={() => void onLogOut()}
          />
        )}
        {page === "nu" && (
          <NuPage
            hubName={info?.name}
            leaderNotice={byLeader ? notice : null}
            elapsedMs={hubState.elapsedMs}
            stale={"nowStatus" in hubState && hubState.nowStatus === "stale"}
            admin={admin}
            owner={owner}
            now={now}
            clients={clients}
            choices={hubState.choices}
            retryMeets={hubState.retryMeets}
            asked={hubState.asked}
            automation={automation}
            openAutomation={window.location.hash === "#automatiken"}
            onClock={(control) => void onClock(control)}
            onNewDay={(request) => void onNewDay(request)}
            pkg={pkg}
            lineFailed={lineFailed}
            onChange={(change) => void onChange(change)}
            onDrop={(id) => void onDrop(id)}
            onForce={(id) => void onForce(id)}
            switching={admin && now && !settings.denied && now.meet_id !== "provbanan" && (
              <SwitchPanel
                key={JSON.stringify([settings.scope, now.switch_revision, now.switch, !!now.leader, now.locked])}
                now={now}
                pkg={pkg}
                hub={hubState}
              />
            )}
            onUnlock={() => void onUnlock()}
            onTakeOver={onTakeOver}
            onStart={(choice, day) => void hubState.start(choice, day)}
            onPlace={(change) => void onPlace(change)}
          />
        )}
        {page === "klienter" && (
          <Issuer.Provider value={issuer} key={JSON.stringify([now?.meet_id, now?.run_key, login, issuer])}>
            <KlienterPage admin={admin && !settings.denied} automation={automation}
              now={now} clients={clients} navigate={navigate} onChange={onClient} onMessage={say}
              onPlace={now?.run_key && hubState.nowStatus === "ready" ? onPlace : undefined} />
          </Issuer.Provider>
        )}
        {page === "logg" && <LoggPage key={info?.person ?? (owner ? "pin" : "live")} admin={admin}
          allowArchive={owner || !!info?.person} onArchive={setArchived} onDenied={logDenied} now={now} pkg={pkg} clients={clients}
          navigate={navigate} onClock={(control) => void onClock(control)} />}
        {page === "forare" && (
          <Issuer.Provider value={issuer} key={JSON.stringify([login, issuer])}>
            <ForarePage loggedIn={info?.logged_in ?? false} now={now} navigate={navigate} onMessage={say} />
          </Issuer.Provider>
        )}
        {page === "provbanan" && <ProvbananPage />}
        {page === "installningar" && (
          <SettingsPage admin={admin && !settings.denied} owner={owner} now={now} hubName={info?.name ?? t("Hubben")} version={hubState.version} meetScope={settings.scope} automation={automation} onAutomation={settings.onAutomation} onDay={settings.onDay} phones={settings.phones} onPhones={settings.onPhones} ai={ai} onAi={onAi} onAiOff={() => void onAiOff()} onRename={onRename} onPin={onPin}
            defaultLanguage={info?.default_language} onDefaultLanguage={onDefaultLanguage} />
        )}
        {!byLeader && (isDrift(page) || page === "installningar") && notice}
      </main>
    </>
  );
}
