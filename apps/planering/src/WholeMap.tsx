import { tr } from "./i18n";
import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import type { Choice, MapProps } from "./Bana";
import { KINDS, TRACKS } from "./data";
import { sectionLabel } from "./karta";

const kinds = ["section", "place"] as const;
type Kind = typeof kinds[number];
const titles = { get section() { return tr("Sträckor"); }, get place() { return tr("Driftplatser"); } };
type Groups = Record<Kind, Array<{ id: string; name: string; note: string; uncertain: boolean }>>;

function mapItems({ pkg, unsure }: MapProps): Groups {
  const places = new Map(pkg.places.map(p => [p.id, p.name]));
  const uncertain = new Set([...unsure].map(ref => ref.split(".")[0]));
  return {
    section: (pkg.sections ?? []).filter(s => s.parts?.length && places.has(s.place_a) && places.has(s.place_b)).map(s => ({
      id: s.id,
      name: [sectionLabel(s), `${places.get(s.place_a)} – ${places.get(s.place_b)}`].filter(Boolean).join(" · "),
      note: TRACKS[s.tracks] ? TRACKS[s.tracks] + tr("spår") : "",
      uncertain: unsure.has("section:" + s.id) || (s.parts ?? []).some(p => unsure.has("part:" + p.id)),
    })),
    place: pkg.places.map(p => ({
      id: p.id,
      name: p.name,
      note: [p.code, KINDS[p.kind]].filter(Boolean).join(" · "),
      uncertain: uncertain.has("place:" + p.id),
    })),
  };
}

type WholeProps = {
  map: MapProps;
  Drawing: ComponentType<MapProps & { large?: "fit" | "zoom" }>;
  name: string;
  count: string;
  fallback: string | null;
  show: MapProps["onSelect"];
};

// PLAN-02. Enlarge exactly this draft. The dialog has no editing actions, and
// its temporary selection only reaches the side panel on "Visa uppgifter".
export function WholeMap(props: WholeProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={trigger} className="hel-karta" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {tr("Hela banan")}
      </button>
      {open && <MapDialog {...props} close={() => { setOpen(false); trigger.current?.focus(); }} />}
    </>
  );
}

