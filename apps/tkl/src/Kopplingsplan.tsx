// Koppla in uses the station's schematic geometry, including the owner's
// positioning. A colour here describes an address, never a cleared route.
import { useState, type KeyboardEvent } from "react";
import type { Panel, TrackPlan } from "./api";
import { KIND_TITLE, STATE_LABEL, type AddressState, type KopplaIn, type KopplaObject, type ObjectKind } from "./kopplain";
import { points, viewBox } from "./sparplan";
import { t } from "./i18n";

export type Selection = Partial<Record<ObjectKind, string>>;
type Pick = (kind: ObjectKind, name: string) => void;

type Props = {
  view: KopplaIn;
  plan: TrackPlan | null;
  failed?: boolean;
  filter: ObjectKind | null;
  chosen: Selection;
  onPick: Pick;
  onFilter: (kind: ObjectKind | null) => void;
};

const states: AddressState[] = ["grey", "yellow", "green", "without"];
const kinds: (ObjectKind | null)[] = [null, "track_circuit", "switch", "signal"];

export function Kopplingsplan({ view, plan, failed, filter, chosen, onFilter, onPick }: Props) {
  const [zoom, setZoom] = useState(false);
  const items = view.objects ?? [];
  const matching = plan && plan.model_revision && plan.model_revision === view.model_revision ? plan : null;
  const panel = matching?.panel;
  const shown = filter ? items.filter((o) => o.kind === filter) : items;
  return (
    <section className="kopplingsplan" aria-label={t("Kopplingslägen")}>
      <div className="koppla-filter">
        <div role="group" aria-label={t("Visa på spårplanen")}>
          {kinds.map((kind) => {
            const n = kind ? items.filter((o) => o.kind === kind).length : items.length;
            return (
              <button key={kind ?? "alla"} type="button" aria-pressed={kind === filter} disabled={!n} onClick={() => onFilter(kind)}>
                {kind ? KIND_TITLE[kind] : t("Alla")} <span>{n}</span>
              </button>
            );
          })}
        </div>
        {view.level_3.on && view.loconet.connected ? (
          <span className="liten">{t("På nivå 3 körs bara gröna objekt och Utan adress.")}</span>
        ) : null}
        {panel ? <button className="lank" type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ? t("Visa hela") : t("Förstora")}</button> : null}
      </div>
      {panel ? (
        <div className={zoom ? "koppla-bild stor" : "koppla-bild"} tabIndex={zoom ? 0 : undefined}>
          <Schematic panel={panel} circuits={matching.circuits ?? {}} items={items} filter={filter} chosen={chosen} onPick={onPick}
            reserved={view.question?.kind ?? view.learning?.kind} choices={view.question?.choices ?? []} />
          {view.question?.kind === "track_circuit" ? <span className="givarsvar">{t("Givare {address}", { address: view.question.address })}</span> : null}
        </div>
      ) : (
        <p className="tom">{view.model_revision && !matching && !failed ? t("Väntar på stationens spårplan.") : t("Spårplanen kan inte visas. Välj ett objekt i listan.")}</p>
      )}
      <div className="koppla-tecken">
        {states.map((state) => (
          <span key={state} data-lage={state}>
            {STATE_LABEL[state].split(" · ").at(-1)} <strong>{shown.filter((o) => o.state === state).length}</strong>
          </span>
        ))}
      </div>
    </section>
  );
}

type Drawing = {
  panel: Panel;
  circuits: Record<string, string[]>;
  items: KopplaObject[];
  reserved: ObjectKind | undefined;
  choices: string[];
  filter: ObjectKind | null;
  chosen: Selection;
  onPick: Pick;
};

