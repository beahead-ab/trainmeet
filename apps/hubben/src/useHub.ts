import { language, useLanguage } from "@trainmeet/design";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { hub, Problem, type Client, type HubInfo, type Joining, type MeetSummary, type Now, type Version, type Weekday } from "./api";
import type { HeaderProps, Menu } from "./Sidhuvud";
import { askedChoice, meetChoices, waitingCount, type MeetChoice } from "./traff";

// What the header needs, kept fresh the same way on every page: Den här hubben once and after
// each login, Nu every other second, the clients every third (logged in), and the meets when
// Byt träff opens. The clock runs on between the answers, redrawn every second.
const SILENCE_MS = 8000; // four missed updates, also when a request never completes

export type Hub = {
  info: HubInfo | null;
  /** May run the traffic: the one with the hub's PIN, or someone let in as Trafikledare (H56). */
  admin: boolean;
  /** The one with the hub's PIN (H18): the hub's own settings, Planering and Byt träff too. */
  owner: boolean;
  version: Version | null;
  now: Now | null;
  nowStatus: "loading" | "ready" | "stale";
  /** Milliseconds since Nu came, for a clock that runs on between the answers. */
  elapsedMs: number;
  clients: Client[];
  choices: MeetChoice[];
  retryMeets?: (() => void) | undefined;
  asked: string | null;
  message: string;
  say: (text: string) => void;
  /** What went wrong, in the hub's words; a session that ran out logs the page out. */
  fail: (error: unknown) => void;
  readInfo: (change?: "login-changed") => Promise<void>;
  readNow: () => Promise<void>;
  readClients: () => Promise<void>;
  /** Runs a call to the hub; true when it went through, else the problem is said. */
  act: (action: () => Promise<unknown>) => Promise<boolean>;
  logOut: () => Promise<void>;
  /** Starts a meet in Drift (Byt träff, or Starta träffen in Nu when none runs). */
  start: (choice: MeetChoice, day: Weekday) => Promise<void>;
  header: (page: { current: string; viewed?: string | null; navigate: (href: string) => void; bottom?: HeaderProps["bottom"] }) => HeaderProps;
};

