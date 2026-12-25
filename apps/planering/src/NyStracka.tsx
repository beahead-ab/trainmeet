import { tr } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { Problem } from "@trainmeet/hubben";
import { planning, type AddSections, type Draft } from "./api";
import { KINDS, MODES, plural, type Package, type Place, type Section } from "./data";
import { matchingRoute, reviewPath } from "./strackor";

type Props = {
  meet: string;
  draft: Draft;
  pkg: Package;
  saved: (draft: Draft, first: string) => void;
  fail: (error: Problem, latest: Draft | null, found: Section[] | null) => void;
};

export function NewRoute(props: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (props.pkg.places.filter(p => p.kind !== "halt").length < 2) {
    return <span className="liten">{tr("En ny sträcka behöver två driftplatser med egen klarering.")}</span>;
  }
  return (
    <>
      <button type="button" className="ny-stracka" ref={trigger} onClick={() => setOpen(true)}>
        <span aria-hidden="true">+ </span>{tr("Lägg till sträcka")}
      </button>
      {open && <RouteDialog {...props} close={() => {
        setOpen(false);
        trigger.current?.focus();
      }} />}
    </>
  );
}

type Track = AddSections["tracks"][number];

// The Hub can have committed both sections even when the answer never
// arrives. Give the single re-read its own timeout before locking edits.
async function routeRequest(send: (signal: AbortSignal) => Promise<Draft>) {
  const request = new AbortController();
  const timer = window.setTimeout(() => request.abort(), 15_000);
  try {
    return await send(request.signal);
  } finally {
    window.clearTimeout(timer);
  }
}

