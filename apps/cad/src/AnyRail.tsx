import { downloadName } from "./display";
import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Import från AnyRail (#91, TKL16, ANYRAIL-01–22): AnyRail's own file or its XML export is read in
// CAD, and the file stays in CAD. The page shows the proposed modules on the drawing (approve each
// or all, and name them, AR1), the switches with the assumed ones yellow to confirm (AR3), the
// checks, the measures the file is read with (AR5, AR6: three shown, the rest under Fler mått), and
// the exports. Skapa modulerna makes the approved ones drafts in the library and an assembly that
// places them as in the drawing; Studio gets its track graph through Från CAD.
import { linkClick, type Navigate } from "@trainmeet/design";
import { useCallback, useEffect, useState } from "react";
import {
  api,
  type AnyRailCreated,
  type AnyRailImport,
  type AnyRailMeasures,
  type AnyRailModule,
  type AnyRailStats,
  type AnyRailSwitch,
  type CheckItem,
  type Scale,
  SCALES,
  type TrackGraph,
} from "./api";
import { count } from "./common";
import { pathOf, segsOf, Vandskiva } from "./Drawing";
import { anyrailPath, ANYRAIL_PATH, assemblyPath, modulePath, PATHS } from "./routes";

type Point = [number, number];
const same = (p: Point): Point => p;

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : tr("Något gick fel. Försök igen.");
}

const number = (n: number, decimals = 1) => n.toLocaleString(locale(), { maximumFractionDigits: decimals, useGrouping: false });

/** A measure as the page shows it: in cm or mm, as the specification gives it (AR5, AR6). */
type MeasureKey = "track_width" | "join_distance" | "lateral" | "crossing_node" | "crossing_angle" | "backward_length" | "tight_radius";
type Measure = { key: MeasureKey; label: string; what: string; unit: "cm" | "mm" | "°"; more: boolean };

const valueOf = (measures: AnyRailMeasures, key: MeasureKey): number => Number(measures[key] ?? 0);

export const MEASURES: Measure[] = [
  { key: "track_width", get label() { return tr("Spårets bredd"); }, get what() { return tr("Linjer med den här bredden läses som spår. Tunna linjer tolkas inte."); }, unit: "cm", more: false },
  { key: "join_distance", get label() { return tr("Skarvar sammanfogas inom"); }, get what() { return tr("Två spårändar närmare varandra än så blir en skarv, om de är motriktade."); }, unit: "cm", more: false },
  { key: "lateral", get label() { return tr("Största sidledsfel i en skarv"); }, get what() { return tr("Ligger ändarna mer i sidled än så sammanfogas de inte."); }, unit: "mm", more: false },
  { key: "crossing_node", get label() { return tr("Korsning: minsta avstånd från en nod"); }, get what() { return tr("Spår som korsar varandra närmare en nod än så blir ingen korsning."); }, unit: "cm", more: true },
  { key: "crossing_angle", get label() { return tr("Korsning: flaggas under vinkeln"); }, get what() { return tr("En flackare korsning flaggas som troligt ritfel."); }, unit: "°", more: true },
  { key: "backward_length", get label() { return tr("Bakåtbit: tas bort under"); }, get what() { return tr("Kortare bakåtbitar tas bort."); }, unit: "cm", more: true },
  { key: "tight_radius", get label() { return tr("Flexbåge: ritas om under radien"); }, get what() { return tr("En snävare flexbåge ritas om som en jämn kurva."); }, unit: "mm", more: true },
];

/** The measure in the unit shown, from CAD's mm. */
export function shown(measure: Measure, mm: number | undefined): string {
  const value = mm ?? 0;
  return number(measure.unit === "cm" ? value / 10 : value, 2);
}

/** CAD's mm from the unit shown; null when it is no number. */
export function stored(measure: Measure, text: string): number | null {
  const value = Number(text.replace(",", ".").trim());
  if (!Number.isFinite(value) || text.trim() === "") return null;
  return measure.unit === "cm" ? value * 10 : value;
}

