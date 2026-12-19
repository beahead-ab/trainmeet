import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Automation, ChangePlace, Client, ClockControl, Leg, NewDay, Now, Package, TakeOver, Weekday } from "./api";
import { Klockkort } from "./Klockkort";
import { PlaceActions } from "./PlaceActions";
import { HelaBanan } from "./HelaBanan";
import { Strackor } from "./Strackor";
import { Andringar } from "./Andringar";
import { Följer, Rattelser, Spärrad, Tillbakadragen } from "./Versionsbyte";
import type { DriftChange } from "./changes";
import { Banoversikt, BanaSvep, Bantecken, lineStrip, useDriverIcons, DeladeSpar, leaderSilent, numbers, reminderMinutes, sectionLabel, SWEDISH, trafficOf, type MeetChoice } from "@trainmeet/hubben";
import { CASES, DISTURBANCES, DRIVER_MESSAGES, LOST, ORDINARY, STATES, WEEKDAYS, byStation, dayDue, dayName, dayNote, dayTitle, modeText, partText, placeCode, placeName, stationOf } from "./drift";
import { alarmText } from "./Forare";
import { Chip, Chips } from "./ui";

// Nu (S6, TRAFIK-01): the meet, its clock, the open clearances and the trains. Everyone sees
// it (S1); logged in, one also gets the clock's buttons and Automatiken (F14).

export type NuProps = {
  hubName?: string | undefined;
  admin: boolean;
  elapsedMs?: number;
  stale?: boolean;
  /** The one with the hub's PIN (H18): Ta över i molnet too. Left out, the same as admin. */
  owner?: boolean;
  now: Now | null;
  clients: Client[];
  choices: MeetChoice[];
  asked: string | null;
  automation: Automation | null;
  openAutomation?: boolean;
  onClock?: (control: ClockControl) => void;
  onNewDay?: (request: NewDay) => void;
  /** The package Drift goes by, for Ny driftändring (TRAFIK-02). */
  pkg?: Package | null;
  lineFailed?: boolean;
  onChange?: (change: DriftChange) => void;
  onDrop?: (id: string) => void;
  onForce?: (id: string) => void;
  /** Versionsbyte (TRAFIK-03) and Lås upp (DRIFT-47). */
  switching?: ReactNode;
  onUnlock?: () => void;
  onTakeOver?: (choice: TakeOver) => void;
  leaderNotice?: ReactNode;
  onStart?: (choice: MeetChoice, day: Weekday) => void;
  onPlace?: (change: ChangePlace) => void;
};

export function NuPage(props: NuProps) {
  const { now } = props;
  // While another hub leads the meet this one only shows it (SYNK-14): no controls to refuse,
  // only Ta över when the leader has gone silent.
  return now ? <Meet key={JSON.stringify([now.meet_id, now.run_key, props.admin, !!now.leader])}
    {...props} pkg={props.admin ? props.pkg : null} lineFailed={props.admin && props.lineFailed}
    switching={props.admin ? props.switching : null}
    admin={props.admin && !now.leader} leaderAdmin={props.owner ?? props.admin} now={now} /> : <NoMeet {...props} />;
}

/** Lokföraren in Nu (LOK-35, LOK-23): a train that stands without a driver on the line, at
 * once, and the drivers' latest messages. Nu is open to everyone, so there are no names (B13). */
