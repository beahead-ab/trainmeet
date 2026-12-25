import { tr } from "./i18n";
import { useRef, useState } from "react";
import type { Package, Place } from "./data";

type Rules = NonNullable<Place["default_tracks"]>;
type Rule = Rules[number];
type Direction = NonNullable<Rule["towards"]> | "";

// Data keeps before/after values as text. Track names may contain commas,
// quotes or slashes. Treat a missing wildcard exactly like an explicit null.
export function defaultsText(rules?: Rules) {
  return JSON.stringify((rules ?? []).map(({ track, train_type, towards, ...other }) => ({
    track, train_type: train_type ?? null, towards: towards ?? null, ...other,
  })));
}

export function defaultsFrom(text: string | null): Rules {
  return text ? JSON.parse(text) as Rules : [];
}

export function trainTypes(pkg: Package) {
  return [...new Set((pkg.trains ?? []).flatMap(t => t.train_type ? [t.train_type] : []))]
    .sort((a, b) => a.localeCompare(b, "sv", { numeric: true }));
}

function ruleLabel(rule: Rule) {
  const direction = rule.towards === "left" ? tr("åt vänster") : rule.towards === "right" ? tr("åt höger") : tr("båda håll");
  return [tr("Spår {0}", rule.track), rule.train_type ?? tr("alla tågslag"), direction].join(" · ");
}

export function describeDefaults(value: string | null) {
  return defaultsFrom(value).map(ruleLabel).join(", ") || tr("Inga standardspår");
}

type Props = {
  place: Place;
  types: string[];
  rules: Rules;
  change?: (rules: Rules) => void;
};

/** PLAN-26. Rules belong to a place. The timetable stays as it was. */
export function StandardTracks({ place, types, rules, change }: Props) {
  const [track, setTrack] = useState("");
  const [type, setType] = useState("");
  const [direction, setDirection] = useState<Direction>("");
  const choice = useRef<HTMLSelectElement>(null);
  const next: Rule = { track, train_type: type || null, towards: direction || null };
  const duplicate = rules.some(r => r.track === track && (r.train_type ?? "") === type && (r.towards ?? "") === direction);
  const move = (i: number, by: number) => {
    const list = rules.slice();
    const [moved] = list.splice(i, 1);
    if (moved) {
      list.splice(i + by, 0, moved);
      change?.(list);
    }
  };
  const tracks = [...(place.tracks ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  return (
    <div className="standardval">
      {rules.length ? (
        <ol aria-label={tr("Standardspår i {0}", place.name)} aria-live="polite">
          {rules.map((r, i) => (
            <li key={defaultsText([r])}>
              <span>{ruleLabel(r)}</span>
              {change && (
                <div className="ordna">
                  <button type="button" aria-label={tr("Flytta upp {0}", ruleLabel(r))} disabled={i === 0} onClick={() => move(i, -1)}>{tr("Upp")}</button>
                  <button type="button" aria-label={tr("Flytta ned {0}", ruleLabel(r))} disabled={i + 1 === rules.length} onClick={() => move(i, 1)}>{tr("Ned")}</button>
                  <button type="button" aria-label={tr("Ta bort {0}", ruleLabel(r))} onClick={() => change(rules.filter((_, j) => j !== i))}>{tr("Ta bort")}</button>
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : <span className="liten">{tr("Inga valda.")}</span>}
      {change && tracks.length > 0 && (
        <details>
          <summary>{tr("Lägg till standardspår")}</summary>
          <p className="liten">{tr("Utan angivet spår väljer Drift det första lediga som passar. Ett tåg från vänster färdas åt höger.")}</p>
          <div className="regelval">
            <label>{tr("Spår")}
              <select ref={choice} value={track} onChange={e => setTrack(e.target.value)}>
                <option value="">{tr("Välj spår")}</option>
                {tracks.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            </label>
            <label>{tr("Tågslag")}
              <select value={type} onChange={e => setType(e.target.value)}>
                <option value="">{tr("Alla tågslag")}</option>
                {types.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label>{tr("Färdriktning")}
              <select value={direction} onChange={e => setDirection(e.target.value as Direction)}>
                <option value="">{tr("Båda håll")}</option>
                <option value="left">{tr("Åt vänster")}</option>
                <option value="right">{tr("Åt höger")}</option>
              </select>
            </label>
            {duplicate && <span className="liten" role="status">{tr("Valet finns redan i listan.")}</span>}
            <button type="button" disabled={!track || duplicate} onClick={() => {
              change([...rules, next]);
              setTrack("");
              choice.current?.focus();
            }}>{tr("Lägg till i listan")}</button>
          </div>
        </details>
      )}
    </div>
  );
}