const KIND_TITLES: Record<string, string> = {
  get switch_assumed() { return tr("Antagna växlar"); },
  get switch_joint() { return tr("Växlar över en modulskarv"); },
  get oblique_joint() { return tr("Sneda skarvar"); },
  get drawing_fix() { return tr("Överlapp, glapp och bakåtbitar"); },
  get kink() { return tr("Knyckar"); },
  get tight_radius() { return tr("Snäva radier"); },
  get crossing_doubt() { return tr("Korsningar att kontrollera"); },
  get loose_part() { return tr("Lösa delar"); },
  get removed() { return tr("Borttagna öglor, broar och väggar"); },
};

export function grouped(checks: CheckItem[]): [string, CheckItem[]][] {
  const found = new Map<string, CheckItem[]>();
  for (const c of checks) {
    const key = c.kind ?? "other";
    found.set(key, [...(found.get(key) ?? []), c]);
  }
  return Object.keys(KIND_TITLES)
    .filter((k) => found.has(k))
    .map((k): [string, CheckItem[]] => [KIND_TITLES[k] ?? k, found.get(k) ?? []]);
}

function sideText(sw: AnyRailSwitch): string {
  return sw.side === "y" ? "Y" : sw.side === "left" ? tr("vänster") : tr("höger");
}

// --- The drawing ---------------------------------------------------------------------------

function area(found: AnyRailImport): { x: number; y: number; w: number; h: number } {
  const points: Point[] = [
    ...(found.modules ?? []).flatMap((m) => m.outline as Point[]),
    ...(found.graph?.nodes ?? []).map((n) => n.at as Point),
  ];
  if (!points.length) return { x: 0, y: 0, w: found.area[0] || 1000, h: found.area[1] || 1000 };
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const pad = 80;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) - x + pad, h: Math.max(...ys) - y + pad };
}

export function AnyRailDrawing({ found, chosen, confirmed }: { found: AnyRailImport; chosen: Set<string>; confirmed: Set<string> }) {
  const box = area(found);
  const unit = Math.max(box.w, box.h) / 400;
  const nodes = new Map((found.graph?.nodes ?? []).map((n) => [n.id, n.at as Point]));
  return (
    <svg className="cad-ritning cad-anyrail-bild" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label={tr("Ritningen ur AnyRail med modulerna")} preserveAspectRatio="xMidYMid meet">
      {(found.drawing ?? []).map((line, i) => (
        <path key={`r${i}`} className="cad-anyrail-linje" d={line.map((p, k) => `${k ? "L" : "M"}${p[0]} ${p[1]}`).join("")} strokeWidth={unit * 0.4} />
      ))}
      {(found.modules ?? []).map((m) => (
        <path
          key={m.key}
          className={`cad-skiva${chosen.has(m.key) ? "" : " osedd"}`}
          d={(m.outline as Point[]).map((p, k) => `${k ? "L" : "M"}${p[0]} ${p[1]}`).join("") + "Z"}
          strokeWidth={unit * 0.6}
          data-modul={m.key}
        />
      ))}
      {(found.left_out ?? []).map((line, i) => (
        <path key={`u${i}`} className="cad-anyrail-utanfor" d={line.map((p, k) => `${k ? "L" : "M"}${p[0]} ${p[1]}`).join("")} strokeWidth={unit * 0.8} />
      ))}
      {segsOf(found.graph as unknown as TrackGraph).map((seg, i) => (
        <path key={`s${i}`} className="cad-spar" d={pathOf(seg, same)} strokeWidth={unit * 1.1} />
      ))}
      {(found.graph?.nodes ?? [])
        .filter((n) => n.type === "turntable" && n.diameter)
        .map((n) => (
          <Vandskiva key={n.id} id={n.id} at={n.at as Point} radius={(n.diameter ?? 0) / 2} unit={unit} />
        ))}
      {(found.modules ?? []).map((m) => {
        const outline = m.outline as Point[];
        const c: Point = [outline.reduce((s, p) => s + p[0], 0) / outline.length, outline.reduce((s, p) => s + p[1], 0) / outline.length];
        return (
          <text key={`t${m.key}`} x={c[0]} y={c[1]} fontSize={unit * 7} textAnchor="middle" className="cad-anl-nummer">
            {m.number}
          </text>
        );
      })}
      {(found.switches ?? []).map((sw) => {
        const yellow = sw.assumed && !(sw.confirm && confirmed.has(sw.confirm));
        return (
          <circle
            key={`v${sw.number}`}
            className={`cad-anyrail-vaxel${yellow ? " antagen" : ""}`}
            cx={sw.at[0]}
            cy={sw.at[1]}
            r={unit * (sw.assumed ? 3.2 : 2)}
            data-vaxel={sw.number}
          />
        );
      })}
      {(found.graph?.nodes ?? [])
        .filter((n) => n.type === "crossing")
        .map((n) => {
          const at = nodes.get(n.id) ?? [0, 0];
          return <rect key={n.id} className="cad-anyrail-korsning" x={at[0] - unit * 2} y={at[1] - unit * 2} width={unit * 4} height={unit * 4} />;
        })}
    </svg>
  );
}

