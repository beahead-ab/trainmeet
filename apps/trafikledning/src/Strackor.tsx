import { reminderMinutes, sectionLabel } from "@trainmeet/hubben";
import type { Clearance, Leg, Now, Package } from "./api";
import { placeName } from "./drift";
import { t } from "./i18n";

type Section = NonNullable<Package["sections"]>[number];
type Movement = Pick<Leg, "from_place" | "to_place" | "section">;

// Double track has two independent directions. A sensor covers the section, not one
// of its directions. Never indicate a free track on the strength of missing train data.
export function sectionRows(pkg: Package, now: Now) {
  const detected = new Set(now.detected?.map(item => item.section));
  const active = now.legs.filter(leg => leg.state === "requested" || leg.state === "cleared" || leg.state === "on_the_way");
  const open = now.clearances.filter(c => c.departed || c.status === "waiting" || c.status === "approved");
  const row = (section: Section, reverse: boolean) => {
    const from = reverse ? section.place_b : section.place_a;
    const to = reverse ? section.place_a : section.place_b;
    const matches = (item: Movement) => item.section === section.id &&
      (section.tracks !== "double" || (item.from_place === from && item.to_place === to));
    const legs = active.filter(matches);
    const cases = open.filter(matches);
    const used = new Set<string>();
    const events = legs.map(leg => {
      const match = cases.find(c => c.clearance_id === leg.clearance_id || c.call === leg.leg);
      if (match) used.add(match.clearance_id);
      return passage(now, leg, match);
    });
    for (const c of cases) if (!used.has(c.clearance_id)) events.push(passage(now, c, c));
    const parts = section.parts ?? [];
    const via = parts.slice(0,-1).map(part => placeName(now, part.to_place));
    return {section, from, to, events, via: reverse ? via.reverse() : via, detected: detected.has(section.id)};
  };
  return (pkg.sections ?? []).flatMap(section => section.tracks === "double" ? [row(section,false),row(section,true)] : [row(section,false)]);
}

function passage(now: Now, train: Leg | Clearance, c?: Clearance) {
  const leg = "leg" in train ? train : null;
  const state = leg?.state === "on_the_way" || c?.departed ? "on_the_way" :
    leg?.state === "cleared" || c?.status === "approved" ? "cleared" : "requested";
  const clear = t("klar");
  const label = { on_the_way: t("Belagd"), cleared: clear[0]!.toUpperCase() + clear.slice(1), requested: t("Väntar på svar") }[state];
  const from = placeName(now, train.from_place);
  const to = placeName(now, train.to_place);
  const details = state === "on_the_way"
    ? [t("till {place}", { place: to }), leg?.track ? t("spår {track}", { track: String(leg.track) }) : null, leg?.arrival]
    : [from + " → " + to, state === "requested" && c?.reminders ? "≥" + reminderMinutes(c.reminders) + " min" : null];
  return {state, label, number:train.train_number, note:details.filter(Boolean).join(" · ")};
}

export function Strackor({pkg, now}: {pkg: Package; now: Now}) {
  const rows = sectionRows(pkg,now);
  return (
    <table className="tabell" id="nu-strackor" aria-label={t("Sträckor just nu")}>
      <thead><tr><th>{t("Sträcka")}</th><th>{t("Klarering")}</th><th>{t("Tillstånd")}</th><th>{t("Vad händer")}</th></tr></thead>
      <tbody>
        {rows.map(({section, from, to, via, events, detected}) => {
          const label = sectionLabel(section);
          const two = section.tracks === "double";
          const mode = section.clearance_mode ?? pkg.meet.clearance_mode;
          return <tr key={JSON.stringify([section.id,from])}>
            <td>
              {label && <span className="strackkod">{label}</span>}
              <strong>{placeName(now,from)}{two ? " → " : " – "}{placeName(now,to)}</strong>
              <span className="liten block">{two ? t("Dubbelspår") : t("Enkelspår")}{via.length > 0 && " via " + via.join(", ")}</span>
            </td>
            <td>{mode === "direct" ? t("Direkt") : t("Begärd")}</td>
            <td>
              {section.closed && <span className="pill no_contact">{t("Stängd")}</span>}
              {detected && <span className="pill no_contact">{t("Belagd enligt detekteringen")}</span>}
              {events.map((event,i) => <div key={i}><span className={"pill " + event.state}>{event.label}</span></div>)}
              {!section.closed && !detected && !events.length && <span className="pill">{t("Fri")}</span>}
            </td>
            <td>{events.length ? events.map(({number,note},i) => <div key={i}><b>{number}</b> {note}</div>) : "–"}</td>
          </tr>;
        })}
      </tbody>
    </table>
  );
}