function Schematic({ panel, circuits, items, filter, chosen, onPick, reserved, choices }: Drawing) {
  const box = viewBox(panel, "schematic", null);
  const [dx, dy] = panel.cell;
  const u = Math.min(dx, dy);
  const font = 0.67 * u;
  const x = (p: [number, number]) => p[0] * dx;
  const y = (p: [number, number]) => p[1] * dy;
  const labels = panel.labels ?? [];
  // Leave the full exit names in view, even at the edge of a hand-drawn panel.
  const left = Math.min(box.x, ...labels.map((l) => x(l.cell) - (l.anchor === "start" ? 0 : (l.text.length * 0.6 + 1) * font)));
  const right = Math.max(box.x + box.width, ...labels.map((l) => x(l.cell) + (l.anchor === "end" ? 0 : (l.text.length * 0.6 + 1) * font)));
  const byName = (kind: ObjectKind) => new Map(items.filter((o) => o.kind === kind).map((o) => [o.name, o]));
  const signals = byName("signal");
  const switches = byName("switch");
  const tracks = byName("track_circuit");
  const byPiece = new Map<string, KopplaObject>();
  for (const [name, pieces] of Object.entries(circuits)) {
    const track = tracks.get(name);
    if (track) for (const piece of pieces) byPiece.set(piece, track);
  }
  // Several pieces may belong to one circuit. They share a single tab stop,
  // accessible name, focus highlight and action.
  const grouped = new Map<KopplaObject | undefined, Panel["lines"]>();
  for (const line of panel.lines) {
    const track = byPiece.get(line.piece);
    const group = grouped.get(track);
    if (group) group.push(line);
    else grouped.set(track, [line]);
  }
  function marker(o?: KopplaObject) {
    if (!o || (filter && o.kind !== filter && o.kind !== reserved)) return { className: o ? "dampad" : "utan-objekt" };
    const title = o.kind === "switch" ? t("Växel ") : o.kind === "signal" ? "Signal " : "";
    const label = title + o.name + ", " + STATE_LABEL[o.state];
    if (o.kind === reserved && !choices.includes(o.name)) {
      return { role: "img", "aria-label": label, "data-lage": o.state, "data-fraga": chosen[o.kind] === o.name };
    }
    const pick = () => onPick(o.kind, o.name);
    return {
      role: "button",
      tabIndex: 0,
      "aria-label": label,
      "aria-pressed": chosen[o.kind] === o.name,
      "data-lage": o.state,
      onClick: pick,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          pick();
        }
      },
    };
  }
  return (
    <svg role="group" aria-label={t("Stationens spårplan")} viewBox={`${left} ${box.y} ${right - left} ${box.height}`}
      style={{ fontSize: font }} preserveAspectRatio="xMidYMid meet">
      {[...grouped].map(([track, lines]) => (
        <g key={track?.name ?? ""} {...marker(track)}>
          {lines.map((line) => {
            const path = points(line.cells, panel.cell);
            return (
              <g key={line.piece} data-piece={line.piece}>
                <polyline className="traff" points={path} strokeWidth={u * 0.9} />
                <polyline className="sparbit" points={path} strokeWidth={u * 0.25} />
              </g>
            );
          })}
        </g>
      ))}
      {(panel.tables ?? []).map((table) => <circle key={table.id} className="skiva" cx={x(table.cell)} cy={y(table.cell)} r={table.radius * dx} />)}
      {labels.map((label, i) => <text key={i} className={label.kind} x={x(label.cell)} y={y(label.cell)} textAnchor={label.anchor ?? "middle"}>{label.text}</text>)}
      {(panel.track_names ?? []).map((t) => <text key={t.name} className="sparnamn" x={x(t.cell)} y={y(t.cell)}>{t.name}</text>)}
      {[...(panel.switches ?? []), ...(panel.derailers ?? []).map((s) => ({ ...s, paths: [] }))].map((s) => {
        const partNames = [...new Set((s.paths ?? []).flatMap((p) => Object.keys(p.positions ?? {})))];
        const numbers = partNames.length ? partNames : [s.number];
        return numbers.map((number, i) => {
          const offset = (i - (numbers.length - 1) / 2) * u * 0.65;
          const control = switches.get(number);
          return (
            <g key={s.node + "/" + number} {...marker(control)}>
              <circle className="traff" cx={x(s.cell)} cy={y(s.cell) + offset} r={0.57 * u} />
              <circle className="vaxel" transform={`translate(${x(s.cell)},${y(s.cell) + offset}) scale(${u})`} r=".22" strokeWidth=".1" />
              <text x={x(s.label) + offset * 3} y={y(s.label)} textAnchor="middle">{number}</text>
            </g>
          );
        });
      })}
      {(panel.signals ?? []).map((s) => {
        const [tx, ty] = s.toward;
        const angle = Math.atan2(ty * dy, tx * dx) * 180 / Math.PI;
        return (
          <g key={s.name} {...marker(signals.get(s.name))}>
            <circle className="traff" cx={x(s.symbol)} cy={y(s.symbol)} r={0.58 * u} />
            <g transform={`translate(${x(s.symbol)},${y(s.symbol)}) rotate(${angle}) scale(${u})`}>
              {s.type === "fsi" ? <circle className="signalpunkt" r=".29" /> : <path className="signalpunkt" d="M .5 0 L -.36 .4 L -.36 -.4 Z" />}
            </g>
            <text x={x(s.label)} y={y(s.label)} textAnchor="middle">{s.name}</text>
          </g>
        );
      })}
    </svg>
  );
}
