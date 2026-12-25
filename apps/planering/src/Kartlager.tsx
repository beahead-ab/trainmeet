import { tr } from "./i18n";
import type { Draft, TrackPicture } from "./api";
import type { Package } from "./data";

type Points = NonNullable<TrackPicture["points"]>;
export type Layer = {
  kind: "cad" | "picture";
  name: string;
  title: string;
  positions: Points;
  picture: TrackPicture | null;
  labels?: Map<string, string>;
};
export type Mode = "sections" | "behind" | "only";
export type View = { key: string; source: Layer["kind"]; mode: Mode };

// In a draft based on station lists the import has already resolved ambiguous
// names. A JSON plan has its own coordinate system. In that case the only safe
// match to a picture is a unique station signature on both sides.
function matchedPoints(pkg: Package, picture: TrackPicture): Points {
  const byCode = new Map<string, string[]>();
  for (const code of Object.keys(picture.points ?? {})) {
    const key = code.toLowerCase();
    byCode.set(key, [...(byCode.get(key) ?? []), code]);
  }
  const counts = new Map<string, number>();
  for (const place of pkg.places) {
    const key = place.code.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const positions: Points = Object.create(null);
  for (const place of pkg.places) {
    const key = place.code.toLowerCase(), codes = byCode.get(key);
    const code = codes?.length === 1 ? codes[0] : undefined;
    const spot = code && picture.points?.[code];
    if (spot && counts.get(key) === 1) positions[place.id] = spot;
  }
  return positions;
}

// Both layers are read-only. Never use the CAD positions to put a station
// on the imported picture, or transfer the picture's coordinates to CAD.
export function layers(draft: Draft, pkg: Package, cadMap: boolean, picture: TrackPicture | null): Layer[] {
  const result: Layer[] = [];
  const cad = draft.assembly;
  if (cad) {
    const places = cad.places ?? [];
    const xs = places.map(p => p.at.x), ys = places.map(p => p.at.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    const span = Math.max(Math.max(...xs) - left, Math.max(...ys) - top);
    const scale = span > 0 ? 220 / span : 1;
    const points: Points = Object.fromEntries(places.map(p => [
      p.id, { x: (p.at.x - left) * scale, y: (p.at.y - top) * scale },
    ]));
    const mapped = Object.entries(draft.cad_places ?? {});
    // Older hubs can supply an approved layout without the underlying map of IDs.
    const positions: Points = !mapped.length && cadMap ? pkg.display?.reference_layout ?? {} : Object.create(null);
    for (const [place, id] of mapped) {
      if (Object.hasOwn(points, id)) positions[place] = points[id]!;
    }
    result.push({
      kind: "cad", name: "CAD", title: cad.name, positions,
      labels: new Map(places.map(p => [p.id, p.name])),
      picture: places.length ? {
        source: cad.source, page: 1, points, photo: null,
        links: (cad.links ?? []).map(l => ({ a: l.a, b: l.b, double: l.tracks > 1 })),
      } : null,
    });
  }
  if (picture && (picture.photo || Object.keys(picture.points ?? {}).length)) {
    const fromJson = draft.sources?.some(source => source.kind === "planning_json");
    const resolved = cadMap ? draft.source_layout : pkg.display?.reference_layout;
    const name = draft.sources?.find(source => source.id === picture.source)?.filename ?? tr("Banbild");
    result.push({
      kind: "picture", name: tr("Inläst banbild"), title: name + tr(" · sida ") + picture.page, picture,
      positions: !fromJson && resolved ? resolved : matchedPoints(pkg, picture),
    });
  }
  return result;
}

export function LayerControls({ options, selected, mode, canOverlay, choose }: {
  options: Layer[];
  selected?: Layer;
  mode: Mode;
  canOverlay: boolean;
  choose: (mode: Mode, source?: Layer["kind"]) => void;
}) {
  return (
    <div className="kartlager">
      {options.length > 1 && (
        <label>{tr("Underlag")}
          <select value={selected?.kind} onChange={event => {
            const next = options.find(layer => layer.kind === event.target.value);
            if (next) choose(mode === "only" ? "only" : "behind", next.kind);
          }}>
            {options.map(layer => <option key={layer.kind} value={layer.kind}>{layer.name}</option>)}
          </select>
        </label>
      )}
      <div role="group" aria-label={tr("Kartläge")}>
        <button type="button" aria-pressed={mode === "sections"} onClick={() => choose("sections")}>{tr("Sträckor")}</button>
        <button type="button" aria-pressed={mode === "behind"} disabled={!canOverlay}
          onClick={() => choose("behind")}>{tr("Banbild bakom")}</button>
        <button type="button" aria-pressed={mode === "only"} disabled={!selected?.picture}
          onClick={() => choose("only")}>{tr("Bara banbilden")}</button>
      </div>
    </div>
  );
}

// The imported geometry, without any planned section, even when only
// some of the signatures could be matched to places in this draft.
export function SourceDrawing({ layer, photo, onError, large, highlight }: {
  highlight?: string;
  layer: Layer;
  photo?: string;
  onError?: () => void;
  large?: "fit" | "zoom";
}) {
  const image = layer.picture;
  if (!image) return null;
  const entries = Object.entries(image.points ?? {});
  const points = new Map(entries);
  const spot = highlight ? points.get(highlight) : undefined;
  const xs = entries.map(([, p]) => p.x), ys = entries.map(([, p]) => p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const factor = 3;
  const scanned = image.photo && photo;
  const width = image.photo ? image.photo.x : (Math.max(...xs) - left) * factor + 224;
  const height = image.photo ? image.photo.y : (Math.max(...ys) - top) * factor + 160;
  const x = (point: number) => (point - left) * factor + 112;
  const y = (point: number) => (point - top) * factor + 80;
  return (
    <div className="ren-banbild" data-scale={large} style={large === "zoom" ? { minWidth: width * 1.45, minHeight: height * 1.45 } : undefined}>
      <svg className="karta" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={layer.name + " · " + layer.title}>
        {scanned ?
          <image href={photo} width={width} height={height} onError={onError} /> :
          <>
            {(image.links ?? []).map(({ a, b, double }, i) => {
              const from = points.get(a), to = points.get(b);
              if (!from || !to) return null;
              const path = `M${x(from.x)},${y(from.y)} L${x(to.x)},${y(to.y)}`;
              return (
                <g key={i}>
                  <path d={path} strokeWidth={double ? 10 : 3} />
                  {double && <path d={path} className="mitt" strokeWidth={4} />}
                </g>
              );
            })}
            {entries.map(([id, at]) => {
              const name = layer.labels?.get(id) ?? id;
              return (
                <g key={id} transform={`translate(${x(at.x)},${y(at.y)})`}>
                  <title>{name}</title>
                  <circle r={7} />
                  <text y={-18} textAnchor="middle">{name.length > 19 ? name.slice(0, 18) + "…" : name}</text>
                </g>
              );
            })}
          </>}
        {spot && <circle className="kartmal" cx={scanned ? spot.x : x(spot.x)} cy={scanned ? spot.y : y(spot.y)} r={scanned ? 11 : 17} />}
      </svg>
    </div>
  );
}