function MapDialog({ map, Drawing, name, count, fallback, show, close }: WholeProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState(map.choice);
  const [zoom, setZoom] = useState(false);
  const [highlight, setHighlight] = useState("");
  const spots = Object.keys(map.only?.picture?.points ?? {}).map(id => {
    const matches = map.only?.kind === "picture" ? map.pkg.places.filter(p => p.code === id) : [];
    const title = matches.length === 1 && matches[0]?.name !== id ? matches[0]?.name : undefined;
    return { id, label: map.only?.labels?.get(id) ?? id, title };
  });
  const marked = spots.find(p => p.id === highlight);
  const groups = mapItems(map);
  const [kind, setKind] = useState(choice?.kind ?? (groups.section.length ? "section" : "place"));
  const selected = choice && groups[choice.kind].find(item => item.id === choice.id);
  const choose: MapProps["onSelect"] = (kind, id) => {
    setKind(kind);
    setChoice({ kind, id });
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    if (!zoom || !area.current) return;
    const host = area.current;
    // A section may have several parts. Centre their common extent, not
    // just the first one, and leave subsequent manual scrolling alone.
    const centre = () => {
      const frame = host.getBoundingClientRect();
      const boxes = Array.from(host.querySelectorAll(".plats.vald, .lank.vald .traff, .kartmal"), el => el.getBoundingClientRect());
      if (!boxes.length) {
        host.scrollLeft = (host.scrollWidth - host.clientWidth) / 2;
        host.scrollTop = (host.scrollHeight - host.clientHeight) / 2;
        // In a long or angled drawing the middle can be entirely empty.
        // Keep a place on screen without making a selection or moving a scan.
        const dots = Array.from(host.querySelectorAll(".ren-banbild g circle"), el => el.getBoundingClientRect());
        if (!dots.length || dots.some(b => b.left >= frame.left && b.right <= frame.right &&
          b.top >= frame.top && b.bottom <= frame.bottom)) return;
        const distance = (b: DOMRect) => Math.hypot(
          b.left + b.width / 2 - frame.left - host.clientWidth / 2,
          b.top + b.height / 2 - frame.top - host.clientHeight / 2,
        );
        boxes.push(dots.reduce((a, b) => distance(a) <= distance(b) ? a : b));
      }
      const x = (Math.min(...boxes.map(b => b.left)) + Math.max(...boxes.map(b => b.right))) / 2;
      const y = (Math.min(...boxes.map(b => b.top)) + Math.max(...boxes.map(b => b.bottom))) / 2;
      host.scrollLeft += x - frame.left - host.clientWidth / 2;
      host.scrollTop += y - frame.top - host.clientHeight / 2;
    };
    const resize = new ResizeObserver(centre);
    resize.observe(host);
    centre();
    return () => resize.disconnect();
  }, [zoom, choice, highlight]);
  const dismiss = () => {
    dialog.current?.close();
    close();
  };
  return (
    <dialog ref={dialog} className="stor-kartbild" data-only={!!map.only} data-zoom={zoom} aria-label={tr("Hela banan")} onCancel={event => { event.preventDefault(); dismiss(); }}>
      <div className="karttitel">
        <div>
          <h2>{name}</h2>
          <span className="liten">{count}</span>
          {fallback && <span className="liten kartbesked">{fallback}</span>}
        </div>
        <button type="button" onClick={dismiss}>{tr("Stäng")}</button>
      </div>
      <div className="karta-yta" ref={area} tabIndex={0} role="region" aria-label={tr("Banan")}>
        <Drawing {...map} choice={choice} highlight={highlight} large={zoom ? "zoom" : "fit"} onSelect={choose} />
      </div>
      {!zoom && map.only && spots.length > 0 && (
        <div className="kartlista bildlista">
          <h3>{tr("Förstora vid en plats")}</h3>
          <ul>
            {spots.map(p => <li key={p.id}>
              <button type="button" aria-pressed={p.id === highlight} onClick={() => {
                setHighlight(p.id);
                setZoom(true);
                area.current?.focus();
              }}>
                <strong>{p.label}</strong>{p.title && <span>{p.title}</span>}
              </button>
            </li>)}
          </ul>
        </div>
      )}
      {!zoom && !map.only && (
        <MapList groups={groups} kind={kind} choice={choice} choose={choose}
          switchTo={next => { setKind(next); setChoice(null); }} />
      )}
      <div className="kartval">
        <button type="button" onClick={() => setZoom(!zoom)}>{zoom ? tr("Visa hela banan") : tr("Förstora")}</button>
        {map.only && spots.length > 0 && (
          <select className="bildplats" aria-label={tr("Förstora vid en plats")} value={zoom ? highlight : ""}
            onChange={event => {
              setHighlight(event.target.value);
              setZoom(!!event.target.value);
            }}>
            <option value="">{tr("Välj plats på bilden")}</option>
            {spots.map(p => (
              <option key={p.id} value={p.id}>{p.title ? p.label + " · " + p.title : p.label}</option>
            ))}
          </select>
        )}
        {zoom && marked && <span className="valt-mal">{marked.label} {marked.title}</span>}
        {!map.only && <>
          <select aria-label={tr("Välj en sträcka eller driftplats")} value={selected && choice ? choice.kind + ":" + choice.id : ""}
            onChange={event => {
              const value = event.target.value;
              if (!value) setChoice(null);
              else choose(value.startsWith("section:") ? "section" : "place", value.slice(value.indexOf(":") + 1));
            }}>
            <option value="">{tr("Välj sträcka eller driftplats")}</option>
            {kinds.map(k => groups[k].length > 0 && (
              <optgroup key={k} label={titles[k]}>
                {groups[k].map(item => <option key={item.id} value={k + ":" + item.id}>{item.name}</option>)}
              </optgroup>
            ))}
          </select>
          <button type="button" className="primar" disabled={!selected} onClick={() => {
            if (!choice || !selected) return;
            dismiss();
            show(choice.kind, choice.id);
          }}>{tr("Visa uppgifter")}</button>
        </>}
      </div>
    </dialog>
  );
}

// On a phone the overview is for orientation. Keep all names readable and
// selectable below it without requiring a precise tap on a tiny station.
function MapList({ groups, kind, choice, choose, switchTo }: {
  groups: Groups; kind: Kind; choice: Choice; choose: MapProps["onSelect"]; switchTo: (kind: Kind) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    // A selected row may be off-screen when the dialog first opens or
    // when the phone rotates back to portrait and the list reappears.
    const el = list.current!;
    const reveal = () => {
      if (el.clientHeight) el.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(el);
    reveal();
    return () => resize.disconnect();
  }, [choice, kind]);
  return (
    <div className="kartlista">
      <div className="segment" role="group" aria-label={tr("Visa på kartan")}>
        {kinds.map(k => groups[k].length > 0 && (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => k !== kind && switchTo(k)}>{titles[k]}</button>
        ))}
      </div>
      <ul aria-label={titles[kind]} ref={list}>
        {groups[kind].map(item => {
          const selected = choice?.kind === kind && choice.id === item.id;
          return (
            <li key={item.id}>
              <button type="button" aria-pressed={selected} onClick={() => choose(kind, item.id)}>
                <span>{item.name}</span>
                <span className="liten">{item.note}{item.uncertain && <b> {tr("· Osäker uppgift")}</b>}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