// --- The view ------------------------------------------------------------------------------

export type AnyRailViewProps = {
  found: AnyRailImport;
  chosen: Set<string>;
  names: Record<string, string>;
  confirmed: Set<string>;
  busy?: boolean;
  error?: string | null;
  created?: AnyRailCreated | null;
  navigate?: Navigate;
  onChoose?: (key: string, on: boolean) => void;
  onChooseAll?: () => void;
  onName?: (key: string, name: string) => void;
  onConfirm?: (key: string, on: boolean) => void;
  onMeasures?: (scale: Scale, measures: AnyRailMeasures) => void;
  onCreate?: () => void;
};

/** Vad som ändras: the file read with the defaults beside the reading with these measures. */
const compared = (): [string, (stats: AnyRailStats) => number][] => [
  [tr("Moduler"), (stats) => stats.modules],
  [tr("Växlar"), (stats) => stats.switches],
  [tr("Korsningar"), (stats) => stats.crossings],
  [tr("Antagna växlar"), (stats) => stats.assumed],
  [tr("Växlar över en skarv"), (stats) => stats.switches_over_joint],
];

/** Måtten för filen (AR5, AR6, bild anyrail-matt): each measure with what it does and its
 * default. What is typed is marked at once; the file is read again on Tolka om filen. */