export function Forarna({ now }: { now: Now }) {
  const alarms = now.driver_alarms ?? [];
  const messages = now.driver_messages ?? [];
  if (!alarms.length && !messages.length) return null;
  return (
    <section id="forar-larm" className={"kort" + (alarms.length ? " varning" : "")} aria-labelledby="forar-larm-rubrik">
      <h2 id="forar-larm-rubrik">Förarna</h2>
      {alarms.length > 0 && (
        <ul className="lista" role="alert">
          {alarms.map((alarm) => (
            <li key={`${alarm.service.kind}:${alarm.service.id}`}>
              <div className="vem">
                <b>{alarmText(alarm, now)}</b>
              </div>
              <a className="liten" href="/drift/forare">
                Förare →
              </a>
            </li>
          ))}
        </ul>
      )}
      {messages.length > 0 && (
        <ul className="lista" id="forar-meddelanden-nu">
          {messages.map((message) => (
            <li key={message.seq}>
              <div className="vem">
                <b>{`${message.model_time} · ${DRIVER_MESSAGES[message.kind] ?? message.kind}`}</b>
                <span className="liten">{[message.train_number ? `Tåg ${message.train_number}` : null, message.service_number ? `tjänst ${message.service_number}` : null].filter(Boolean).join(" · ")}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** An unanswered request is reminded of every third minute (H39, DRIFT-33). */
export const reminded = (count: number | undefined) => (count ? ` · påmind ${count === 1 ? "en gång" : `${count} gånger`}` : "");

function NoMeet({ admin, choices, asked, onStart }: NuProps) {
  // Versions arrive after Provbanan. Follow the requested version until the
  // dispatcher has chosen, and keep any manual day bound to that choice.
  const [selection, select] = useState<{ value: string; day?: Weekday }>();
  const picked = choices.find(option => option.value === selection?.value)
    ?? choices.find(option => option.value === asked) ?? choices[0];
  const day = (selection?.value === picked?.value && selection?.day) || picked?.startDay || "mon";
  return (
    <section id="no-meet" className="kort">
      <h1>Ingen träff är startad</h1>
      <p className="ingress">
        Hubben kör en träff åt gången: Provbanan, eller en version av en träff som publicerats i <a href="/planering">Planering</a>.
      </p>
      {admin ? (
        <div className="rad">
          <label>
            Träff{" "}
            <select id="first-choice" value={picked?.value} onChange={(event) => select({ value: event.target.value })}>
              {choices.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.meet === "provbanan" ? option.name : `${option.name} · ${option.note}`}
                </option>
              ))}
            </select>
          </label>
          <label>
            Trafikdag{" "}
            <select id="first-day" value={day} onChange={(event) => picked && select({ value: picked.value, day: event.target.value as Weekday })}>
              {WEEKDAYS.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            id="start-meet"
            type="button"
            className="primar"
            disabled={!picked}
            onClick={() => picked && onStart?.(picked, day)}
          >
            Starta träffen
          </button>
        </div>
      ) : (
        <p className="liten">Logga in för att starta en träff.</p>
      )}
    </section>
  );
}

/** Dygnsskiftet (F7, TRAFIK-22): Starta ny dag, by hand by default. The clock stands where it
 * is after midnight, else at the time of the change; the trains stand just before the day's
 * first departure. Whether it is automatic, and its time, is set under the gear. */
function Dygnsskifte({ now, onNewDay }: { now: Now; onNewDay?: (request: NewDay) => void }) {
  const [time, setTime] = useState<string | null>(null);
  const day = now.day;
  if (!day) return null;
  const chosen = time ?? day.suggested;
  const due = dayDue(day);
  return (
    <section id="day-change" aria-labelledby="day-change-title">
      <h2 id="day-change-title">Dygnsskifte</h2>
      <p className="liten">{dayNote(day)}</p>
      {due && (
        <p id="day-due" className="pamin" role="status">
          {due}
        </p>
      )}
      <div className="rad">
        <label>
          Klockan
          <input id="new-day-time" type="time" step={60} value={chosen} onChange={(event) => setTime(event.target.value || null)} />
        </label>
        <button id="new-day" type="button" className={day.due ? "primar" : undefined} onClick={() => onNewDay?.({ time: chosen })}>
          {`Starta ${dayTitle(day.next_game_day, day.next_traffic_day).toLowerCase()}`}
        </button>
      </div>
      <p className="liten">Tågen ställs strax före dagens första avgång. Ett tåg som är ute kör klart först. Den nya dagen kan ångras.</p>
    </section>
  );
}

const TELLURIAN_STATES: Record<string, string> = {
  None: "ingen klarering",
  Requested: "begärd",
  Accepted: "klar",
  Rejected: "nekad",
  Revoked: "återtagen",
  Departed: "avgått",
  Arrived: "framme",
  Canceled: "inställd",
  Unknown: "okänt läge",
};

const DRIFT_STATES: Record<string, string> = {
  waiting: "begärd",
  approved: "klar",
  rejected: "nekad",
  cancelled: "inställd",
  invalidated: "ogiltig",
};

/** Tellurian Dispatch i skugga (H79, IMPORT-34): Tellurian's clearances beside Drift's, with
 * what differs marked. Nothing is sent to Tellurian, and Drift is never touched. */
export function Tellurian({ now }: { now: Now }) {
  const shadow = now.tellurian;
  if (!shadow) return null;
  const sections = shadow.sections ?? [];
  const unmatched = shadow.unmatched ?? [];
  const differences = shadow.differences ?? 0;
  const contact =
    shadow.contact === "ok"
      ? differences
        ? `${differences} ${differences === 1 ? "skillnad" : "skillnader"} mot Drift`
        : "inga skillnader mot Drift"
      : shadow.contact === "lost"
        ? `ingen kontakt${shadow.heard ? ` sedan ${new Date(shadow.heard).toLocaleTimeString("sv-SE")}` : ""}${shadow.problem ? ` · ${shadow.problem}` : ""}`
        : "väntar på första svaret";
  return (
    <section id="tellurian" className={"kort tellurian" + (shadow.contact === "lost" ? " varning" : "")} aria-labelledby="tellurian-rubrik">
      <h2 id="tellurian-rubrik">
        Tellurian Dispatch i skugga{shadow.simulated ? " · simulerad" : ""}
      </h2>
      <p className="liten" role="status" id="tellurian-lage">
        {`TrainMeet klarerar. Tellurian läses bredvid · ${contact}.`}
      </p>
      {sections.length > 0 && (
        <table className="tabell" id="tellurian-sektioner">
          <thead>
            <tr>
              <th>Tåg</th>
              <th>Sträcka</th>
              <th>Tellurian</th>
              <th>Drift</th>
            </tr>
          </thead>
          <tbody>
            {sections.map((section, index) => (
              <tr key={index} className={section.differs ? "skiljer" : undefined}>
                <td>{section.train_number ?? section.train}</td>
                <td>{`${section.from_code ?? "?"}–${section.to_code ?? "?"}`}</td>
                <td>{TELLURIAN_STATES[section.state] ?? section.state}</td>
                <td>
                  {section.drift ? DRIFT_STATES[section.drift] ?? section.drift : "–"}
                  {section.differs && section.note ? <span className="liten">{` · ${section.note}`}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {unmatched.length > 0 && <p className="liten">{`Saknas hos Tellurian: ${unmatched.join(", ")}.`}</p>}
    </section>
  );
}

/** FastClock as the meet's clock (F12, IMPORT-35): Drift follows it, and the time and speed are
 * set there. Without an answer the last time stands, with a warning; no other clock takes over. */
export function FastClock({ now }: { now: Now }) {
  const clock = now.external_clock;
  if (!clock) return null;
  const day = clock.weekday ? dayName(clock.weekday).toLowerCase() : clock.session ? `pass ${clock.session}` : null;
  const said = [clock.available && day ? `FastClock säger ${day}` : null, clock.completed ? "dagens spel är slut" : clock.reason, clock.message].filter(Boolean);
  return (
    <div id="fastclock" className={"kort fastclock" + (clock.available ? "" : " varning")} role={clock.available ? "status" : "alert"}>
      <p>
        <b>{`Klockan följer FastClock · ${clock.name}`}</b>
        {said.length ? <span className="liten">{` · ${said.join(" · ")}`}</span> : null}
      </p>
      {!clock.available && <p className="liten">{clock.warning}</p>}
      <p className="liten">{clock.can_control ? "Start och stopp går till FastClock. Tiden och hastigheten ändras där." : "Tiden, hastigheten, start och stopp ändras i FastClock."}</p>
    </div>
  );
}

// H47, H49. Fit a long line in the room available on a laptop. On a
// phone, keep the full-size fields and the shortcuts to adjacent stations.
function useLineView(pkg: Package) {
  const title = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState(false);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = title.current;
    if (!node) return;
    const size = () => {
      const width = node.clientWidth;
      // Account for the clock, the leader notice and any pending reminders.
      // Scrolling to a section must not change the scale under the pointer.
      const bottom = Math.ceil(node.getBoundingClientRect().bottom + window.scrollY);
      // Keep at least the room screen's 3:1 aspect on a wide desk. Otherwise
      // the clock controls can squeeze a two-row layout into one thin line.
      const height = Math.min(820, Math.max(500, Math.ceil(width / 3), window.innerHeight - bottom - 24));
      setRoom(old => old.width === width && old.height === height ? old : { width, height });
    };
    const observer = new ResizeObserver(size);
    observer.observe(node);
    const meet = node.closest("#meet");
    if (meet) observer.observe(meet);
    window.addEventListener("resize", size);
    size();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", size);
    };
  }, []);
  const strip = useMemo(() => {
    const { width, height } = room;
    if (width < 900 || lineStrip(pkg).width <= width) return null;
    const line = lineStrip(pkg, width / height);
    return { ...line, scale: Math.min(width / line.width, height / line.height) };
  }, [pkg, room]);
  const toggle = strip && (
    <button className="nu-forstora" type="button" onClick={() => setDetail(!detail)}>
      {detail ? "Visa hela banan" : "Förstora spåren"}
    </button>
  );
  return { title, toggle, overview: detail ? null : strip };
}

/** SKARM-21: the same live track fields as Deltagarna and the room screens. */
function Banan({ pkg, now, elapsedMs, stale, automation }: {
  pkg: Package; now: Now; elapsedMs: number; stale: boolean; automation: Automation | null;
}) {
  const settings = automation?.settings;
  const minutes = settings?.enabled && settings.stabling ? settings.stabling_minutes : null;
  const traffic = trafficOf(pkg, now);
  const drivers = useDriverIcons(stale ? null : now.switch_revision);
  const { title, toggle, overview } = useLineView(pkg);
  const map = { drivers, sectionPrefix: "nu-section-", pkg, now, traffic };
  const summary = numbers(traffic, SWEDISH).map(([count, label]) => `${count} ${label}`).join(" · ");
  return (
    <section className="kort nu-bana" aria-labelledby="nu-bana-title">
      <div ref={title} className="banrubrik">
        <h2 id="nu-bana-title">Banan just nu</h2>
        <span className="liten">{summary}</span>
        {toggle}
        <HelaBanan drivers={drivers} label="Öppna som skärm" now={now} pkg={pkg} traffic={traffic} elapsedMs={elapsedMs} stale={stale} />
      </div>
      {overview ? (
        <div className="nu-oversikt" style={{ height: Math.ceil(overview.scale * overview.height) }}>
          <Banoversikt {...map} strip={overview} />
        </div>
      ) : <BanaSvep {...map} />}
      <DeladeSpar pkg={pkg} traffic={traffic} />
      <Bantecken minutes={minutes} />
    </section>
  );
}

function Reminders({ now, pkg }: { now: Now; pkg?: Package | null }) {
  const waiting = now.clearances.filter((c) => c.status === "waiting" && !c.departed && c.reminders);
  if (!waiting.length) return null;
  return (
    <section className="paminnelser" aria-label="Påminnelser" aria-live="polite">
      {waiting.map((c) => {
        const section = pkg?.sections?.find((item) => item.id === c.section);
        const label = section && sectionLabel(section);
        const direction = `${placeName(now, c.from_place)} → ${placeName(now, c.to_place)}`;
        const show = () => {
          const target = document.getElementById("nu-section-" + c.section) ?? document.getElementById("nu-case-" + c.clearance_id);
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: "center", inline: "center" });
        };
        return (
          <div className="paminnelse" key={c.clearance_id}>
            <span>
              <strong>Påminnelse</strong> · Begäran för <b>{c.train_number}</b> {direction}{label && ` på sträcka ${label}`} har inte besvarats på <b>minst {reminderMinutes(c.reminders)} min</b> (verklig tid).
            </span>
            <button type="button" onClick={show} aria-label={`Visa sträcka ${label || direction} för tåg ${c.train_number}`}>
              {label ? `Visa sträcka ${label}` : "Visa sträcka"}
            </button>
          </div>
        );
      })}
    </section>
  );
}

type View = "sections" | "trains" | "online" | "waiting" | "changes";

function goToPanel(id: string) {
  const panel = document.getElementById(id);
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: "start" });
}

function Meet(props: NuProps & { now: Now; leaderAdmin?: boolean }) {
  const { admin, now, onClock } = props;
  const stale = !!props.stale || leaderSilent(now);
  const canSetClock = admin && !now.locked && !stale;
  // Watching the Pi's map (LF29) does not give the follower the Pi's controls.
  const mapPackage = props.pkg?.meet.id === now.meet_id ? props.pkg : null;
  const pkg = admin ? mapPackage : null;
  const [picked, setPicked] = useState<View>("sections");
  const sections = pkg?.sections?.length ?? 0;
  const view = picked === "sections" && !sections ? "trains" : picked;
  const waiting = now.clearances.filter(c => c.status === "waiting" && !c.departed);
  const cases = view === "waiting" ? waiting : now.clearances;
  const online = now.legs.filter(leg => leg.state === "on_the_way");
  const filters = (
    <Chips label="Visa trafik">
      {sections > 0 && <Chip label="Sträckor" count={sections} pressed={view === "sections"} onClick={() => setPicked("sections")} />}
      <Chip label="Tåg" count={new Set(now.legs.map(leg => leg.train)).size} pressed={view === "trains"} onClick={() => setPicked("trains")} />
      <Chip label="På linjen" count={new Set(online.map(leg => leg.train)).size} pressed={view === "online"} onClick={() => setPicked("online")} />
      <Chip label="Väntar på svar" count={waiting.length} pressed={view === "waiting"} onClick={() => setPicked("waiting")} />
      {admin && <Chip label="Ändringar" count={now.changes?.filter(c => c.status !== "dropped").length ?? 0} pressed={view === "changes"} onClick={() => setPicked("changes")} />}
    </Chips>
  );
  return (
    <section id="meet">
      <div className="sidrubrik">
        <h1 id="title">{now.name}</h1>
        <p id="subtitle" className="liten">
          {`Trafikdag ${dayName(now.traffic_day)} · dag ${now.game_day} · `}
          {stale || now.external_clock?.available === false ? "senast bekräftad tid" : now.clock.running ? `klockan går i ${now.clock.speed}×` : "klockan står still"}
        </p>
      </div>
      {admin && <Spärrad now={now} stale={props.stale} onUnlock={props.onUnlock} />}
      <Klockkort key={JSON.stringify([now.meet_id, now.game_day, now.version, now.traffic_day, now.jump?.seq, admin, now.locked, !!now.external_clock])}
        admin={canSetClock} now={now} choices={props.choices} elapsedMs={props.elapsedMs} stale={stale} onClock={onClock}
        pkg={pkg}>
        {canSetClock && now.day && <details className="klockbyte" open={now.day.due || now.day.waiting || undefined}>
          <summary>Nytt trafikdygn{now.day.due || now.day.waiting ? " · dags för byte" : ""}</summary>
          <Dygnsskifte now={now} onNewDay={props.onNewDay}/>
        </details>}
      </Klockkort>
      <FastClock now={now} />
      <Tellurian now={now} />
      {props.leaderNotice}
      <Följer now={now} admin={props.leaderAdmin} stale={props.stale} onTakeOver={props.onTakeOver} />
      <Tillbakadragen now={now} />
      {admin && <Rattelser now={now} />}
      <Forarna now={now} />
      <Reminders now={now} pkg={pkg} />
      {admin && <div className="nu-genvagar" role="group" aria-label="Genvägar i Nu">
        <button type="button" onClick={() => goToPanel("nu-trafik")}>Till trafiken</button>
        <button type="button" onClick={() => goToPanel("nu-sida")}>Version och drift</button>
      </div>}
      {props.lineFailed && !mapPackage && <p className="kort" role="status">Det gick inte att hämta banan. Sidan försöker igen.</p>}
      {mapPackage && <Banan pkg={mapPackage} now={now} elapsedMs={props.elapsedMs ?? 0} stale={stale}
        automation={admin && !stale ? props.automation : null} />}
      <div className="nu-spalter">
        <div id="nu-trafik" role="region" aria-label="Trafiken" tabIndex={-1}>
          {admin ? <Andringar key={JSON.stringify([now.version, now.locked])} now={now} pkg={pkg} filters={filters} showList={view === "changes"}
            onMake={props.onChange} onDrop={props.onDrop} onForce={props.onForce} /> : filters}
          {view === "sections" && pkg && <Strackor pkg={pkg} now={now} />}
          <h2>
            {view === "waiting" ? "Väntar på svar" : "Öppna klareringar"}{" "}
            <span id="case-count" className="antal">
              {cases.length}
            </span>
          </h2>
          <ul id="cases" className="lista">
            {cases.length ? (
              cases.map((clearance) => (
                <li key={clearance.clearance_id} id={"nu-case-" + clearance.clearance_id} tabIndex={-1} className={clearance.status === "waiting" && clearance.reminders ? "vantar" : undefined}>
                  <div className="vem">
                    <b>{`${clearance.train_number} · ${placeCode(now, clearance.from_place)} → ${placeCode(now, clearance.to_place)}`}</b>
                    <span className="liten">{`${clearance.departed ? "På väg" : (CASES[clearance.status] ?? clearance.status)} · begärd ${clearance.requested_at}${reminded(clearance.reminders)}`}</span>
                  </div>
                </li>
              ))
            ) : (
              <li className="tom">{view === "waiting" ? "Ingen väntar på svar." : "Inga öppna klareringar."}</li>
            )}
          </ul>
          <Belagda now={now} />
          {(view === "trains" || view === "online") && <Tagtabell now={now} onLine={view === "online"} />}
        </div>
        <aside id="nu-sida" aria-label="Om driften" tabIndex={-1}>
          {props.switching}
          {admin && <Installningar now={now} automation={props.automation} pkg={pkg} />}
          <section className="kort">
            <h2>Vem leder</h2>
            <strong>{now.leader?.hub_name ?? (admin && props.hubName ? props.hubName : "Den här hubben")}</strong>
            {now.leader && <p className="liten">Den här hubben följer träffen.</p>}
          </section>
          {admin && props.automation && <Automatiken {...props} automation={props.automation} />}
        </aside>
      </div>
    </section>
  );
}

function Tagtabell({now, onLine}: {now: Now; onLine: boolean}) {
  const [filter, setFilter] = useState<Leg["state"] | "all">("all");
  const counts: Record<string, number> = {};
  for (const leg of now.legs) counts[leg.state] = (counts[leg.state] ?? 0) + 1;
  const legs = onLine ? now.legs.filter(leg => leg.state === "on_the_way") : now.legs.filter((leg) => filter === "all" || leg.state === filter);
  // Belagd enligt detekteringen från en station på nivå 3 (section.occupancy, DRIFT-16).
  const detected = new Set((now.detected ?? []).map((d) => d.section));
  return (
    <>
      <h2>{onLine ? "På linjen" : "Tågen"}</h2>
      {!onLine && <Chips label="Visa">
        <Chip label="Alla" pressed={filter === "all"} onClick={() => setFilter("all")} count={now.legs.length} />
        {(Object.entries(STATES) as [Leg["state"], string][]).map(([state, label]) => (
          <Chip key={state} label={label} pressed={filter === state} onClick={() => setFilter(state)} count={counts[state] ?? 0} />
        ))}
      </Chips>}
      {!legs.length && <p className="liten">Inga tåg i det här läget.</p>}
      <div className="ram">
        <table className="tabell">
          <thead>
            <tr>
              <th>Tåg</th>
              <th>Sträcka</th>
              <th>Avgång</th>
              <th>Ankomst</th>
              <th>Läge</th>
              <th>Spår</th>
            </tr>
          </thead>
          <tbody id="legs">
            {legs.map((leg) => (
              <tr key={leg.leg} className={leg.state === "arrived" ? "klar" : undefined}>
                <td className="tag">
                  {leg.train_number}
                  {leg.paper && <span className="markt"> efter pappret</span>}
                </td>
                <td>
                  {`${placeName(now, leg.from_place)} → ${placeName(now, leg.to_place)}`}
                  {detected.has(leg.section) && leg.state !== "arrived" && leg.state !== "planned" ? (
                    <span className="belagd" title="Belagd enligt detekteringen">
                      {" "}
                      belagd
                    </span>
                  ) : null}
                </td>
                <td>{leg.departure ?? "–"}</td>
                <td>{leg.arrival ?? "–"}</td>
                <td>
                  <span className={`pill ${leg.state}`}>{STATES[leg.state]}</span>
                </td>
                <td>{leg.track ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Installningar({now, automation, pkg}: {now: Now; automation: Automation | null; pkg: Package | null}) {
  const settings = automation?.settings;
  return <section className="kort" id="nu-settings">
    <h2>Driftinställningar</h2>
    <dl>
      {pkg && <><dt>Klarering som grundläge</dt><dd>{pkg.meet.clearance_mode === "direct" ? "Direkt" : "Begärd"}</dd></>}
      {settings && <>
        <dt>Automatiken</dt><dd>{settings.enabled ? "På" : "Av"}</dd>
        <dt>Övertag vid tappad kontakt</dt><dd>{LOST.find(([m]) => m === settings.lost_contact_minutes)?.[1] ?? "–"}</dd>
        <dt>Störningar</dt><dd>{DISTURBANCES[settings.disturbance]}</dd>
      </>}
      {now.day && <><dt>Dygnsskifte</dt><dd>{now.day.mode === "automatic" ? "Automatiskt " + now.day.time : "Manuellt"}</dd></>}
    </dl>
    <a href="/installningar">Öppna inställningar</a>
  </section>;
}

/** The sections a station at level 3 says are occupied (section.occupancy): they stop direct
 * clearance and the automation there, and free nothing by themselves (DRIFT-16). */
function Belagda({ now }: { now: Now }) {
  const found = now.detected ?? [];
  if (!found.length) return null;
  return (
    <p id="belagda" className="liten">
      Belagt enligt detekteringen:{" "}
      {found.map((d, i) => (
        <span key={d.section}>
          {i ? ", " : ""}
          <span className="belagd">{`${placeCode(now, d.place_a)}–${placeCode(now, d.place_b)}`}</span>
        </span>
      ))}
      {" · stoppar direktklarering och automatiken där."}
    </p>
  );
}

/** Automatiken (F14): who works each place, leave and take back; its settings are under the
 * gear (H48, H50). */
function Automatiken({ now, clients, automation, openAutomation, onPlace }: NuProps & { now: Now; automation: Automation }) {
  const settings = automation.settings;
  const counts: Record<string, number> = { manned: 0, offered: 0, remote: 0, no_contact: 0, automatic: 0 };
  // A part of a station that is its own driftplats is a row of its own, after its station
  // (TRAFIK-35).
  const places = byStation(automation.places ?? [], (place) => place.place, (place) => stationOf(now, place.place));
  for (const place of places) counts[place.mode] = (counts[place.mode] ?? 0) + 1;
  const clientName = (id: string) => clients.find((client) => client.client_id === id)?.name ?? id;
  const trains = (automation.trains ?? []).filter((train) => !ORDINARY.has(train.reason));
  const summary = settings.enabled
    ? ` · ${counts["automatic"]} automatiska, ${counts["manned"]} bemannade` + (counts["remote"] ? `, ${counts["remote"]} fjärrstyrda` : "") + (counts["no_contact"] ? `, ${counts["no_contact"]} utan kontakt` : "")
    : " · avstängd";
  return (
    <details id="automatiken" className="kort" open={openAutomation}>
      <summary>
        <h2 className="sammanfattning">
          Automatiken{" "}
          <span id="auto-summary" className="liten">
            {summary}
          </span>
        </h2>
      </summary>
      <p className="liten">
        En driftplats som ingen box eller TKL arbetar med sköts av automatiken: den ger klart när spåret är ledigt, skickar sina tåg och tar emot dem. Den första box eller TKL som arbetar med platsen gör den bemannad.
      </p>
      <p className="liten">En station som lämnats över är fjärrstyrd: den som tog emot den lägger tågvägarna och klarerar för hela stationen. Ta över ger stationen till automatiken, och Lämna tillbaka ger den till den som styrde den.</p>
      <div className="ram">
        <table className="tabell">
          <thead>
            <tr>
              <th>Driftplats</th>
              <th>Läge</th>
              {!now.locked && <th>
                <span className="osynlig">Åtgärd</span>
              </th>}
            </tr>
          </thead>
          <tbody id="auto-places">
            {places.map((place) => (
              <tr key={place.place} className={stationOf(now, place.place) ? "del" : undefined}>
                <td>
                  {`${place.name} (${place.code})`}
                  {stationOf(now, place.place) && <span className="liten block">{partText(now, stationOf(now, place.place))}</span>}
                </td>
                <td>
                  <span className={`pill ${place.mode}`}>{modeText(place, clientName)}</span>
                </td>
                {!now.locked && <td>
                  <PlaceActions place={place} clientName={clientName} onPlace={onPlace} />
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>
        Automatiken väntar med{" "}
        <span id="auto-count" className="antal">
          {trains.length}
        </span>
      </h3>
      <ul id="auto-trains" className="lista">
        {trains.length ? (
          trains.slice(0, 12).map((train) => (
            <li key={train.call}>
              <div className="vem">
                <b>{`${train.train} · ${placeCode(now, train.from_place)} → ${placeCode(now, train.to_place)}`}</b>
                <span className="liten">{train.reason}</span>
              </div>
            </li>
          ))
        ) : (
          <li className="tom">{settings.enabled ? "Inga tåg väntar." : "Automatiken är avstängd."}</li>
        )}
      </ul>
      <p className="liten">
        Automatikens inställningar finns under kugghjulet, i <a href="/installningar#automatik">Inställningar</a>.
      </p>
    </details>
  );
}

