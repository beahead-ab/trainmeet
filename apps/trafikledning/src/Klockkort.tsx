import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clockText, DAY, type MeetChoice } from "@trainmeet/hubben";
import type { ClockControl, Now, Package, Weekday } from "./api";
import { clockAt, dayName, jumpNote, jumpText, minuteOf, SPEEDS, weekdayLabels } from "./drift";
import { runningAt, trafficWeek, type TrafficDay } from "./trafikdygn";
import { Chip, Chips } from "./ui";
import { t } from "./i18n";

type Props = {
  admin: boolean;
  now: Now;
  elapsedMs?: number;
  stale?: boolean;
  choices: MeetChoice[];
  pkg: Package | null;
  onClock?: (control: ClockControl) => void;
  children?: ReactNode;
};

const title = (day: Weekday) => weekdayLabels().find(([id]) => id === day)?.[1] ?? dayName(day);
const position = (minute: number) => (minute / (DAY - 1)) * 100 + "%";

function DayStrip({ days, current, minute, chosen, onPick, viewing, onView }: {
  days: TrafficDay[]; current: number; minute: number; chosen: number;
  onPick?: (minute: number) => void;
  viewing: number; onView: (index: number) => void;
}) {
  const timeline = useRef<HTMLDivElement>(null);
  const max = Math.max(1, ...days.flatMap(day => day.counts));
  useEffect(() => {
    const strip = timeline.current;
    const target = strip?.querySelector<HTMLElement>(`[data-dygn="${viewing}"]`);
    if (!strip || !target) return;
    const center = () => { strip.scrollLeft = target.offsetLeft - (strip.clientWidth - target.clientWidth) / 2; };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [viewing, days.length]);

  const selectVisibleDay = () => {
    const strip = timeline.current;
    if (!strip || strip.clientWidth === 0) return;
    const start = strip.scrollLeft;
    const end = start + strip.clientWidth;
    const nodes = [...strip.querySelectorAll<HTMLElement>("[data-dygn]")];
    const target = nodes.find(node => Number(node.dataset.dygn) === viewing);
    if (target && target.offsetLeft >= start - 1 && target.offsetLeft + target.clientWidth <= end + 1) return;
    const middle = (start + end) / 2;
    const nearest = nodes.find(node => node.offsetLeft + node.offsetWidth > middle);
    if (nearest) onView(Number(nearest.dataset.dygn));
  };
  return (
    <div className="dygnsrad" ref={timeline} role="group" aria-label={t("Planerad trafik per halvtimme")}
      onScrollEnd={selectVisibleDay}>
      {days.map(day => {
        const here = day.index === current;
        return (
          <section className="trafikdygn" key={day.index} data-dygn={day.index} aria-current={here ? "date" : undefined}>
            <div className="dygnsnamn">{t("{title} · dag {index}", { title: title(day.day), index: day.index })}</div>
            <div className="tidsstaplar" role="img" aria-label={day.counts.length ? t("Som mest {v} tåg under en halvtimme", { v: Math.max(...day.counts) }) : t("Tidtabell saknas")}>
              {day.counts.map((count,i) => (
                <i key={i} data-antal={count} title={t("{clockAt} · {count} tåg", { clockAt: clockAt(i*30), count })}
                  className={day.index < current || (here && i*30 <= minute) ? "passerad" : ""}
                  style={{height: (count/max)*100 + "%"}}/>
              ))}
            </div>
            <div className="dygnstimmar" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span></div>
            {here && <>
              <div className="nutid" style={{left:position(minute)}}/>
              <span className="nuetikett" style={{left:`clamp(43px, ${position(minute)}, 100% - 43px)`}}>{t("NU {clockAt}", { clockAt: clockAt(minute) })}</span>
              {onPick && <input id="jump-slider" type="range" min={0} max={1439} step={1} value={chosen}
                aria-label={t("Tid att hoppa till, dag {index}", { index: day.index })} aria-valuetext={clockAt(chosen)}
                onChange={event => onPick(Number(event.target.value))}/>}
            </>}
          </section>
        );
      })}
    </div>
  );
}

/** Read the timetable for all days. Only Drift's current game day may receive a
 * jump, and only the explicit Hoppa button writes to the hub (H37). */
export function Klockkort({ admin, now, pkg, choices, elapsedMs = 0, stale, onClock, children }: Props) {
  const lost = stale || now.external_clock?.available === false;
  const realTime = clockText(now, lost ? 0 : elapsedMs);
  const minute = minuteOf(realTime) ?? 0;
  const [picked, setPicked] = useState<number | null>(null);
  const chosen = picked ?? minute;
  const time = clockAt(chosen);
  const own = admin && !now.external_clock;
  const canToggle = admin && (!now.external_clock || now.external_clock.can_control);
  const latest = admin ? Math.max(now.version, ...choices.filter(c => c.meet === now.meet_id).map(c => c.version)) : now.version;
  const week = useMemo(() => pkg ? trafficWeek(pkg, now.traffic_day, now.game_day) : [],
    [pkg, now.traffic_day, now.game_day]);
  const current = week.find(day => day.index === now.game_day);
  const [inspected, setInspected] = useState(now.game_day);
  const viewing = current && week.some(item => item.index === inspected) ? inspected : now.game_day;
  const liveDay = viewing === now.game_day;
  const preview = current && picked !== null ? runningAt(current, picked) : null;
  const last = now.jump;
  const running = now.clock.running && !lost;
  const dayCount = pkg?.meet.traffic_week?.days;
  const note = lost ? t("Kontakt saknas") : running ? t("Går") : t("Stoppad");

  return (
    <section className="kort klockkort" id="nu-clock" aria-label={t("Träffklocka")}>
      <div className="klockhuvud">
        <time className="nutid-stor" dateTime={realTime}>{realTime}</time>
        <div className="klocklage">
          <span className={running ? "gar" : "stoppad"}>{note} · ×{now.clock.speed}</span>
          <span className="liten">{now.external_clock ? "FastClock" : t("Drifts egen klocka")}</span>
        </div>
        <div className="klockdag">
          <span className="klockrubrik">{t("Trafikdag")}</span>
          <strong>{dayCount && dayCount >= now.game_day
            ? t("{title} · dag {game_day} av {days}", { title: title(now.traffic_day), game_day: now.game_day, days: dayCount })
            : t("{title} · dag {index}", { title: title(now.traffic_day), index: now.game_day })}</strong>
        </div>
        <div className="klockversion">
          <span className="klockrubrik">Version</span>
          <span className="kors">{t("v{version} körs", { version: now.version })}</span>
          {latest > now.version && <span className="nyversion">{t("v{latest} finns", { latest })}</span>}
        </div>
        {canToggle && <div id="clock-controls" className="rad">
          <button id="clock-toggle" type="button" onClick={() => onClock?.({ action: now.clock.running ? "stop" : "start", speed: null, time: null, game_day: null, jump: null })}>
            {now.clock.running ? t("Stoppa klockan") : t("Starta klockan")}
          </button>
          {own && <details className="klockfart">
            <summary>{t("Hastighet ×{speed}", { speed: now.clock.speed })}</summary>
            <Chips label={t("Hastighet")}>
              {SPEEDS.map(speed => <Chip key={speed} label={`${speed}×`} pressed={now.clock.speed === speed}
                onClick={() => onClock?.({ action: "speed", speed, time: null, game_day: null, jump: null })}/>)}
            </Chips>
          </details>}
        </div>}
        {children}
      </div>
      {(current || own) && <DayStrip days={current ? week : [{day:now.traffic_day,index:now.game_day,counts:[],moves:[]}]}
        current={now.game_day} minute={minute} chosen={chosen} onPick={own && liveDay ? setPicked : undefined}
        viewing={viewing} onView={setInspected}/>}
      {week.length > 1 && <div className={"valjdygn" + (week.length > 3 ? " manga" : "")}>
        <label>{t("Visa dygn")}
          <select value={viewing} onChange={event => setInspected(Number(event.target.value))}>
            {week.map(d => <option key={d.index} value={d.index}>{d.index} · {title(d.day)}{d.index === now.game_day ? t(" (nu)") : ""}</option>)}
          </select>
        </label>
      </div>}
      {!liveDay && <div className="tidsval">
        <p>{t("Du tittar på dag {viewing}. Aktuellt trafikdygn är dag {game_day}.", { viewing, game_day: now.game_day })}</p>
        <button type="button" onClick={() => setInspected(now.game_day)}>{t("Till dag {game_day}", { game_day: now.game_day })}</button>
      </div>}
      {own && liveDay && <div id="time-jump" className="tidsval">
        <div className="rad">
          <label htmlFor="jump-time">{t("Tidshopp")}</label>
          <input id="jump-time" type="time" step={60} aria-label={t("Tid att hoppa till")} value={time}
            onChange={e => { const m = minuteOf(e.target.value); if (m !== null) setPicked(m); }}/>
          <button id="jump" type="button" onClick={() => onClock?.({ action:"jump", time, speed:null, game_day:now.game_day, jump:null })}>
            {t("Hoppa till {time}", { time })}
          </button>
          {picked !== null && <button className="lank" type="button" onClick={() => setPicked(null)}>{t("Till nu")}</button>}
          <span className="liten">{jumpNote(now.clearances.length)}</span>
        </div>
        {preview && <p className="klockprov" role="status">{t("Enligt tidtabellen {time} · ", { time })}{preview.length ? t("På linjen ") + preview.join(", ") : t("Inga tåg på linjen")}</p>}
        {last && <div className="rad" id="jump-undo">
          <span>{jumpText(last)}</span>
          <button id="undo-jump" type="button" onClick={() => onClock?.({ action:"undo_jump", jump:last.seq, speed:null, time:null, game_day:null })}>
            {last.kind === "day" ? t("Ångra nya dagen") : t("Ångra hoppet")}
          </button>
        </div>}
      </div>}
    </section>
  );
}