function MeasuresForm({ found, busy, onMeasures }: { found: AnyRailImport; busy?: boolean; onMeasures?: AnyRailViewProps["onMeasures"] }) {
  const defaults = found.defaults ?? found.measures;
  const presets = Object.fromEntries(MEASURES.map((m) => [m.key, shown(m, valueOf(defaults, m.key))])) as Record<MeasureKey, string>;
  const [typed, setTyped] = useState(() => Object.fromEntries(MEASURES.map((m) => [m.key, shown(m, valueOf(found.measures, m.key))])) as Record<MeasureKey, string>);
  const [scale, setScale] = useState<Scale>(found.scale);
  const isChanged = (m: Measure) => stored(m, typed[m.key]) !== valueOf(defaults, m.key);
  const changed = MEASURES.filter(isChanged);
  const wrong = MEASURES.some((m) => stored(m, typed[m.key]) === null);
  const read = MEASURES.filter((m) => valueOf(found.measures, m.key) !== valueOf(defaults, m.key));
  const send = (texts: Record<MeasureKey, string>) => {
    const next: Record<string, unknown> = { ...found.measures };
    for (const m of MEASURES) next[m.key] = stored(m, texts[m.key]);
    onMeasures?.(scale, next as unknown as AnyRailMeasures);
  };
  const row = (m: Measure) => (
    <div key={m.key} className={`cad-anyrail-rad${isChanged(m) ? " andrad" : ""}`}>
      <div>
        <label htmlFor={`matt-${m.key}`}>{m.label}</label> {isChanged(m) ? <span className="cad-tagg gul">{tr("Ändrat")}</span> : null}
        <p className="cad-dampad" id={`vad-${m.key}`}>
          {m.what}
        </p>
      </div>
      <span className="cad-anyrail-varde">
        <input
          id={`matt-${m.key}`}
          aria-describedby={`vad-${m.key}`}
          inputMode="decimal"
          name={m.key}
          value={typed[m.key]}
          onChange={(event) => {
            const text = event.currentTarget.value;
            setTyped((before) => ({ ...before, [m.key]: text }));
          }}
        />
        <span>{m.unit}</span>
        <span className="cad-dampad">
          {tr("Förval")} {presets[m.key]} {m.unit}
        </span>
        {isChanged(m) ? (
          <button
            type="button"
            className="cad-lank"
            aria-label={tr("Återställ {0} till förvalet {1} {2}", m.label, presets[m.key], m.unit)}
            onClick={() => setTyped((before) => ({ ...before, [m.key]: presets[m.key] }))}
          >
            {tr("Återställ")}
          </button>
        ) : null}
      </span>
    </div>
  );
  const compare = found.default_stats;
  return (
    <div className={`cad-anyrail-tolkning${compare ? " jamford" : ""}`}>
      <form
        className="cad-kort cad-anyrail-matt"
        aria-labelledby="matt-rubrik"
        onSubmit={(event) => {
          event.preventDefault();
          if (!wrong) send(typed);
        }}
      >
        <h2 id="matt-rubrik">{tr("Så tolkas filen")}</h2>
        <p className="cad-dampad">
          {tr("Ändra måtten bara när filen tolkas fel. Samma fil med samma mått ger alltid samma resultat; samplingen var 10:e mm är fast.")}
        </p>
        <div className="cad-anyrail-rad">
          <label htmlFor="matt-skala">{tr("Skala")}</label>
          <span className="cad-anyrail-varde">
            <select id="matt-skala" name="skala" value={scale} onChange={(event) => setScale(event.currentTarget.value as Scale)}>
              {SCALES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </span>
        </div>
        {MEASURES.filter((m) => !m.more).map(row)}
        <details className="cad-anyrail-fler">
          <summary>
            {tr("Fler mått")} <span className="cad-dampad">{tr("korsningar, bakåtbitar och snäva radier")}</span>
          </summary>
          {MEASURES.filter((m) => m.more).map(row)}
        </details>
        <p className="cad-dampad">
          {read.length ? tr("Filen är läst med ändrade mått: {0}.", read.map((m) => m.label.toLowerCase()).join(", ")) : tr("Filen är läst med förvalen.")}
        </p>
        {wrong ? (
          <p className="cad-fel" role="alert">
            {tr("Skriv ett tal i varje mått.")}
          </p>
        ) : null}
        <div className="cad-knapprad">
          <button type="submit" className="tm-knapp primar" disabled={busy || wrong}>
            {tr("Tolka om filen")}
          </button>
          {changed.length ? (
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => (read.length ? send(presets) : setTyped(presets))}>
              {tr("Återställ förvalen")}
            </button>
          ) : null}
        </div>
      </form>
      {compare ? (
        <div className="cad-kort">
          <h2>{tr("Vad som ändras")}</h2>
          <p className="cad-dampad">{tr("Tolkningen med förvalen mot tolkningen med dina mått. Titta här innan du går vidare till kontrollerna.")}</p>
          <table className="cad-tabell cad-anyrail-jamfor">
            <thead>
              <tr>
                <th>
                  <span className="cad-dold">{tr("Det som tolkas")}</span>
                </th>
                <th>{tr("Förvalen")}</th>
                <th>{tr("Dina mått")}</th>
              </tr>
            </thead>
            <tbody>
              {compared().map(([label, of]) => (
                <tr key={label} className={of(compare) === of(found.stats) ? undefined : "andrad"}>
                  <th scope="row">{label}</th>
                  <td>{of(compare)}</td>
                  <td>{of(found.stats)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export function AnyRailView(props: AnyRailViewProps) {
  const { found, chosen, names, confirmed, navigate } = props;
  const stats = found.stats;
  const modules = found.modules ?? [];
  const switches = found.switches ?? [];
  const assumed = switches.filter((s) => s.assumed);
  const open = assumed.filter((s) => !(s.confirm && confirmed.has(s.confirm)));
  return (
    <section className="cad-sida cad-anyrail" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
        <a href={PATHS.library} onClick={linkClick(navigate, PATHS.library)}>
          {tr("Moduler")}
        </a>{" "}
        ›{" "}
        <a href={PATHS.new} onClick={linkClick(navigate, PATHS.new)}>
          {tr("Ny modul")}
        </a>{" "}
        › <span aria-current="page">AnyRail</span>
      </nav>
      <div className="cad-rubrikrad">
        <div>
          <h1 id="rubrik">{tr("Import från AnyRail")}</h1>
          <p className="cad-ingress">
            {found.name} · {found.format === "any" ? tr("AnyRails egen fil") : tr("XML-export")} {tr("· skala")} {found.scale}
            {found.library ? tr(" · spårbibliotek {0}", found.library) : ""}{tr(". Filen stannar i TrainMeet CAD. Allt nedan är förslag tills du godkänner.")}
          </p>
        </div>
      </div>
      {props.error ? (
        <p className="cad-fel" role="alert">
          {props.error}
        </p>
      ) : null}
      <p className="cad-anyrail-sammanfattning">
        {stats.parts} {tr("delar ·")} {count(modules.length, tr("modul"), tr("moduler"))} · {count(stats.switches, tr("växel"), tr("växlar"))}{tr(", varav")}{" "}
        {count(stats.assumed, tr("antagen"), tr("antagna"))} · {count(stats.crossings, tr("korsning"), tr("korsningar"))} ·{" "}
        {stats.station_tracks} {tr("stationsspår")}
      </p>

      <div className="cad-kort">
        <AnyRailDrawing found={found} chosen={chosen} confirmed={confirmed} />
      </div>

      <MeasuresForm key={found.revision} found={found} busy={props.busy} onMeasures={props.onMeasures} />

      <div className="cad-kort" aria-labelledby="moduler-rubrik">
        <div className="cad-rubrikrad">
          <h2 id="moduler-rubrik">{tr("Modulerna")}</h2>
          <span className="cad-fyll" />
          <button type="button" className="tm-knapp" onClick={props.onChooseAll}>
            {tr("Godkänn alla")}
          </button>
        </div>
        <p className="cad-dampad">{tr("Modulerna är byggda ur ritningens tunna linjer och kontrollerade mot standardmåtten. Godkänn dem som stämmer och döp om dem om du vill.")}</p>
        <ul className="cad-anyrail-moduler">
          {modules.map((m: AnyRailModule) => (
            <li key={m.key} data-modul={m.key}>
              <label className="cad-anyrail-val">
                <input type="checkbox" checked={chosen.has(m.key)} onChange={(e) => props.onChoose?.(m.key, e.currentTarget.checked)} />
                <span>{tr("Godkänn")}</span>
              </label>
              <input
                className="cad-anyrail-namn"
                aria-label={tr("Namn på modul {0}", m.number)}
                value={names[m.key] ?? m.name}
                onChange={(e) => props.onName?.(m.key, e.currentTarget.value)}
              />
              <span className="tm-mono">
                {number(m.shape.length, 0)} × {number(m.shape.width, 0)}
              </span>
              {m.standard ? <span className="cad-tagg gron">Standard {m.standard}</span> : <span className="cad-tagg gul">{tr("Inte standardmått")}</span>}
              <span className="cad-dampad">
                {count(m.switches, tr("växel"), tr("växlar"))}
                {m.assumed ? `, ${count(m.assumed, tr("antagen"), tr("antagna"))}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="cad-kort" aria-labelledby="vaxlar-rubrik">
        <h2 id="vaxlar-rubrik">{tr("Växlarna")}</h2>
        {assumed.length ? (
          <p>
            {open.length ? `${count(open.length, tr("antagen växel står gul"), tr("antagna växlar står gula"))}.` : tr("Alla antagna växlar är bekräftade.")} {tr("En antagen växel är där ett flexspår delar sig utan växel i AnyRail; den måste bekräftas innan modulen kan godkännas.")}
          </p>
        ) : (
          <p className="cad-dampad">{tr("Inga antagna växlar.")}</p>
        )}
        <ul className="cad-kollista">
          {assumed.map((sw) => {
            const done = Boolean(sw.confirm && confirmed.has(sw.confirm));
            const module = modules.find((m) => m.key === sw.module);
            return (
              <li key={sw.number} className={done ? "" : "antagen"} data-vaxel={sw.number}>
                <h3>
                  {tr("Växel")} {sw.number}
                  {module ? tr(" · modul {0}", module.number) : ""} {done ? tr("· bekräftad") : tr("är antagen")}
                </h3>
                <p>
                  {sideText(sw)}
                  {sw.radius ? `, R ${number(sw.radius, 0)} mm` : ""}{tr(", vid x")} {number(sw.at[0], 0)} mm
                </p>
                <label className="cad-anyrail-val">
                  <input type="checkbox" checked={done} disabled={!sw.confirm} onChange={(e) => sw.confirm && props.onConfirm?.(sw.confirm, e.currentTarget.checked)} />
                  <span>{tr("Bekräfta växel")} {sw.number}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <details>
          <summary>{tr("Växellistan,")} {switches.length} {tr("växlar från väster")}</summary>
          <table className="cad-tabell">
            <thead>
              <tr>
                <th>{tr("Nr")}</th>
                <th>AnyRail</th>
                <th>{tr("Typ")}</th>
                <th>{tr("Radie")}</th>
                <th>{tr("Modul")}</th>
                <th>{tr("Antagen")}</th>
              </tr>
            </thead>
            <tbody>
              {switches.map((sw) => (
                <tr key={sw.number}>
                  <td>{sw.number}</td>
                  <td>{sw.anyrail ?? "–"}</td>
                  <td>{sideText(sw)}</td>
                  <td>{sw.radius ? `${number(sw.radius, 0)} mm` : "–"}</td>
                  <td>{modules.find((m) => m.key === sw.module)?.number ?? "–"}</td>
                  <td>{sw.assumed ? tr("ja") : tr("nej")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>

      <div className="cad-kort" aria-labelledby="kontroller-rubrik">
        <h2 id="kontroller-rubrik">{tr("Kontrollerna")}</h2>
        <p className="cad-dampad">
          {tr("Knyckar högst")} {stats.max_kink != null ? number(stats.max_kink, 1) : "–"}{tr("° · minsta radie")} {stats.min_radius != null ? number(stats.min_radius, 0) : "–"} mm ·{" "}
          {stats.backward_removed} {tr("bakåtbitar borttagna ·")} {stats.gaps} {tr("glapp och")} {stats.overlaps} {tr("överlapp sammanfogade ·")}{" "}
          {stats.doubled_removed ? tr("{0} dubbelritade spår borttagna · ", stats.doubled_removed) : ""}
          {stats.loose} {tr("lösa delar")}
        </p>
        {grouped(found.checks ?? []).map(([title, items]) => (
          <details key={title} className="cad-anyrail-kontroll" open={title === tr("Antagna växlar")}>
            <summary>
              {title} ({items.length})
            </summary>
            <ul>
              {items.map((c) => (
                <li key={c.key}>
                  <b>{c.title}</b> {c.text}
                  {c.assumed ? <span className="cad-tagg gul">{tr("Ska bekräftas")}</span> : null}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>

      <div className="cad-kort" aria-labelledby="export-rubrik">
        <h2 id="export-rubrik">{tr("Exportera")}</h2>
        <ul className="cad-anyrail-filer">
          {(found.files ?? []).map((f) => (
            <li key={f.url}>
              <a href={f.url} download={f.file}>
                {downloadName(f.name)}
              </a>
            </li>
          ))}
        </ul>
      </div>

      <div className="cad-kort cad-anyrail-skapa">
        {props.created ? (
          <>
            <h2>{tr("Modulerna är skapade")}</h2>
            <p>
              {props.created.modules.length} {tr("moduler ligger som utkast i ditt modulbibliotek, och anläggningen")}{" "}
              <a href={assemblyPath(props.created.assembly)} onClick={linkClick(navigate, assemblyPath(props.created.assembly))}>
                {props.created.assembly_name}
              </a>{" "}
              {tr("lägger dem som i ritningen. Godkänn modulerna, så kan anläggningen gå till TKL Studio under Från CAD.")}
            </p>
            <ul>
              {props.created.modules.map((m) => (
                <li key={m.id}>
                  <a href={modulePath(m.id)} onClick={linkClick(navigate, modulePath(m.id))}>
                    {m.number} {m.name}
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p>
              {chosen.size} {tr("av")} {modules.length} {tr("moduler godkända.")}{" "}
              {open.length
                ? tr("{0}: moduler med antagna växlar kan inte godkännas i biblioteket förrän du bekräftat dem.", count(open.length, tr("antagen växel är inte bekräftad"), tr("antagna växlar är inte bekräftade")))
                : ""}
            </p>
            <div className="cad-knapprad">
              <button type="button" className="tm-knapp primar" disabled={props.busy || chosen.size === 0} onClick={props.onCreate}>
                {tr("Skapa modulerna")}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

// --- The upload and the page ---------------------------------------------------------------

export function AnyRailUpload({ navigate, busy, error, onFile }: { navigate?: Navigate; busy?: boolean; error?: string | null; onFile?: (file: File) => void }) {
  return (
    <section className="cad-sida cad-anyrail" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
        <a href={PATHS.new} onClick={linkClick(navigate, PATHS.new)}>
          {tr("Ny modul")}
        </a>{" "}
        › <span aria-current="page">AnyRail</span>
      </nav>
      <h1 id="rubrik">{tr("Import från AnyRail")}</h1>
      <p className="cad-ingress">
        {tr("Ladda upp AnyRails egen fil (.any) eller exporten som XML (Arkiv, Exportera). TrainMeet CAD bygger modulerna ur ritningens tunna linjer, läser spåren och växlarna, och visar vad som behöver kontrolleras. Filen stannar i CAD; TKL Studio får spårgrafen.")}
      </p>
      {error ? (
        <p className="cad-fel" role="alert">
          {error}
        </p>
      ) : null}
      <label className="cad-kort cad-anyrail-fil">
        <span>{tr("AnyRail-fil")}</span>
        <input
          type="file"
          name="fil"
          accept=".any,.xml,.zip,application/xml,text/xml,application/zip"
          disabled={busy}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file && onFile) onFile(file);
          }}
        />
        <span className="cad-dampad">{busy ? tr("Läser filen …") : tr("Högst 20 MB. Gratis.")}</span>
      </label>
    </section>
  );
}

export function AnyRailPage({ id, navigate }: { id?: string; navigate?: Navigate }) {
  const [found, setFound] = useState<AnyRailImport | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<AnyRailCreated | null>(null);

  const take = useCallback((next: AnyRailImport) => {
    setFound(next);
    setChosen(new Set((next.modules ?? []).map((m) => m.key)));
    setCreated(next.created ?? null);
    // A new reading can assign a familiar local switch id to a different turnout.
    setConfirmed(new Set());
  }, []);

  useEffect(() => {
    if (!id) return;
    api.anyrailRead(id).then(take, (failure: unknown) => setError(message(failure)));
  }, [id, take]);

  if (!id) {
    const upload = (file: File) => {
      setBusy(true);
      setError(null);
      api.anyrailUpload(file, { name: file.name, scale: null, measures: null }).then(
        (made) => {
          setBusy(false);
          if (navigate) navigate(anyrailPath(made.id));
          else window.location.assign(anyrailPath(made.id));
        },
        (failure: unknown) => {
          setBusy(false);
          setError(message(failure));
        },
      );
    };
    return <AnyRailUpload navigate={navigate} busy={busy} error={error} onFile={upload} />;
  }
  if (!found) {
    return error ? (
      <section className="cad-sida">
        <p className="cad-fel" role="alert">
          {error}
        </p>
        <a href={ANYRAIL_PATH} onClick={linkClick(navigate, ANYRAIL_PATH)}>
          {tr("Ladda upp en annan fil")}
        </a>
      </section>
    ) : (
      <p className="cad-sida">{tr("Läser filen …")}</p>
    );
  }
  const run = (work: Promise<void>) => {
    setBusy(true);
    setError(null);
    work.then(
      () => setBusy(false),
      (failure: unknown) => {
        setBusy(false);
        setError(message(failure));
      },
    );
  };
  return (
    <AnyRailView
      found={found}
      chosen={chosen}
      names={names}
      confirmed={confirmed}
      busy={busy}
      error={error}
      created={created}
      navigate={navigate}
      onChoose={(key, on) => setChosen((before) => (on ? new Set([...before, key]) : new Set([...before].filter((k) => k !== key))))}
      onChooseAll={() => setChosen(new Set((found.modules ?? []).map((m) => m.key)))}
      onName={(key, name) => setNames((before) => ({ ...before, [key]: name }))}
      onConfirm={(key, on) => setConfirmed((before) => (on ? new Set([...before, key]) : new Set([...before].filter((k) => k !== key))))}
      onMeasures={(scale, measures) => run(api.anyrailSettings(found.id, { base: found.revision, scale, measures }).then(take))}
      onCreate={() =>
        run(
          api
            .anyrailCreate(found.id, {
              base: found.revision,
              modules: (found.modules ?? [])
                .filter((m) => chosen.has(m.key))
                .map((m) => ({ key: m.key, name: (names[m.key] ?? m.name).trim() || m.name })),
              confirmed: [...confirmed],
              assembly: null,
            })
            .then(setCreated),
        )
      }
    />
  );
}
