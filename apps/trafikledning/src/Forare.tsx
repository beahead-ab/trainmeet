import { useOneTimeCode } from "./useOneTimeCode";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, Problem, type DriverAlarm, type DriverOverview, type DriverRow, type DriverSettings, type Joining, type Now, type PaperRow, type PaperService, type ServiceOffer, type ServiceRef } from "./api";
import { languageOf, type Language } from "./Deltagare";
import { placeName } from "./drift";

// Förare in Drift (TRAFIK-33, LOK-30): the drivers, their services, check-ins and latest
// messages; hand out and take back a service; the game's two settings and Framme; the alarm
// for a train left without a driver on the line (LOK-35); the services run after the paper,
// which Trafikledningen approves or rejects before any station sees them (LOK-13, LF22); and the
// QR code the drivers come in with (LOK-01). Trafikledningen does it all; the lokledare sees and
// hands out, and runs no traffic. Swedish and English (ST10).

export const TEXT = {
  sv: {
    title: "Förare",
    board: "Tjänster och förare",
    trainBoard: "Tåg och förare",
    count: (n: number, all: number) => `${n} av ${all} har förare`,
    awaiting: (n: number) => `${n} väntar på godkännande`,
    route: "Sträcka", start: "Börjar", driver: "Förare", status: "Läge",
    duty: "Tjänst", noDriver: "Saknar förare", without: "Förare utan tjänst",
    overdue: (t: string) => `Skulle ha börjat ${t}`,
    empty: "Inga tjänster att visa.", details: "Uppdrag och byte", change: "Byt tjänst",
    otherPapers: "Välj papper", missingPaper: "Pappret finns inte kvar i listan. Välj ett annat.",
    moreStops: (n: number) => `Visa hela tidtabellen · ${n} rader`,
    moreOffers: "Fler alternativ", missing: "Bild saknas", close: "Stäng", zoom: "Förstora", fit: "Visa hela",
    unconfirmed: "Väntar på trafikledningen",
    logIn: "Logga in som trafikledare eller lokledare för att se förarna.",
    toLogIn: "Till inloggningen",
    noMeet: "Ingen träff är startad.",
    alarms: "Tåg utan förare",
    alarm: (train: string, from: string, to: string, number: string, since: string) => `Tåg ${train} står utan förare mellan ${from} och ${to} · tjänst ${number} · sedan ${since}`,
    clear: "Kvittera",
    settings: "Det här trafikspelet väljer",
    choices: { reality: "Tågens läge och förseningar", clearances: "Tågklareringens besked", arrival: "Förarens Framme som ankomst" },
    settingsNote: "Allt är av från början. Bara trafikledningen ändrar valen.",
    reality: "Förarna ser verkligheten: var tåget är enligt stationerna, förseningen och sena mötande tåg",
    clearances: "Förarna ser tågklareringens besked: sträckan klar, spåret och att stationen väntar",
    arrival: "Framme räknas som ankomst på obemannade driftplatser och på fjärrstyrda spår utan detektering",
    drivers: "Förare",
    noDrivers: "Inga förare ännu. De kommer in med QR-koden nedan.",
    noService: "Ingen tjänst",
    service: (number: string, trains: string) => `Tjänst ${number} · tåg ${trains}`,
    checkin: (place: string, time: string) => `Incheckad ${place} kl. ${time}`,
    handOut: "Dela ut",
    takeBack: "Ta tillbaka",
    choose: "Välj tjänst",
    services: "Tjänsterna",
    trains: "Tågen",
    free: "Ledig",
    takenBy: (name: string) => `Körs av ${name}`,
    released: "Släppt på linjen",
    done: "Klar",
    messages: "Meddelanden från förarna",
    noMessages: "Inga meddelanden från förarna.",
    qr: "QR-koden till träffen",
    qrNote: "Sätt upp den på träffen. Föraren skannar, skriver sitt namn och väljer nivå. Inget konto behövs.",
    code: (code: string) => `Kod ${code.slice(0, 3)} ${code.slice(3)}`,
    letIn: "Släpp in en lokledare",
    letInNote: "Lokledaren ser förarna och delar ut tjänster, men styr ingen trafik. Koden gäller en gång i 15 minuter. Inloggningen gäller högst sju dygn och upphör tidigare vid träffens slut eller om rollen tas bort.",
    give: "Ge en kod",
    leadRole: "Lokledare",
    codeFailed: "Det gick inte att ge en kod. Försök igen.",
    codeChanged: "Kontrollera träffen och din behörighet innan du försöker igen.",
    who: "Vem, om du vill",
    given: (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`,
    lead: "Du är lokledare: du ser förarna och delar ut tjänster.",
    levels: { easy: "Lätt", medium: "Medel", experienced: "Erfaren" } as Record<string, string>,
    states: { pause: "Paus", waiting_start: "Inväntar start" } as Record<string, string>,
    kinds: { delayed: "Försenad", stopped_on_line: "Står på linjen", needs_help: "Behöver hjälp", engine_trouble: "Loket krånglar" } as Record<string, string>,
    positions: { planned: "Inte iväg än", at: "Står", on_the_way: "På väg", done: "Framme" } as Record<string, string>,
    late: (minutes: number) => `${minutes} min sent`,
    train: (number: string) => `tåg ${number}`,
    serviceNumber: (number: string) => `tjänst ${number}`,
    papers: "Efter pappret",
    papersNote: "Tjänster som saknas i planen och körs efter förarens papper. Tågklarerarna ser tåget först när du har godkänt det.",
    paperMark: "Efter pappret",
    onPaper: "på pappret",
    frontPage: "Papprets framsida",
    pictures: "Fotona",
    paperTitle: (name: string) => `${name} kör efter pappret`,
    paperStates: { waiting: "Väntar på dig", approved: "Godkänd", rejected: "Avslagen", withdrawn: "Släppt" } as Record<string, string>,
    front: (number: string | null | undefined) => `Tjänst ${number ?? "?"} på pappret`,
    end: (time: string | null | undefined, place: string | null | undefined) => `${time ?? "?"} · ${place ?? "?"}`,
    starts: "Startar",
    ends: "Slutar",
    operator: "Bolag",
    trainOnPaper: "Tåg",
    approvedTrain: "Godkänt tåg",
    photos: (pages: number, time: string, paidBy: string) => `${pages === 1 ? "En sida" : `${pages} sidor`} fotade ${time}. ${paidBy}.`,
    paidBy: { meet: "Lästa med träffens tokens", driver: "Lästa med förarens egna tokens", hub: "Lästa med hubbens egen AI" } as Record<string, string>,
    photo: (page: number) => `Foto ${page}`,
    timetable: "Avläst tidtabell",
    arrives: "ank",
    leaves: "avg",
    track: (track: string) => `spår ${track}`,
    unreadable: "tid gick inte att läsa",
    notInMeet: "finns inte i träffen",
    noStop: "ej uppehåll",
    nearest: "Närmast i planen",
    handInstead: "Dela ut den i stället",
    approve: "Godkänn tjänsten",
    reject: "Avslå",
    trainNumber: "Tågnummer hos tågklarerarna",
    reason: "Skäl till föraren",
    approveNote: (train: string) => `Godkänner du syns ${train} hos tågklarerarna, märkt Efter pappret.`,
    rejected: (reason: string) => `Avslagen: ${reason}`,
    approvedAs: (train: string) => `Godkänd som tåg ${train}, märkt Efter pappret.`,
  },
  en: {
    title: "Drivers",
    board: "Services and drivers",
    trainBoard: "Trains and drivers",
    count: (n: number, all: number) => `${n} of ${all} assigned`,
    awaiting: (n: number) => `${n} awaiting approval`,
    route: "Route", start: "Starts", driver: "Driver", status: "Status",
    duty: "Duty", noDriver: "No driver", without: "Drivers without a service",
    overdue: (t: string) => `Due to start at ${t}`,
    empty: "No services to show.", details: "Details and changes", change: "Change service",
    otherPapers: "Choose a paper", missingPaper: "This paper is no longer listed. Choose another.",
    moreStops: (n: number) => `Show full timetable · ${n} rows`,
    moreOffers: "More alternatives", missing: "Image unavailable", close: "Close", zoom: "Zoom in", fit: "Fit image",
    unconfirmed: "Waiting for dispatcher",
    logIn: "Log in as dispatcher or loco lead to see the drivers.",
    toLogIn: "To the login",
    noMeet: "No meet is running.",
    alarms: "Trains without a driver",
    alarm: (train: string, from: string, to: string, number: string, since: string) => `Train ${train} stands without a driver between ${from} and ${to} · service ${number} · since ${since}`,
    clear: "Acknowledge",
    settings: "Options for this game",
    choices: { reality: "Train positions and delays", clearances: "Clearance messages", arrival: "Counting a driver’s arrival" },
    settingsNote: "All are off to begin with. Only the dispatcher changes them.",
    reality: "The drivers see reality: where the train is according to the stations, the delay and late oncoming trains",
    clearances: "The drivers see the clearances: the section is clear, the track and that the station waits",
    arrival: "Arrived counts as arrival at unstaffed locations and on remotely controlled tracks without detection",
    drivers: "The drivers",
    noDrivers: "No drivers yet. They come in with the QR code below.",
    noService: "No service",
    service: (number: string, trains: string) => `Service ${number} · train ${trains}`,
    checkin: (place: string, time: string) => `Checked in at ${place} at ${time}`,
    handOut: "Hand out",
    takeBack: "Take back",
    choose: "Choose a service",
    services: "The services",
    trains: "The trains",
    free: "Free",
    takenBy: (name: string) => `Driven by ${name}`,
    released: "Released on the line",
    done: "Done",
    messages: "Driver messages",
    noMessages: "No messages from the drivers.",
    qr: "The meet's QR code",
    qrNote: "Put it up at the meet. The driver scans it, writes a name and chooses a level. No account is needed.",
    code: (code: string) => `Code ${code.slice(0, 3)} ${code.slice(3)}`,
    letIn: "Let in a loco lead",
    letInNote: "The loco lead sees drivers and assigns duties without controlling traffic. The code works once within 15 minutes. Sign-in lasts up to seven days and ends sooner if the meet ends or access is revoked.",
    give: "Give a code",
    leadRole: "Loco lead",
    codeFailed: "Could not issue a code. Try again.",
    codeChanged: "Check the meet and your access before trying again.",
    who: "Who, if you like",
    given: (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`,
    lead: "You are loco lead: you see the drivers and hand out services.",
    levels: { easy: "Easy", medium: "Medium", experienced: "Experienced" } as Record<string, string>,
    states: { pause: "Break", waiting_start: "Waiting to start" } as Record<string, string>,
    kinds: { delayed: "Delayed", stopped_on_line: "Stopped on the line", needs_help: "Needs help", engine_trouble: "Engine trouble" } as Record<string, string>,
    positions: { planned: "Not off yet", at: "At", on_the_way: "On the way", done: "Arrived" } as Record<string, string>,
    late: (minutes: number) => `${minutes} min late`,
    train: (number: string) => `train ${number}`,
    serviceNumber: (number: string) => `service ${number}`,
    papers: "After the paper",
    papersNote: "Services missing from the plan, run after the driver's paper. The stations see the train only once you have approved it.",
    paperMark: "After the paper",
    onPaper: "on the paper",
    frontPage: "Front page",
    pictures: "Photos",
    paperTitle: (name: string) => `${name} runs after the paper`,
    paperStates: { waiting: "Waiting for you", approved: "Approved", rejected: "Rejected", withdrawn: "Released" } as Record<string, string>,
    front: (number: string | null | undefined) => `Service ${number ?? "?"} on the paper`,
    end: (time: string | null | undefined, place: string | null | undefined) => `${time ?? "?"} · ${place ?? "?"}`,
    starts: "Starts",
    ends: "Ends",
    operator: "Operator",
    trainOnPaper: "Train",
    approvedTrain: "Approved train",
    photos: (pages: number, time: string, paidBy: string) => `${pages === 1 ? "One page" : `${pages} pages`} photographed at ${time}. ${paidBy}.`,
    paidBy: { meet: "Read with the meet's tokens", driver: "Read with the driver's own tokens", hub: "Read with the hub's own AI" } as Record<string, string>,
    photo: (page: number) => `Photo ${page}`,
    timetable: "The timetable as read",
    arrives: "arr",
    leaves: "dep",
    track: (track: string) => `track ${track}`,
    unreadable: "time could not be read",
    notInMeet: "is not in the meet",
    noStop: "no stop",
    nearest: "Nearest in the plan",
    handInstead: "Hand it out instead",
    approve: "Approve the service",
    reject: "Reject",
    trainNumber: "Train number for the stations",
    reason: "Reason for the driver",
    approveNote: (train: string) => `Once approved, ${train} shows at the stations, marked After the paper.`,
    rejected: (reason: string) => `Rejected: ${reason}`,
    approvedAs: (train: string) => `Approved as train ${train}, marked After the paper.`,
  },
};

type Text = (typeof TEXT)["sv"];

export type ForareProps = {
  /** Logged in at all: the page asks the hub whether the role may see the drivers. */
  loggedIn: boolean;
  now: Now | null;
  navigate: (href: string) => void;
  onMessage?: (text: string) => void;
  language?: Language;
  /** Given in tests; the page reads them from the hub itself. */
  initial?: { overview: DriverOverview; joining: Joining | null };
};

const refKey = (ref: ServiceRef) => `${ref.kind}:${ref.id}`;

/** What a driver row says about the driver's train: where it is, and how late (LOK-22). */
export function whereText(row: DriverRow, now: Now | null, text: Text): string {
  const position = row.position;
  if (!position) return "";
  const where = position.place ? placeName(now, position.place) : position.from_place && position.to_place ? `${placeName(now, position.from_place)} → ${placeName(now, position.to_place)}` : "";
  const late = position.delay ? ` · ${text.late(position.delay)}` : "";
  return `${text.positions[position.state] ?? position.state}${where ? ` ${where}` : ""}${late}`;
}

/** The alarm in words: which train, where, which service and since when (LOK-35). */
export function alarmText(alarm: DriverAlarm, now: Now | null, text: Text = TEXT.sv): string {
  return text.alarm(alarm.train_number ?? alarm.train ?? "?", placeName(now, alarm.from_place ?? ""), placeName(now, alarm.to_place ?? ""), alarm.number, alarm.since);
}

/** A service as the list shows it: the front of the paper, and who drives it. */
export function serviceText(offer: ServiceOffer, text: Text): string {
  const start = `${offer.start.time ?? ""} ${offer.start.place_name}`.trim();
  const end = `${offer.end.time ?? ""} ${offer.end.place_name}`.trim();
  const level = offer.level ? ` · ${text.levels[offer.level] ?? offer.level}` : "";
  const operator = offer.operator ? ` · ${offer.operator}` : "";
  return `${start} – ${end}${operator}${level}`;
}

/** A row of the timetable as read, with what could not be read said plainly (LOK-29). */
export function paperStop(row: PaperRow, text: Text) {
  const track = row.track && text.track(row.track);
  const notes = [row.stops === false && text.noStop, row.note, row.unreadable && text.unreadable, !row.place && text.notInMeet]
    .filter(Boolean).join(" · ");
  const times = [
    { label: text.arrives, time: row.arrival },
    { label: text.leaves, time: row.departure },
  ].filter(entry => entry.time);
  const line = [row.place_name, ...times.map(entry => entry.label + " " + entry.time), track, notes].filter(Boolean).join(" · ");
  return { line, track, notes, times };
}

function ReadStop({ row, text }: { row: PaperRow; text: Text }) {
  const { line, track, notes, times } = paperStop(row, text);
  return (
    <li className={row.unreadable || !row.place ? "uppsikt" : undefined}>
      <span className="stopprad">{line}</span>
      <div className="stoppkolumner" aria-hidden="true">
        {(times.length ? times : [{ label: "", time: null }]).map(({ label, time }, index) => (
          <div key={label}>
            <span>{label}</span>
            <span><b>{row.place_name}</b>{index === 0 && notes ? " · " + notes : null}</span>
            <span>{track}</span>
            {time && <time>{time}</time>}
          </div>
        ))}
      </div>
    </li>
  );
}

/** A service's state in the drivers' list: Efter pappret and where it stands (LOK-13). */
export function paperMark(offer: ServiceOffer | null | undefined, text: Text): string | null {
  if (!offer?.paper) return null;
  return `${text.paperMark} · ${text.paperStates[offer.paper] ?? offer.paper}`;
}

export function ForarePage(props: ForareProps) {
  // Clear names, paper photos, local choices and the invitation synchronously on switch.
  const key = JSON.stringify([props.loggedIn, props.now?.meet_id, props.now?.version, props.now?.run_key]);
  return <DriverSession key={key} {...props} />;
}

function DriverSession({ loggedIn, now, navigate, onMessage, language = languageOf(typeof navigator === "undefined" ? ["sv"] : (navigator.languages ?? [navigator.language])), initial }: ForareProps) {
  const text = TEXT[language];
  const [overview, setOverview] = useState<DriverOverview | null>(initial?.overview ?? null);
  const [joining, setJoining] = useState<Joining | null>(initial?.joining ?? null);
  const [refused, setRefused] = useState(false);
  const say = useCallback((error: unknown) => onMessage?.(error instanceof Error ? error.message : String(error)), [onMessage]);

  const generation = useRef(0);
  const acting = useRef(false);
  const deny = useCallback(() => {
    setRefused(true);
    setOverview(null);
    setJoining(null);
  }, []);
  const running = now !== null;
  useEffect(() => {
    if (initial || !loggedIn || !running) return;
    let active = true;
    let pending = false;
    const read = async () => {
      if (pending || acting.current) return;
      pending = true;
      const ticket = generation.current;
      try {
        const next = await api.drivers();
        if (!active || ticket !== generation.current) return;
        setOverview(next);
        setRefused(false);
      } catch (error) {
        if (!active || ticket !== generation.current) return;
        if (error instanceof Problem && (error.status === 401 || error.status === 403)) deny();
        else if (!(error instanceof Problem && error.status === 404)) say(error);
        setOverview(null);
        setJoining(null);
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = window.setInterval(read, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [initial, loggedIn, running, deny, say]);

  const authorized = loggedIn && running && !refused && !!overview;
  useEffect(() => {
    if (initial || !authorized) return;
    let active = true;
    void api.driverJoining().then(
      (next) => { if (active) setJoining(next); },
      () => { if (active) setJoining(null); },
    );
    return () => { active = false; };
  }, [initial, authorized, overview?.may_set]);

  useEffect(() => () => { generation.current++; }, []);
  const act = async (doing: () => Promise<DriverOverview>) => {
    if (acting.current) return;
    acting.current = true;
    const ticket = ++generation.current;
    try {
      const next = await doing();
      if (ticket === generation.current) setOverview(next);
    } catch (error) {
      if (ticket !== generation.current) return;
      if (error instanceof Problem && (error.status === 401 || error.status === 403)) deny();
      say(error);
    } finally {
      acting.current = false;
    }
  };

  if (!loggedIn || refused) {
    return (
      <section className="kort">
        <h1>{text.title}</h1>
        <p className="ingress">{text.logIn}</p>
        <p>
          <a
            href="/"
            onClick={(event) => {
              event.preventDefault();
              navigate("/");
            }}
          >
            {text.toLogIn}
          </a>
        </p>
      </section>
    );
  }
  if (!now) {
    return (
      <section className="kort">
        <h1>{text.title}</h1>
        <p className="ingress">{text.noMeet}</p>
      </section>
    );
  }
  if (!overview) return null;
  return <DriverBoard {...{ overview, now, text, joining, act, say, deny }} />;
}

type Action = (doing: () => Promise<DriverOverview>) => Promise<void>;

function DriverBoard({ overview, now, text, joining, act, say, deny }: {
  overview: DriverOverview; now: Now; text: Text; joining: Joining | null; act: Action; say: (error: unknown) => void;
  deny: () => void;
}) {
  const papers = overview.papers ?? [];
  const waiting = papers.filter((p) => p.status === "waiting");
  // Keep the exact paper on screen across a poll, a reorder or a decision elsewhere.
  // Never move the decision buttons to the next driver under a pointer.
  const [selected, select] = useState(waiting[0]?.paper);
  const current = selected ? papers.find((p) => p.paper === selected) : waiting[0] ?? papers[0];
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selected && current?.status === "waiting") select(current.paper);
  }, [selected, current]);
  function review(id: string) {
    select(id);
    const target = panel.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    const header = document.querySelector(".hubbhuvud")?.getBoundingClientRect().bottom ?? 0;
    window.scrollBy(0, target.getBoundingClientRect().top - Math.max(0, header) - 12);
  }
  const drivers = overview.drivers ?? [];
  const spare = drivers.filter((row) => !row.service);
  const assigned = new Map(drivers.flatMap((row) => row.service ? [[refKey(row.service.service), row] as const] : []));
  const planned = overview.services.services ?? [];
  // A duty number is not unique. A paper and a planned service can both be 24.
  const all = new Map(planned.map((offer) => [refKey(offer.service), offer]));
  for (const [key, row] of assigned) if (row.service) all.set(key, row.service);
  const offers = [...all.values()].sort((a, b) =>
    Number(b.paper === "waiting") - Number(a.paper === "waiting") ||
    Number(!!b.released_on_line) - Number(!!a.released_on_line) ||
    (a.start.time ?? "99").localeCompare(b.start.time ?? "99") ||
    a.number.localeCompare(b.number, "sv", { numeric: true })
  );
  const free = offers.filter((offer) => !offer.taken && !offer.done && !offer.paper);
  const starts = offers.flatMap((s) => s.start.time ? [s.start.time] : []).sort();
  const canGive = !!overview.may_hand_out;
  const trainList = overview.services.kind === "train";
  const hasPanel = papers.length > 0;
  return (
    <section id="forare">
      {!overview.may_set && <p className="liten">{text.lead}</p>}
      {(overview.alarms ?? []).length > 0 && (
        <section id="forare-larm" className="kort varning" role="alert" aria-labelledby="forare-larm-rubrik">
          <h2 id="forare-larm-rubrik">{text.alarms}</h2>
          <ul className="lista">
            {(overview.alarms ?? []).map((alarm) => (
              <li key={refKey(alarm.service)}>
                <div className="vem">
                  <b>{alarmText(alarm, now, text)}</b>
                </div>
                {overview.may_set && (
                  <div className="kontroller">
                    <button type="button" onClick={() => void act(() => api.clearAlarm(alarm.service))}>
                      {text.clear}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className={hasPanel ? "forargrid granskar" : "forargrid"}>
        <div className="forarlista">
          <section className="kort" aria-labelledby="tjanster-rubrik">
            <div className="forarhuvud">
              <h1 id="tjanster-rubrik">{trainList ? text.trainBoard : text.board}</h1>
              <span className="liten">
                {starts.length > 0 && <>{starts[0]}–{starts.at(-1)} · </>}
                {text.count(offers.filter((s) => s.taken).length, offers.length)}
                {waiting.length > 0 && <span className="uppsikt"> · {text.awaiting(waiting.length)}</span>}
              </span>
            </div>
            <div className="tjanstrad kolumner" aria-hidden="true">
              <span>{trainList ? text.trainOnPaper : text.duty}</span><span>{text.route}</span>
              <span>{text.start}</span><span>{text.driver}</span><span>{text.status}</span>
            </div>
            <ul id="tjanster">
              {offers.map((offer) => {
                const key = refKey(offer.service);
                const row = assigned.get(key);
                const paper = offer.service.kind === "paper" ? papers.find((p) => p.paper === offer.service.id) : undefined;
                return <ServiceLine key={key} {...{ offer, row, spare, text, now, act, canGive, free }}
                  overviewDecides={!!overview.may_set}
                  selected={!!paper && current?.paper === paper.paper}
                  onReview={paper ? () => review(paper.paper) : undefined} />;
              })}
              {!offers.length && <li className="liten">{text.empty}</li>}
            </ul>
          </section>
          <section className="kort">
            <h2>{text.messages}</h2>
            <ul id="forar-meddelanden" className="lista">
              {(overview.messages ?? []).length ? (
                (overview.messages ?? []).map((message) => (
                  <li key={message.seq}>
                    <div className="vem">
                      <b>{`${message.model_time} · ${text.kinds[message.kind] ?? message.kind}`}</b>
                      <span className="liten">{[message.driver_name, message.train_number ? text.train(message.train_number) : null, message.service_number ? text.serviceNumber(message.service_number) : null].filter(Boolean).join(" · ")}</span>
                    </div>
                  </li>
                ))
              ) : (
                <li className="tom">{text.noMessages}</li>
              )}
            </ul>
          </section>
          {papers.length > 0 && <p className="pappersnot">{text.papersNote}</p>}
        </div>
        {!!papers.length && (
          <section ref={panel} tabIndex={-1} id="efter-pappret" className={waiting.length ? "kort granskar" : "kort"} aria-label={text.papers}>
            {(papers.length > 1 || !current) && (
              <label className="pappersval">
                {text.otherPapers} ({papers.length})
                <select value={current?.paper ?? ""} onChange={(e) => select(e.target.value)}>
                  {!current && <option value="">{text.otherPapers}</option>}
                  {papers.map((p) => <option key={p.paper} value={p.paper}>
                    {p.number ?? "?"} · {p.driver_name ?? p.driver} · {text.paperStates[p.status]}
                  </option>)}
                </select>
              </label>
            )}
            {selected && !current && <p role="status">{text.missingPaper}</p>}
            {current && (
              <Paper
                key={JSON.stringify([current.paper, current.status, overview.may_set, canGive])}
                paper={current}
                text={text}
                decides={!!overview.may_set}
                onApprove={(number) => void act(() => api.approvePaper(current.paper, number))}
                onReject={(reason) => void act(() => api.rejectPaper(current.paper, reason))}
                onHandOut={canGive ? (service) => void act(() => api.handOut(current.driver, service, current.service, "waiting")) : undefined}
              />
            )}
          </section>
        )}
        <div className="forarval">
          <Settings settings={overview.settings} disabled={!overview.may_set} text={text} onChange={(settings) => void act(() => api.driverSettings(settings))} />
          {overview.may_set && <LetInLead text={text} onMessage={say} run={now.run_key} deny={deny} />}
          {(spare.length > 0 || !drivers.length) && (
            <section className="kort">
              <h2>{text.without} <span className="antal">{spare.length}</span></h2>
              <ul id="forarna" className="lista">
                {spare.map((row) => <DriverLine key={row.driver.id} {...{ row, now, text, free, canGive, act }} />)}
                {!drivers.length && <li className="tom">{text.noDrivers}</li>}
              </ul>
            </section>
          )}
          <section id="forar-qr" className="kort" aria-labelledby="forar-qr-rubrik">
            <h2 id="forar-qr-rubrik">{text.qr}</h2>
            <div className="forarinbjudan">
              {joining && <img src="/api/drift/1/drivers/connect.svg" alt={joining.url} width={180} height={180} />}
              <div>
                <p className="liten">{text.qrNote}</p>
                {joining && <>
                  <p className="koden tm-mono">{text.code(joining.code)}</p>
                  <p className="liten tm-mono">{joining.url}</p>
                </>}
              </div>
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}

function Settings({ settings, disabled, text, onChange }: { settings: DriverSettings; disabled: boolean; text: Text; onChange: (settings: DriverSettings) => void }) {
  const box = (key: "reality" | "clearances" | "arrival", label: string) => (
    <label className="val">
      <input type="checkbox" name={key} checked={Boolean(settings[key])} disabled={disabled} onChange={(event) => onChange({ ...settings, [key]: event.target.checked })} />
      <span><b>{text.choices[key]}</b><span className="liten block">{label}</span></span>
    </label>
  );
  return (
    <fieldset id="forar-val" className="kort">
      <legend>{text.settings}</legend>
      {box("reality", text.reality)}
      {box("clearances", text.clearances)}
      {box("arrival", text.arrival)}
      <p className="liten">{text.settingsNote}</p>
    </fieldset>
  );
}

function ServiceLine({ offer, row, spare, text, now, act, canGive, free, selected, overviewDecides, onReview }: {
  offer: ServiceOffer; row?: DriverRow; spare: DriverRow[]; text: Text; now: Now; act: Action; canGive: boolean;
  free: ServiceOffer[]; selected: boolean; overviewDecides: boolean; onReview?: () => void;
}) {
  const [expanded, expand] = useState(false);
  const name = row?.driver.name ?? offer.driver_name ?? row?.driver.id ?? offer.driver ?? "";
  const due = !offer.taken && !offer.done && offer.start.time && offer.start.time.slice(0, 5) < now.clock.time.slice(0, 5);
  const position = row && whereText(row, now, text);
  const mark = !overviewDecides && offer.paper === "waiting" ? text.unconfirmed : paperMark(offer, text);
  const state = offer.done ? text.done : offer.released_on_line ? text.released : due ? text.overdue(offer.start.time!)
    : !offer.taken ? text.noDriver : position || (row?.driver.state && text.states[row.driver.state]) || text.states.waiting_start;
  const alert = due || row?.position?.delay || row?.message || offer.released_on_line || offer.paper === "waiting";
  return (
    <li className={selected ? "vald" : undefined}>
      <div className="tjanstrad">
        <button type="button" className="nummer" aria-expanded={expanded} onClick={() => expand(!expanded)}
          aria-label={`${text.details} · ${offer.number} · ${offer.start.place_name} · ${name || text.free}`}>{offer.number}</button>
        <span className="stracka">{offer.start.place_name} → {offer.end.place_name}</span>
        <time>{offer.start.time ?? "–"}</time>
        {name ? <span className="namn" title={text.takenBy(name)}>
          <span className="initialer" aria-hidden="true">
            {row?.driver.photo ? <img alt="" src={row.driver.photo} /> : row?.driver.initials ?? name.slice(0, 1)}
          </span>
          <b>{name}</b>
        </span> : <span className="ledig">{offer.done ? text.done : text.free}</span>}
        <div className={alert ? "uppsikt" : offer.done || row?.position?.state === "done" ? "framme" : ""}>
          {onReview && <button className="pappersrad" type="button" aria-controls="efter-pappret" aria-pressed={selected} onClick={onReview}>{mark}</button>}
          {offer.paper !== "waiting" && <span>{row?.position?.train_number && <>{row.position.train_number} · </>}{state}</span>}
          {row?.message && <small>{row.message.model_time} · {text.kinds[row.message.kind] ?? row.message.kind}</small>}
          {row?.checkin && <small>{text.checkin(row.checkin.place_name, row.checkin.model_time)}</small>}
        </div>
      </div>
      <div className="tjanstval">
        <div className="uppdrag" hidden={!expanded}>
          <span className="liten">{serviceText(offer, text)}</span>
          {!!offer.trains?.length && <span className="liten"> · {text.train(offer.trains.join(", "))}</span>}
          {row && <ul className="lista"><DriverLine key={row.driver.id} {...{ row, now, text, free, canGive, act }} /></ul>}
        </div>
        {canGive && !offer.taken && !offer.done && !row && (
          <details className="dela">
            <summary>{text.handOut}</summary>
            {spare.length ? spare.map(({ driver }) => (
              <button key={driver.id} type="button" onClick={() => void act(() => api.handOut(driver.id, offer.service, null))}>
                {text.handOut} · {driver.name ?? driver.id} · {offer.number}
              </button>
            )) : <span className="liten">{text.noDriver}</span>}
          </details>
        )}
      </div>
    </li>
  );
}

function DriverLine({ row, now, text, free, canGive, act }: { row: DriverRow; now: Now; text: Text; free: ServiceOffer[]; canGive: boolean; act: Action }) {
  const [chosen, setChosen] = useState(!row.service && free[0] ? refKey(free[0].service) : "");
  const driver = row.driver;
  const details = [text.levels[driver.level] ?? driver.level, driver.state ? (text.states[driver.state] ?? driver.state) : null, row.service ? text.service(row.service.number, (row.service.trains ?? []).join(", ")) : text.noService, paperMark(row.service, text), whereText(row, now, text) || null, row.checkin ? text.checkin(row.checkin.place_name, row.checkin.model_time) : null].filter(Boolean);
  const pick = free.find((offer) => refKey(offer.service) === chosen);
  // A concurrent hand-out must never redirect this button to a different service.
  useEffect(() => {
    if (!pick && chosen) setChosen("");
  }, [pick, chosen]);
  return (
    <li className={row.message ? "vantar" : undefined}>
      <div className="vem">
        <b>{driver.name ?? driver.id}</b>
        <span className="liten">{details.join(" · ")}</span>
        {row.message && <span className="liten">{`${row.message.model_time} · ${text.kinds[row.message.kind] ?? row.message.kind}`}</span>}
      </div>
      {canGive && <div className="kontroller">
        {free.length > 0 && (
          <>
            <select aria-label={`${text.choose}: ${driver.name ?? driver.id}`} value={pick ? refKey(pick.service) : ""} onChange={(event) => setChosen(event.target.value)}>
              {!pick && <option value="">{row.service ? text.change : text.choose}</option>}
              {free.map((offer) => (
                <option key={refKey(offer.service)} value={refKey(offer.service)}>
                  {`${offer.number} · ${offer.start.time ?? ""} ${offer.start.place_name}`}
                </option>
              ))}
            </select>
            {(!row.service || pick) && <button type="button" disabled={!pick} onClick={() => pick && void act(() => api.handOut(driver.id, pick.service, row.service?.service ?? null, row.service?.paper))}>
              {text.handOut}
            </button>}
          </>
        )}
        {row.service && (
          <button type="button" className="fara" onClick={() => void act(() => api.takeBack(driver.id, row.service!.service, row.service!.paper))}>
            {text.takeBack}
          </button>
        )}
      </div>}
    </li>
  );
}

function PagePhoto({ src, label, text }: { src: string; label: string; text: Text }) {
  const [failed, fail] = useState(false);
  const [open, show] = useState(false);
  const [large, zoom] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  if (failed) return <span className="saknas">{label} · {text.missing}</span>;
  return (
    <>
      <a href={src} aria-haspopup="dialog" onClick={(event) => {
        event.preventDefault();
        zoom(false);
        show(true);
      }}>
        <img alt="" src={src} onError={() => fail(true)} />
        {label}
      </a>
      {open && (
        <dialog ref={dialog} className="pappersfoto" aria-label={label} onClose={() => show(false)}>
          <div className="rad">
            <b>{label}</b>
            <button type="button" onClick={() => zoom(!large)}>{large ? text.fit : text.zoom}</button>
            <button type="button" onClick={() => dialog.current?.close()}>{text.close}</button>
          </div>
          <div className="bildyta" tabIndex={0}>
            <img className={large ? "stor" : ""} alt={label} src={src} onError={() => fail(true)} />
          </div>
        </dialog>
      )}
    </>
  );
}

/** A service run after the paper (LOK-13, LOK-29): the front and the timetable as read, the
 * photos, the planned services nearest its start, and Godkänn or Avslå while it waits. */
function Paper({ paper, text, decides, onApprove, onReject, onHandOut }: { paper: PaperService; text: Text; decides: boolean; onApprove: (number: string) => void; onReject: (reason: string) => void; onHandOut?: (service: ServiceRef) => void }) {
  const [number, setNumber] = useState(paper.train_number ?? "");
  const [reason, setReason] = useState("");
  const waiting = paper.status === "waiting";
  const train = number.trim() || paper.train_number || "?";
  const rows = paper.rows ?? [];
  const candidates = paper.candidates ?? [];
  function stop(row: PaperRow, index: number) {
    return <ReadStop key={index} row={row} text={text} />;
  }
  function candidate(offer: ServiceOffer) {
    return (
      <li key={refKey(offer.service)}>
        <span>
          <b>{text.duty} {offer.number}{offer.trains?.length ? " · " + offer.trains.join(", ") : ""}</b>
          <span className="liten block">{serviceText(offer, text)}</span>
          {offer.taken && <span className="liten">{text.takenBy(offer.driver_name ?? offer.driver ?? "–")}</span>}
        </span>
        {waiting && onHandOut && !offer.taken && !offer.done && (
          <button type="button" onClick={() => onHandOut(offer.service)}>{text.handInstead}</button>
        )}
      </li>
    );
  }
  return (
    <article className={`papper ${paper.status}`} aria-label={text.paperTitle(paper.driver_name ?? paper.driver)}>
      <header className="forarhuvud">
        <h2>{text.paperTitle(paper.driver_name ?? paper.driver)}</h2>
        <span className="markt" role="status">{waiting && !decides ? text.unconfirmed : text.paperStates[paper.status]}</span>
      </header>
      <h3 className="pappersrubrik">{text.frontPage}</h3>
      <div className="pappershuvud">
        <div className="pappersnummer">
          <span className="osynlig">{text.front(paper.number)}</span>
          <span aria-hidden="true">{text.duty}<b>{paper.number ?? "?"}</b>{text.onPaper}</span>
        </div>
        <dl className="framsida">
          <dt>{text.starts}</dt>
          <dd>{text.end(paper.start.time, paper.start.place_name)}</dd>
          <dt>{text.ends}</dt>
          <dd>{text.end(paper.end.time, paper.end.place_name)}</dd>
          {paper.operator && (
            <>
              <dt>{text.operator}</dt>
              <dd>{paper.operator}</dd>
            </>
          )}
          {paper.train_number && (
            <>
              <dt>{paper.status === "approved" ? text.approvedTrain : text.trainOnPaper}</dt>
              <dd>{paper.train_number}</dd>
            </>
          )}
        </dl>
      </div>
      <h3 className="pappersrubrik">{text.pictures}</h3>
      <div className="foton">
        {(paper.photos ?? []).map((photo, index) => <PagePhoto key={photo} src={photo} label={text.photo(index + 1)} text={text} />)}
        {!paper.photos?.length && <span>{text.missing}</span>}
        <p className="liten">{text.photos(paper.pages, paper.model_time, text.paidBy[paper.paid_by] ?? paper.paid_by)}</p>
      </div>
      <h3>{text.timetable}</h3>
      <ol className="avlast">{rows.slice(0, 2).map(stop)}</ol>
      {rows.length > 2 && (
        <details>
          <summary className={rows.slice(2).some((r) => !r.place || r.unreadable) ? "uppsikt" : undefined}>{text.moreStops(rows.length)}</summary>
          <ol className="avlast" start={3}>{rows.slice(2).map(stop)}</ol>
        </details>
      )}
      <p className="liten">{paper.said}</p>
      {candidates.length > 0 && (
        <>
          <h3>{text.nearest}</h3>
          <ul className="alternativ">{candidates.slice(0, 1).map(candidate)}</ul>
          {candidates.length > 1 && <details>
            <summary>{text.moreOffers}</summary>
            <ul className="alternativ">{candidates.slice(1).map(candidate)}</ul>
          </details>}
        </>
      )}
      {paper.status === "rejected" && paper.reason && <p className="liten">{text.rejected(paper.reason)}</p>}
      {paper.status === "approved" && <p className="liten">{text.approvedAs(paper.train_number ?? "?")}</p>}
      {waiting && decides && (
        <div className="beslut">
          <label>
            {text.trainNumber} <input maxLength={20} value={number} onChange={(event) => setNumber(event.target.value)} />
          </label>
          <button type="button" className="tm-knapp primar" onClick={() => onApprove(number)}>
            {text.approve}
          </button>
          <label>
            {text.reason} <input required maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          <button type="button" className="fara" disabled={!reason.trim()} onClick={() => onReject(reason.trim())}>
            {text.reject}
          </button>
          <p className="liten">{text.approveNote(train)}</p>
        </div>
      )}
    </article>
  );
}

function LetInLead({ text, onMessage, run, deny }: {
  text: Text; onMessage: (error: unknown) => void; run: Now["run_key"]; deny: () => void;
}) {
  const { name, setName, given, busy, give, dismiss } = useOneTimeCode(
    name => api.locoLeadCode(name, run),
    error => {
      if (error instanceof Problem && [401, 403, 412].includes(error.status)) {
        deny();
        onMessage(text.codeChanged);
      } else onMessage(text.codeFailed);
    },
  );
  return (
    <section id="slapp-in-lokledare" className="kort" aria-labelledby="lokledare-rubrik">
      <h2 id="lokledare-rubrik">{text.letIn}</h2>
      <p className="liten">{text.letInNote}</p>
      {given ? (
        <div className="engangskod" aria-live="polite">
          <p style={{ overflowWrap: "anywhere" }}>{text.leadRole}{name && <> · <bdi>{name}</bdi></>}</p>
          <p className="koden tm-mono">{text.given(given.code)}</p>
          <button type="button" className="tm-knapp" onClick={dismiss}>{text.done}</button>
        </div>
      ) : (
        <form
          className="formular rad"
          onSubmit={(event) => {
            event.preventDefault();
            void give();
          }}
        >
          <label>
            {text.who} <input disabled={busy} maxLength={40} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <button type="submit" disabled={busy} className="tm-knapp primar">
            {text.give}
          </button>
        </form>
      )}
    </section>
  );
}