export function useHub(): Hub {
  const lang = useLanguage();
  const [info, setInfo] = useState<HubInfo | null>(null);
  const [version, setVersion] = useState<Version | null>(null);
  const [now, setNow] = useState<Now | null>(null);
  const [lastRead, setLastRead] = useState(() => ({ at: performance.now(), status: "loading" as Hub["nowStatus"] }));
  const infoRead = useRef(0);
  const loggingOut = useRef(false);
  const nowRead = useRef(0);
  const nowApplied = useRef(0);
  const [clients, setClients] = useState<Client[]>([]);
  const clientsRead = useRef(0);
  const clientsApplied = useRef(0);
  // Only a completed read, including [], can offer a start or a restart.
  const [meets, setMeets] = useState<MeetSummary[] | "loading" | "failed">("loading");
  const meetsRead = useRef(0);
  const [menu, setMenu] = useState<Menu>(null);
  const starting = useRef(false);
  const [startNotice, setStartNotice] = useState("");
  const [joining, setJoining] = useState<(Joining & { run: string }) | null>(null);
  const [joinedAt, setJoinedAt] = useState(0);
  const [message, say] = useState("");
  const [, setTick] = useState(0);
  const owner = info?.admin ?? false;
  // Runs the meet that runs: the PIN, let in as Trafikledare (H56), or Administratör or
  // Trafikledare at the meet in TrainMeet ID (#78).
  const admin = owner || (info?.may_run ?? false) || info?.meet_role === "dispatcher";
  // Byt träff: the PIN, and someone logged in with ID, whom the hub lets start the meets where
  // ID gives them a role.
  const starts = owner || Boolean(info?.person);
  const choices = Array.isArray(meets) ? meetChoices(meets) : [];
  const asked = askedChoice(window.location.search, choices);

  const readMeets = useCallback(() => {
    const read = ++meetsRead.current;
    setMeets("loading");
    void hub.meets().then(answer => {
      if (read === meetsRead.current) setMeets(answer);
    }, () => {
      if (read === meetsRead.current) setMeets("failed");
    });
  }, []);
  const retryMeets = meets === "failed" ? readMeets : undefined;

  const readInfo = useCallback(async (change?: "login-changed") => {
    // Focus or pageshow can arrive before the browser receives the logout
    // cookie. A read sent then could bring the previous operator back.
    if (loggingOut.current) return;
    const read = ++infoRead.current;
    if (change === "login-changed") {
      // Keep the public start page in view while rechecking a visitor. Drop
      // a signed-in header and any local ticket immediately.
      setInfo(old => old?.set_up && !old.logged_in ? { ...old, ticket_name: null } : null);
    }
    try {
      const answer = await hub.info();
      if (read === infoRead.current) setInfo(answer);
    } catch {
      // The hub is out of reach; the next answer brings it back.
    }
  }, []);

  const fail = useCallback(
    (error: unknown) => {
      if (!(error instanceof Problem)) return;
      say(error.message);
      if (error.status === 401) void readInfo();
    },
    [readInfo],
  );

  const readNow = useCallback(async () => {
    const read = ++nowRead.current;
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), SILENCE_MS);
    try {
      const next = await hub.now(request.signal);
      if (read < nowApplied.current) return;
      nowApplied.current = read;
      setLastRead({ at: performance.now(), status: "ready" });
      setNow(next);
    } catch {
      if (read < nowApplied.current) return;
      nowApplied.current = read;
      setLastRead({ at: performance.now(), status: "stale" });
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  const clientScope = JSON.stringify([admin, owner, info?.person, info?.meet_role, now?.meet_id, now?.run_key]);
  const currentClients = useRef(clientScope);
  useLayoutEffect(() => {
    currentClients.current = clientScope;
    setClients([]);
    return () => { clientsApplied.current = ++clientsRead.current; };
  }, [clientScope]);

  const readClients = useCallback(async () => {
    if (!admin || currentClients.current !== clientScope) return;
    const read = ++clientsRead.current;
    let rows: Client[];
    try {
      rows = await hub.clients();
    } catch {
      rows = [];
    }
    // A poll that started before Godkänn must not put that client back in Väntar.
    if (read < clientsApplied.current) return;
    clientsApplied.current = read;
    setClients(rows);
  }, [admin, clientScope]);

  useEffect(() => {
    void readInfo();
    void hub.version().then(setVersion, () => undefined);
    void readNow();
    const clock = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    const nu = window.setInterval(() => void readNow(), 2000);
    return () => {
      window.clearInterval(clock);
      window.clearInterval(nu);
    };
  }, [readInfo, readNow]);

  useEffect(() => {
    if (!admin) return;
    void readClients();
    const timer = window.setInterval(() => void readClients(), 3000);
    return () => window.clearInterval(timer);
  }, [admin, readClients]);

  // The list is public. A person who can start a different meet may not lead this one.
  useEffect(() => {
    if (starts || admin) readMeets();
    return () => { meetsRead.current++; };
  }, [starts, admin, readMeets]);

  // Kör i Drift in Planering comes with the meet asked for: Byt träff opens with it.
  useEffect(() => {
    if (starts && window.location.hash === "#ny-traff") setMenu("byt");
  }, [starts]);

  useEffect(() => {
    document.title = `TrainMeet Hub · ${info?.name ?? (lang === "en" ? "Hub" : "Hubben")}`;
  }, [info, lang]);

  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      try {
        await action();
        say("");
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },
    [fail],
  );

  // A connection code belongs only to the current panel and meet. Invalidate
  // pending reads before paint, including changes observed by polling.
  const connection = useRef(0);
  const scope = JSON.stringify([now?.meet_id, now?.version, now?.run_key, admin, owner, info?.logged_in, info?.person, info?.meet_role]);
  useLayoutEffect(() => {
    connection.current++;
    setJoining(null);
    setMenu((current) => current === "anslut" ? null : current);
    return () => { connection.current++; };
  }, [scope]);

  const onMenu = async (next: Menu) => {
    const ticket = ++connection.current;
    setJoining(null);
    setMenu(next);
    if (next === "byt") readMeets();
    if (next !== "anslut") return;
    try {
      const answer = await hub.connect();
      if (ticket !== connection.current) return;
      setJoining(answer);
      setJoinedAt(Date.now());
    } catch (error) {
      if (ticket !== connection.current) return;
      setMenu(null);
      fail(error);
    }
  };

  const onStart = async (choice: MeetChoice, day: Weekday) => {
    if (starting.current || !choices.some(c => c.value === choice.value)) return;
    starting.current = true;
    connection.current++;
    setMenu(null);
    setJoining(null);
    setStartNotice("");
    say("");
    let notice = "";
    try {
      // H82: never reinterpret an old choice as a fresh start after reading Nu.
      if (nowStatus !== "ready" || (now && !now.run_key)) {
        notice = language() === "en" ? "Could not confirm the session. Check what is running and choose again."
          : "Körningen kunde inte bekräftas. Kontrollera läget och välj på nytt.";
      } else {
        await hub.start({
          meet: choice.meet, version: choice.version, traffic_day: day, game_day: 1,
          expected_run: now?.run_key ?? null,
        });
      }
    } catch (error) {
      if (error instanceof Problem && error.status === 412) notice = error.message;
      else if (error instanceof Problem && error.status > 0 && error.status < 500) fail(error);
      else notice = language() === "en" ? "No reply to the start request. Check the session before choosing again."
        : "Svaret på starten saknas. Kontrollera körningen innan du väljer igen.";
    } finally {
      // Re-read on a lost response too. Do not retry the POST, even on timeout.
      void readInfo();
      void readClients();
      await readNow();
      setStartNotice(notice);
      starting.current = false;
    }
  };

  const logOut = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    connection.current++;
    infoRead.current++;
    setInfo(null);
    setStartNotice("");
    setMenu(null);
    setJoining(null);
    let away: string | null | undefined = null;
    await act(async () => {
      away = (await hub.logOut()).logout_url;
    });
    loggingOut.current = false;
    // A login with TrainMeet ID logs out of ID too, which sends the browser back (KONTO-01).
    if (away) {
      window.location.assign(away);
      return;
    }
    await readInfo();
  };

  // A stopped clock is a valid response. A lost connection is not a stop:
  // display the last confirmed time, never an extrapolated live time.
  const age = performance.now() - lastRead.at;
  const nowStatus = age >= SILENCE_MS ? "stale" : lastRead.status;
  const elapsedMs = now && nowStatus === "ready" ? age : 0;
  return {
    info,
    admin,
    owner,
    version,
    now,
    elapsedMs,
    nowStatus,
    clients,
    choices,
    retryMeets,
    asked,
    message,
    say,
    fail,
    readInfo,
    readNow,
    readClients,
    act,
    logOut,
    start: onStart,
    header: ({ current, viewed, navigate, bottom }) => ({
      current,
      viewed,
      bottom,
      hubName: info?.name ?? (lang === "en" ? "Hub" : "Hubben"),
      admin,
      owner: starts,
      loggedIn: info?.logged_in ?? false,
      person: info?.person ?? null,
      tokens: info?.tokens ?? null,
      tokensUrl: info?.tokens_url ?? null,
      helpUrl: info?.help_url ?? null,
      build: version ? [version.version, version.commit?.slice(0, 7)].filter(Boolean).join(" · ") : null,
      now,
      elapsedMs,
      nowStatus,
      startNotice,
      dismissStartNotice: () => setStartNotice(""),
      waiting: waitingCount(clients),
      choices,
      retryMeets,
      asked,
      menu: (menu === "byt" && starts) || (menu !== "byt" && admin) ? menu : null,
      joining,
      joinedAt,
      navigate: (href: string) => {
        connection.current++;
        setJoining(null);
        setMenu(null);
        navigate(href);
      },
      onMenu: (next) => void onMenu(next),
      onStart: (choice, day) => void onStart(choice, day),
      onLogOut: () => {
        void logOut().then(() => navigate("/"));
      },
    }),
  };
}