function RouteDialog({ meet, draft, pkg, saved, fail, close }: Props & { close: () => void }) {
  const revision = draft.revision ?? 0;
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const selects = useRef(new Map<number, HTMLSelectElement>());
  const pending = useRef<number | null>(null);
  const [ids, setIds] = useState(["", ""]);
  const [review, setReview] = useState(false);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [phase, setPhase] = useState<"save" | "check" | null>(null);
  const busy = phase !== null;
  const sending = useRef(false);
  const stations = pkg.places.filter(p => p.kind !== "halt");
  const { legs, error } = reviewPath(pkg, ids);
  const last = ids.length - 1;
  const count = plural(legs.length, tr("klareringssträcka"), tr("klareringssträckor"));

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    body.current!.scrollTop = 0;
    title.current?.focus();
  }, [review]);
  useLayoutEffect(() => {
    if (pending.current !== null) selects.current.get(pending.current)?.focus();
    pending.current = null;
  }, [ids]);

  const dismiss = () => {
    dialog.current?.close();
    close();
  };
  const change = (next: string[], focus?: number) => {
    setTracks([]);
    setIds(next);
    pending.current = focus ?? null;
  };
  const move = (i: number, by: number) => {
    const next = [...ids];
    next.splice(i + by, 0, ...next.splice(i, 1));
    change(next, i + by);
  };
  const save = async () => {
    if (sending.current || !review || !legs.length || tracks.length !== legs.length) return;
    sending.current = true;
    setPhase("save");
    try {
      const next = await routeRequest(signal => planning.addSections(meet, { revision, places: ids, tracks }, signal));
      // If a role, meet or revision changed while waiting, that page owns its own state.
      if (!dialog.current?.open) return;
      const first = matchingRoute(draft, next, legs, tracks)?.[0];
      if (!first) throw new Problem(tr("Hubben kunde inte bekräfta de nya sträckorna. Kontrollera banan."), 0);
      dismiss();
      saved(next, first.id);
    } catch (reason) {
      if (!dialog.current?.open) return;
      // Never retry a save, including when its reply was lost. Show the newest
      // available draft and require a new review, just as with a late import.
      setPhase("check");
      const latest = await routeRequest(signal => planning.draft(meet, signal)).catch(() => null);
      if (!dialog.current?.open) return;
      dismiss();
      const error = reason instanceof Problem && reason.status > 0 && reason.status < 500
        ? reason : new Problem(tr("Sparningen kunde inte bekräftas."), 0);
      fail(error, latest, error.status === 0 && latest ? matchingRoute(draft, latest, legs, tracks) : null);
    }
  };
  const field = (i: number, label: string, options: Place[]) => (
    <label>
      <span>{label}</span>
      <select ref={el => { if (el) selects.current.set(i, el); else selects.current.delete(i); }}
        aria-label={label} value={ids[i]} onChange={e => change(ids.map((id, j) => i === j ? e.target.value : id))}>
        <option value="">{tr("Välj driftplats")}</option>
        {options.map(place => (
          <option key={place.id} value={place.id} disabled={ids[i] !== place.id && ids.includes(place.id)}>
            {place.name} · {place.code} · {KINDS[place.kind]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <dialog className="strackval" ref={dialog} aria-labelledby="strackrubrik"
      onCancel={e => { e.preventDefault(); if (!busy) dismiss(); }}>
      <header>
        <span className="overrubrik">{pkg.meet.name} {tr("· Bana")}</span>
        <h2 ref={title} tabIndex={-1} id="strackrubrik">{review ? tr("Granska vägen") : tr("Lägg till sträcka")}</h2>
      </header>
      <div ref={body} className="strackval-innehall">
        {!review ? <>
          <p>{tr("Välj från och till. Lägg till mellanplatser i den ordning tåget passerar dem.")}</p>
          <div className="vagval">
            {field(0, tr("Från"), stations)}
            {ids.slice(1, -1).map((_, index) => {
              const i = index + 1;
              return (
                <div className="mellanplats" key={i}>
                  {field(i, tr("Mellanplats ") + i, pkg.places)}
                  <div className="flytta">
                    {i > 1 && <button type="button" aria-label={tr("Flytta upp mellanplats ") + i} onClick={() => move(i, -1)}>{tr("↑ Upp")}</button>}
                    {i < last - 1 && <button type="button" aria-label={tr("Flytta ned mellanplats ") + i} onClick={() => move(i, 1)}>{tr("↓ Ned")}</button>}
                    <button type="button" aria-label={tr("Ta bort mellanplats ") + i}
                      onClick={() => change(ids.filter((_, j) => i !== j), i)}>{tr("Ta bort")}</button>
                  </div>
                </div>
              );
            })}
            <button type="button" className="lagg-mellan" disabled={ids.length >= pkg.places.length || ids.slice(1, -1).includes("")}
              onClick={() => change([...ids.slice(0, last), "", ids[last]!], last)}>
              <span aria-hidden="true">+ </span>{tr("Lägg till mellanplats")}
            </button>
            {field(last, tr("Till"), stations)}
          </div>
          <p className="liten">{tr("En station med egen klarering delar vägen. Hållplatser och industrier blir kvar längs sträckan.")}</p>
          <div role="status">{error ? <p className="vagfel">{error}</p> : legs.length > 0 && <b>{count} {tr("att granska")}</b>}</div>
        </> : <>
          <p>{count} · {MODES[pkg.meet.clearance_mode]} {tr("klarering enligt träffens grundläge")}</p>
          <ol className="granska-strackor">
            {legs.map((leg, i) => {
              const name = leg[0]!.name + " – " + leg.at(-1)!.name;
              return (
                <li key={leg[0]!.id}>
                  <div className="granska-rubrik"><span>{i + 1}</span><h3>{name}</h3></div>
                  <div className="sparval" role="group" aria-label={tr("Spår för ") + name}>
                    {(["single", "double"] as const).map(track => (
                      <button type="button" key={track} disabled={busy} aria-pressed={tracks[i] === track}
                        onClick={() => setTracks(tracks.map((value, j) => i === j ? track : value))}>
                        {track === "single" ? tr("Enkelspår") : tr("Dubbelspår")}
                      </button>
                    ))}
                  </div>
                  <div className="liten">{plural(leg.length - 1, tr("delsträcka"), tr("delsträckor"))}</div>
                  <ul>
                    {leg.slice(1).map((place, j) => (
                      <li key={place.id}>{leg[j]!.name} – {place.name}</li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
          <p className="liten">{tr("Du sparar")} {legs.length > 1 ? tr("alla sträckor tillsammans") : tr("sträckan")} {tr("i utkastet. Det som körs i Drift är oförändrat.")}</p>
        </>}
      </div>
      <footer>
        <button type="button" disabled={busy} onClick={dismiss}>{tr("Avbryt")}</button>
        {review && <button type="button" disabled={busy} onClick={() => setReview(false)}>{tr("Ändra väg")}</button>}
        {review
          ? <button key="save" type="button" className="primar" disabled={busy} aria-live="polite" onClick={() => void save()}>
              {phase === "check" ? tr("Läser om …") : busy ? tr("Sparar …") : tr("Spara i utkastet")}
            </button>
          : <button key="review" type="button" className="primar" disabled={!legs.length} onClick={() => {
            if (!tracks.length) setTracks(legs.map(() => "single"));
            setReview(true);
          }}>{tr("Granska")}</button>}
      </footer>
    </dialog>
  );
}
