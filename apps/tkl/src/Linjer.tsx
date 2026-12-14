import type { Outside, Snapshot } from "./api";
import { blocks, trackLabel } from "./niva0";
import type { Say } from "./texter";

/** A read-only summary per section. A clearance alone never means the train has left. */
export function Linjer({ snapshot, outside, say }: { snapshot: Snapshot; outside: Outside | null; say: Say }) {
  if (!snapshot.sections.length) return null;
  return (
    <ul className="stv-linjer" aria-label={say("sectionList")}>
      {blocks(snapshot, outside).map(({ section, neighbour, incoming, asked, cleared, clearedIn, free }) => {
        const exit = outside?.exits.find(e => e.id === section.exit);
        const arriving = snapshot.on_the_way.filter(t => t.section === section.section);
        const leaving = snapshot.have_left.filter(t => t.section === section.section);
        const moving = arriving.length + leaving.length > 0;
        const pending = [...incoming, ...asked];
        const granted = [...cleared, ...clearedIn];
        return (
          <li key={section.section}>
            <header>
              <strong>{neighbour?.name ?? section.other_code}</strong>
              <span className="liten">
                {section.tracks === "double" ? say("doubleLine") : say("singleLine")}
                {section.exit && ` · ${exit?.name || section.exit}`}
              </span>
            </header>
            <div>
              {arriving.map(t => <span className="pa-vag" key={t.call}>{say("lineComing", { n: t.train_number })}{t.planned_track ? " · " + say("track", { track: trackLabel(snapshot, outside, t.planned_track) }) : ""}</span>)}
              {leaving.map(t => <span className="pa-vag" key={t.call}>{say("lineLeft", { n: t.train_number })} {t.departed_at}</span>)}
              {!moving && (section.occupied || section.detected) && <span>{say("sectionOccupied")}</span>}
              {pending.map(c => <span key={c.clearance_id}>{say("lineAsked", { n: c.train_number })}</span>)}
              {granted.map(c => <span key={c.clearance_id}>{say("lineCleared", { n: c.train_number })}</span>)}
              {!moving && !section.detected && free && <span className="fri-linje">{say("sectionFree")}</span>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
