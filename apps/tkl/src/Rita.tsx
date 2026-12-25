// Studio › Rita (#85 del a): draw the station on the grid, or redraw the panel of the one the
// station has (STUDIO-02, STUDIO-30). The tools put the objects on the grid as the drawing
// template does: rutnät och 45°, en etikett per block, riktningen sitter i symbolen. Every change
// is saved on the computer as a draft; TKL computes the rest of the model from it, checks it
// (problems and notes, each clickable to its object) and derives the routes, which light up on
// the drawing as in Spårplan (STUDIO-16). Använd ritningen makes the draft the station's model:
// the outside is derived from it, and Ställverket runs it. Undo and redo hold for the session.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { api, Problem, type CadDiff, type Finding, type Position, type Rita as RitaView, type Route, type SignalType, type SwitchControl, type SwitchType, type TrackCircuit } from "./api";
import { DiffView, FranCad } from "./FranCad";
import { Jmri } from "./Jmri";
import { LaddaUpp } from "./LaddaUpp.tsx";
import { AnyRailLink, useEntry } from "./LaggTillPlan";
import {
  addDrag,
  addTrack,
  assumed,
  bendTrack,
  changed,
  confirm,
  confirmAll,
  drags,
  editor,
  extent,
  flipSignal,
  full,
  geometry,
  isReversed,
  joinTogether,
  litBy,
  looseEnds,
  markStationTrack,
  moveNode,
  ownParts,
  partsOf,
  placeBoundary,
  placeDerailer,
  placeBufferStop,
  placeHalt,
  placeJunction,
  placeLineExit,
  placeSignal,
  placeSwitch,
  proposals,
  redo,
  refOf,
  removeAt,
  removeDrag,
  renameCircuit,
  renameDerailer,
  renameExit,
  renameLinePlace,
  renameSignal,
  renameStationTrack,
  renameSwitch,
  RitaError,
  setControl,
  setLinePlaceCode,
  setDerailerControl,
  setReversed,
  setSignal,
  setSwitchAddress,
  setSwitchType,
  snapPoint,
  snapStraight,
  straighten,
  swapLegs,
  toDrawing,
  undo,
  unmarkStationTrack,
  type Cell,
  type Editor,
  type Facing,
  type FullDrawing,
  type FullModel,
  type Geometry,
  type Ref,
  type Side,
} from "./rita";
import { RoutesView } from "./Sparplan.tsx";
import { DrawingPanel, ToolSymbol, Zoom } from "./Ritpanel";
import { moveCursor, objectLabel, objectsAt, selectedNode } from "./ritmarkor";
import "./rita.css";
import { SIGNAL_NAMES } from "./sparplan";
import { t } from "./i18n";

export type Tool = "select" | "track" | "switch" | "derailer" | "signal" | "boundary" | "buffer" | "exit" | "junction" | "halt";

export const TOOLS: { tool: Tool; label: string; hint: string }[] = [
  { tool: "select", get label() { return t("Markera"); }, get hint() { return t("Klicka för att välja, dra en växel eller en spårände till en annan ruta, och dra i ett spår för att knäcka det. Skift-klick väljer flera växlar."); } },
  { tool: "track", get label() { return t("Spår"); }, get hint() { return t("Dra från ruta till ruta: vågrätt, lodrätt eller i 45°. Ett spår som når ett annat kopplas ihop med en växel eller en korsning."); } },
  { tool: "switch", get label() { return t("Växel"); }, get hint() { return t("Klicka på ett spår: växeln får ett avvikande ben åt sidan du valt. Klicka där tre spår möts, eller där två korsar, för att välja typen."); } },
  { tool: "derailer", get label() { return t("Spårspärr"); }, get hint() { return t("Klicka på ett spår, mellan två spårbitar. Spårspärren läggs på när den skyddar en väg bredvid och av när en väg går över den."); } },
  { tool: "signal", label: "Signal", get hint() { return t("Klicka på ett spår eller en nod. Signalen gäller åt hållet du valt; spåret tåget kommer på är det på andra sidan."); } },
  { tool: "boundary", get label() { return t("Spårledningsgräns"); }, get hint() { return t("Klicka på ett spår: ett blockstreck där en spårledning slutar och nästa börjar."); } },
  { tool: "buffer", get label() { return t("Stoppbock"); }, get hint() { return t("Klicka där ett spår slutar."); } },
  { tool: "exit", get label() { return t("Linjeutfart"); }, get hint() { return t("Klicka där ett spår lämnar stationen mot linjen."); } },
  { tool: "junction", get label() { return t("Förgrening"); }, get hint() { return t("Klicka på en vanlig växel eller en Y-växel. Tågvägen ut slutar på varje ben, vid signalen eller punkten innan linjen, och inte längre."); } },
  { tool: "halt", get label() { return t("Hållplats"); }, get hint() { return t("Klicka på linjen. Hållplatsen gäller åt hållet du valt: tågvägen ut slutar där och inte längre."); } },
];

const switchLabels = (): [SwitchType, string][] => [
  ["ordinary", t("Vanlig")],
  ["y", t("Y-växel")],
  ["single_slip", t("Enkel korsningsväxel")],
  ["double_slip", t("Dubbel korsningsväxel")],
];
const SIDE_LABELS: [Side, string][] = [
  ["ne", "↗"],
  ["se", "↘"],
  ["nw", "↖"],
  ["sw", "↙"],
];
const signalLabels = (): [SignalType, string][] => [
  ["hsi", t("Hsi, huvudsignal")],
  ["hdvsi", t("Hdvsi, kombinerad")],
  ["dvsi", t("Dvsi, dvärgsignal")],
  ["fsi", t("Fsi, försignal")],
  ["stop_lamp", t("Slutpunktsstopplykta")],
];
const controlLabels = (): [SwitchControl, string][] => [
  ["tkl", t("TKL lägger den")],
  ["manual", t("Manuell, utan adress")],
  ["planned", t("Planerad")],
  ["not_laid", t("Läggs inte från ställverket")],
];
const STATES: Record<string, string> = {
  get new() { return t("Ny ritning"); },
  get draft() { return t("Utkast, sparat på datorn"); },
  get in_use() { return t("Används i Ställverket"); },
};
const SAVE_AFTER_MS = 400;
/** Screen pixels for the smaller side of a cell: the drawing keeps one scale and scrolls. */
const CELL_ON_SCREEN = 24;

type Drag =
  | { kind: "track"; from: Cell; to: Cell }
  | { kind: "node"; node: string; to: Cell; moved: boolean }
  | { kind: "bend"; piece: string; from: Cell; to: Cell; moved: boolean };

export function Rita({ onChanged, start = "rita", onLeaveSource }: {
  onChanged: () => void; start?: Way; onLeaveSource: () => void;
}) {
  const [view, setView] = useState<RitaView | null>(null);
  const [state, setState] = useState<Editor | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [panel, setPanel] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [pan, setPan] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const reveal = useRef(false);
  const [switchType, setSwitchType_] = useState<SwitchType>("ordinary");
  const [side, setSide] = useState<Side>("se");
  const [signalType, setSignalType] = useState<SignalType>("hsi");
  const [lamps, setLamps] = useState(2);
  const [facing, setFacing] = useState<Facing>("east");
  const [selected, setSelected] = useState<Ref[]>([]);
  const [route, setRoute] = useState<Route | null>(null);
  const [message, setMessage] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const revision = useRef<RitaView["revision"]>(null);
  const notice = useRef<HTMLDivElement>(null);
  const reviewLatest = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writing = useRef(false);
  const pending = useRef<FullDrawing | null>(null);
  const [way, setWay] = useState<Way>(start);
  // The shortcut belongs to this visit. After leaving the source, Reload must
  // return to the drawing and Back must still lead to Utsidan (#801).
  useEffect(() => {
    if (start !== "rita" && way !== start) onLeaveSource();
  }, [onLeaveSource, start, way]);
  const [opening, setOpening] = useState(start !== "rita");
  const [cadDiff, setCadDiff] = useState<CadDiff | null>(null);
  const [resolved, setResolved] = useState<string[]>([]);
  const entry = useEntry();
  const [underlay, setUnderlay] = useState<string | null>(null);

  const load = useCallback((found: RitaView) => {
    revision.current = found.revision;
    setView(found);
    setState(editor(full(found.drawing)));
    setTool("select");
    setPanel(false);
    setShowSources(false);
    setZoom(0);
    setPan(false);
    setResolved([]);
    setSelected([]);
    setRoute(null);
  }, []);

  const showLatest = useCallback((found: RitaView, stopped = false) => {
    reviewLatest.current = true;
    load(found);
    setUnderlay(null);
    setCadDiff(null);
    setProblems([]);
    const reason = stopped ? t("TKL stoppade ditt försök eftersom ritningen har ändrats.") : t("Ritningen har ändrats.");
    setMessage(t("{reason} Här är det nya underlaget. Granska det innan du fortsätter.", { reason }));
  }, [load]);

  useEffect(() => {
    if (reviewLatest.current && notice.current) {
      reviewLatest.current = false;
      notice.current.focus({ preventScroll: true });
      // Leave the top navigation fully visible when the notice fits above the bottom bar.
      if (window.scrollY + notice.current.getBoundingClientRect().bottom < window.innerHeight - 80) {
        window.scrollTo(0, 0);
      } else {
        notice.current.scrollIntoView({ block: "center" });
      }
    }
  }, [message, view]);

  // No queued edit, old undo step or confirmation may follow the new drawing.
  const refreshConflict = useCallback(async () => {
    pending.current = null;
    if (timer.current) clearTimeout(timer.current);
    setSaveError(null);
    setWay("rita");
    setView(null);
    setState(null);
    setNeedsRefresh(false);
    setMessage(t("Ritningen har ändrats. Hämtar det nya underlaget …"));
    try {
      showLatest(await api.rita(), true);
    } catch {
      setNeedsRefresh(true);
      setMessage(t("Ritningen har ändrats. Ändringen stoppades. Hämta den senaste ritningen innan du fortsätter."));
    }
  }, [showLatest]);

  useEffect(() => {
    let active = true;
    api.rita().then(found => {
      if (active) load(found);
    }).catch((error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : t("TKL svarar inte."));
    });
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    // A link from Utsidan must still let the owner draw if the login or
    // connectivity changed since the choice.
    if (!opening || !view || (!entry.open && !entry.reason)) return;
    setOpening(false);
    if (!entry.open) {
      setWay("rita");
      setShowSources(true);
    }
  }, [entry.open, entry.reason, view, opening]);

  // One writer for this editor. A slow PUT must reach the station before any newer
  // drawing. Edits made while waiting replace the queued snapshot, never the active one.
  const save = useCallback(async () => {
    if (writing.current || !pending.current) return;
    writing.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      while (pending.current) {
        const drawing = pending.current;
        pending.current = null;
        try {
          const answer = await api.saveDrawing(toDrawing(drawing), revision.current);
          revision.current = answer.revision;
          if (!pending.current) setView(answer);
        } catch (error) {
          if (error instanceof Problem && error.status === 412) {
            await refreshConflict();
            break;
          }
          if (pending.current) continue;
          pending.current = drawing;
          setSaveError(error instanceof Error ? error.message : t("TKL svarar inte."));
          break;
        }
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }, [refreshConflict]);

  const later = (drawing: FullDrawing) => {
    pending.current = drawing;
    if (writing.current) return;
    setSaveError(null);
    setSaving(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
  };

  const locked = busy || way !== "rita";

  // Follow an Att göra link even when only a small part of the drawing fits.
  // Ordinary clicks in the drawing must never shift the grid during a drag.
  useEffect(() => {
    if (!reveal.current) return;
    reveal.current = false;
    const mark = sheet.current?.querySelector(".vald .ring") ?? sheet.current?.querySelector(".vald");
    mark?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [selected]);

  const commit = (next: Editor, clearSelection = false) => {
    if (locked || !state || next === state) return;
    setState(next);
    if (clearSelection) setSelected([]);
    setRoute(null);
    setResolved([]);
    later(next.drawing);
  };

  /** One change with a tool: kept, or the reason why not. */
  const act = (change: (d: FullDrawing) => FullDrawing, select?: (d: FullDrawing) => Ref[]) => {
    if (!state) return;
    try {
      const next = change(state.drawing);
      setMessage("");
      commit(changed(state, next));
      if (select) setSelected(select(next));
    } catch (error) {
      if (error instanceof RitaError) setMessage(error.message);
      else throw error;
    }
  };

  // The actual proposal is a write. Keep all ways in closed to new edits until
  // it returns, including the time spent fetching a delayed CAD response.
  const propose = async (make: () => Promise<void>) => {
    setBusy(true);
    try {
      await make();
      setWay("rita");
      setProblems([]);
    } catch (error) {
      if (error instanceof Problem && error.status === 412) await refreshConflict();
      else throw error;
    } finally {
      setBusy(false);
    }
  };

  const use = async () => {
    setBusy(true);
    setMessage("");
    setProblems([]);
    try {
      const answer = await api.useDrawing(revision.current, view?.review ? {
        revision: view.review, resolved: missing.filter((item) => resolved.includes(item)),
      } : undefined);
      onChanged();
      if (answer.state !== "in_use") {
        showLatest(answer);
        return;
      }
      revision.current = answer.revision;
      setView(answer);
      setState(old => old && { ...old, drawing: full(answer.drawing) });
      setResolved([]);
      setCadDiff(null);
      setMessage(t("Ritningen är stationens modell. Ställverket kör den, och utsidan räknas fram ur den."));
    } catch (error) {
      if (error instanceof Problem && error.status === 412) {
        await refreshConflict();
        return;
      }
      setMessage(error instanceof Error ? error.message : t("Det gick inte."));
      setProblems(error instanceof Problem ? error.problems : []);
      if (error instanceof Problem && (error.status === 409 || error.status === 422)) {
        const latest = await api.rita().catch(() => null);
        if (latest && (latest.review !== view?.review || latest.revision !== revision.current)) showLatest(latest);
      }
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    setBusy(true);
    try {
      const original = await api.forgetDrawing(revision.current);
      pending.current = null;
      setSaveError(null);
      if (original.state === "draft") {
        showLatest(original);
        return;
      }
      load(original);
      setCadDiff(null);
      setUnderlay(null);
      setProblems([]);
      setMessage("");
    } catch (error) {
      if (error instanceof Problem && error.status === 412) await refreshConflict();
      else setMessage(error instanceof Error ? error.message : t("Det gick inte."));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (panel || locked || !state || (event.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(event.target.tagName))) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        commit(event.shiftKey ? redo(state) : undo(state), true);
      } else if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        commit(redo(state), true);
      } else if (!pan && (event.key === "Delete" || event.key === "Backspace") && selected[0]) {
        event.preventDefault();
        act((d) => removeAt(d, selected[0]!), () => []);
      } else if (event.key === "Escape") {
        setPan(false);
        setSelected([]);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  if (!state || !view) return (
    <div className="tom">
      <p role={needsRefresh ? "alert" : "status"}>{message || t("Hämtar ritningen …")}</p>
      {needsRefresh && <button type="button" autoFocus onClick={() => void refreshConflict()}>{t("Hämta senaste ritningen")}</button>}
    </div>
  );
  const drawing = state.drawing;
  const missing = view.drawing.missing ?? [];
  const findings = [...(view.findings ?? []), ...missing
    .filter((item) => !view.review || !resolved.includes(item))
    .map((item) => ({ problem: true, target: null, text: t("{item} saknar koppling. Ta ställning till den i Saknade kopplingar.", { item }) }))];
  const blocking = findings.filter((f) => f.problem).length;
  const circuits = view.model.track_circuits ?? [];
  const tip = TOOLS.find((t) => t.tool === tool)?.hint ?? "";
  const sourcesOpen = showSources || way !== "rita";
  const cad = cadWay(entry);
  const remaining = proposals(drawing.model);
  const unconfirmed = remaining.length;
  const pick = (ref: Ref | null) => {
    setPanel(false);
    setPan(false);
    setTool("select");
    setSelected(ref ? [ref] : []);
  };
  const labels = selected.map(objectLabel).join(", ");
  const current = !saving && saveError === null;
  const showPanel = (next: boolean) => {
    if (panel === next) return;
    setZoom(0);
    setPan(false);
    setPanel(next);
  };
  return (
    <div className="rita">
      <header className="rita-rubrik">
        <div>
          <span className="overrad">{t("Studio · Steg 1 av 3")}</span>
          <h1>{t("Rita")}</h1>
          <p>{t("Rita objekten. Motorn räknar fram spårledningar och vägar och lägger ut panelen.")}</p>
        </div>
        <button type="button" className="rita-fler-kallor" aria-controls="rita-kallor" aria-expanded={sourcesOpen}
          disabled={way !== "rita"} onClick={() => setShowSources(!showSources)}>
          {sourcesOpen ? t("Dölj val") : t("Importera")}
        </button>
        <div id="rita-kallor" className="rita-kallor" data-open={sourcesOpen}>
          <WaysIn way={way} entry={entry} cad={cad} blocked={busy || saving || saveError !== null} onWay={setWay} />
        </div>
        <div className="rita-form" role="group" aria-label={t("Visning")} inert={locked}>
          <button type="button" aria-pressed={!panel} onClick={() => showPanel(false)}>{t("Ritningen")}</button>
          <button type="button" aria-pressed={panel} onClick={() => showPanel(true)}>{t("Panelen")}</button>
        </div>
      </header>
      {/* Keep the file and review open during a brief outage. Never enable
          the form again until TKL has checked access to CAD. */}
      {way === "jmri" ? (
        <Jmri
          draft={view.state === "draft"}
          onClose={() => setWay("rita")}
          onProposal={(file, key, group) => propose(async () => {
            if (!view.revision) throw new Error(t("Uppdatera TKL och läs in ritningen igen."));
            const result = await api.jmriProposal(file, key, group, view.revision);
            load(result);
            setUnderlay(null);
            setCadDiff(null);
            reviewLatest.current = true;
            setMessage(t("Granska det gula förslaget från JMRI. Kontrollera särskilt signalernas riktning och vilka växlar som följs åt innan du bekräftar."));
          })}
        />
      ) : way !== "rita" && !opening ? (
        <fieldset className="rita-import" disabled={!entry.open}>
          {way === "cad" ? (
            <FranCad
              onClose={() => setWay("rita")}
              onProposal={(source) => propose(async () => {
                const made = await api.fromCadProposal(source.kind, source.id, view.revision);
                load(made.rita);
                setUnderlay(null);
                setCadDiff(made.diff);
                setMessage(t("Förslaget ur TrainMeet CAD är gult tills du bekräftar det. Motorn har lagt ut panelen; rita om den om du vill."));
              })}
            />
          ) : (
            <LaddaUpp
              onClose={() => setWay("rita")}
              onProposal={(job, picture) => propose(async () => {
                load(await api.proposal(job, view.revision));
                setUnderlay(picture);
                setCadDiff(null);
                setMessage(t("Förslaget ur ritningen är gult tills du bekräftar det. Motorn har lagt ut panelen; rita om den om du vill."));
              })}
            />
          )}
        </fieldset>
      ) : null}
      {cadDiff && way === "rita" ? <DiffView diff={cadDiff} onClose={() => setCadDiff(null)} /> : null}
      {missing.length > 0 && way === "rita" ? (
        <MissingLinks
          missing={missing}
          resolved={resolved}
          disabled={locked || saving || saveError !== null || !view.review}
          onChange={setResolved}
        />
      ) : null}
      {saveError !== null ? <p className="fel" role="alert">{t("Ritningen sparades inte. {saveError} Spara igen innan du lämnar sidan.", { saveError })}</p> : null}
      {message ? (
        <div className={problems.length ? "fel" : "notis"} role="alert" ref={notice} tabIndex={-1}>
          <p>{message}</p>
          {problems.length ? (
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div inert={locked} className="rita-rad">
        {panel ? <strong>{t("Förhandsvisning · inga vägar läggs")}</strong> : (
          <div className="rita-verktyg" role="toolbar" aria-label={t("Verktyg")}>
            {TOOLS.map(item => (
              <button key={item.tool} type="button" title={item.hint} aria-pressed={!pan && tool === item.tool} onClick={() => { setPan(false); setTool(item.tool); }}>
                <ToolSymbol tool={item.tool} />
                {item.tool === "boundary" ? <span>{t("Spårlednings")}<wbr />{t("gräns")}</span> : item.label}
              </button>
            ))}
          </div>
        )}
        <div className="rita-historik">
          {!panel && (
            <>
              <button type="button" disabled={!state.past.length} onClick={() => commit(undo(state), true)}>{t("Ångra")}</button>
              <button type="button" disabled={!state.future.length} onClick={() => commit(redo(state), true)}>{t("Gör om")}</button>
            </>
          )}
          <Zoom value={zoom} onChange={size => { setZoom(size); if (!size) setPan(false); }} />
          {!panel && zoom > 0 && (
            <button type="button" aria-pressed={pan} onClick={() => setPan(!pan)}>{t("Flytta vy")}</button>
          )}
        </div>
      </div>
      {!panel && !pan && ["switch", "signal", "halt"].includes(tool) ? (
        <div inert={locked} className="rad rita-val">
          {tool === "switch" ? (
            <>
              <label className="rad">
                {t("Typ")}
                <select aria-label={t("Växeltyp")} value={switchType} onChange={(e) => setSwitchType_(e.target.value as SwitchType)}>
                  {switchLabels().map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="liten">{t("Avvikande ben")}</span>
              {SIDE_LABELS.map(([value, label]) => (
                <button key={value} type="button" aria-label={t("Avvikande {label}", { label })} aria-pressed={side === value} onClick={() => setSide(value)}>
                  {label}
                </button>
              ))}
            </>
          ) : null}
          {tool === "signal" ? (
            <>
              <label className="rad">
                {t("Typ")}
                <select aria-label={t("Signaltyp")} value={signalType} onChange={(e) => setSignalType(e.target.value as SignalType)}>
                  {signalLabels().map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {signalType === "hsi" ? (
                <label className="rad">
                  {t("Lyktor")}
                  <select aria-label={t("Lyktor")} value={lamps} onChange={(e) => setLamps(Number(e.target.value))}>
                    {[2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        Hsi {n}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button type="button" aria-pressed={facing === "east"} onClick={() => setFacing("east")}>
                {t("→ österut")}
              </button>
              <button type="button" aria-pressed={facing === "west"} onClick={() => setFacing("west")}>
                {t("← västerut")}
              </button>
            </>
          ) : null}
          {tool === "halt" ? (
            <>
              <button type="button" aria-pressed={facing === "east"} onClick={() => setFacing("east")}>
                {t("→ österut")}
              </button>
              <button type="button" aria-pressed={facing === "west"} onClick={() => setFacing("west")}>
                {t("← västerut")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <section ref={sheet} inert={locked} className="rita-yta" aria-label={panel ? t("Panelen") : t("Ritningen")}>
        {panel ? <DrawingPanel drawing={drawing} route={route} zoom={zoom} /> : (
          <Canvas
            drawing={drawing}
            zoom={zoom}
            pan={pan}
            circuits={circuits}
            selected={selected}
            route={route}
            tool={tool}
            onPick={(refs, add) => setSelected(add ? [...selected.filter(r => r.kind === "switch" && !refs.some(x => x.id === r.id)), ...refs] : refs)}
            onTool={(at) => {
              if (tool === "switch") act((d) => placeSwitch(d, at, switchType, side), (d) => switchAt(d.model, at));
              else if (tool === "derailer") {
                let number = "";
                act(
                  (d) => {
                    const made = placeDerailer(d, at);
                    number = made.number;
                    return made.drawing;
                  },
                  () => [{ kind: "derailer", id: number }],
                );
              } else if (tool === "boundary") act((d) => placeBoundary(d, at));
              else if (tool === "buffer") act((d) => placeBufferStop(d, at));
              else if (tool === "exit") {
                let id = "";
                act(
                  (d) => {
                    const made = placeLineExit(d, at);
                    id = made.id;
                    return made.drawing;
                  },
                  () => [{ kind: "exit", id }],
                );
              } else if (tool === "signal") {
                let name = "";
                act(
                  (d) => {
                    const made = placeSignal(d, at, signalType, facing, signalType === "hsi" ? lamps : null);
                    name = made.name;
                    return made.drawing;
                  },
                  () => [{ kind: "signal", id: name }],
                );
              } else if (tool === "junction") {
                let id = "";
                act(
                  (d) => {
                    const made = placeJunction(d, at);
                    id = made.id;
                    return made.drawing;
                  },
                  () => [{ kind: "line_place", id }],
                );
              } else if (tool === "halt") {
                let id = "";
                act(
                  (d) => {
                    const made = placeHalt(d, at, facing);
                    id = made.id;
                    return made.drawing;
                  },
                  () => [{ kind: "line_place", id }],
                );
              }
            }}
            onDraw={(from, to) => act((d) => addTrack(d, from, to))}
            onMove={(node, to) => act((d) => moveNode(d, node, to))}
            onBend={(piece, from, to) => act((d) => bendTrack(d, piece, from, to))}
          />
        )}
        <div className="rita-legend">
          <span className="rita-punkt" data-status={current ? (blocking ? "problem" : "ok") : "vantar"}>{t("Att göra{v}", { v: current ? ` · ${blocking}` : "" })}</span>
          {selected.length && !panel ? <span className="rita-markering">{t("Markerat · {labels}", { labels })}</span> : null}
          {route && <button type="button" className="lank" onClick={() => setRoute(null)}>{t("Släck vald väg")}</button>}
          <span className="rita-rutinfo">{panel ? t("Ställverkets panel") : t("Rutnät {dx} × {dy} px · 45°", { dx: drawing.model.panel.grid.dx, dy: drawing.model.panel.grid.dy })}</span>
        </div>
      </section>
      <div className="rita-resultat" inert={locked}>
        {!panel ? (
          <Inspector drawing={drawing} circuits={circuits} selected={selected} act={act} pick={pick} />
        ) : (
          <section className="ruta">
            <h2>{t("Panelen")}</h2>
            <p className="liten">{t("Du ser ritningen som den är nu. Stationen fortsätter att använda sin tidigare modell.")}</p>
            <button type="button" onClick={() => showPanel(false)}>{t("Till ritningen")}</button>
          </section>
        )}
        {current ? (
          <FindingsView findings={findings} onPick={ref => { reveal.current = true; pick(ref); }} />
        ) : (
          <section className="ruta"><h2>{t("Kontroller")}</h2><p>{t("Väntar på att ritningen sparas.")}</p></section>
        )}
        <section className="ruta rita-antal">
          <h2>{t("Räknas fram")} <span className="liten">{t("ur ritningen")}</span></h2>
          {current ? (
            <dl>
              <div><dt>{t("Tågvägar")}</dt><dd>{view.routes.train ?? 0}</dd></div>
              <div><dt>{t("Växlingsvägar")}</dt><dd>{view.routes.shunting ?? 0}</dd></div>
              {view.lever_count != null && <div><dt>{t("Spakar")}</dt><dd>{view.lever_count}</dd></div>}
            </dl>
          ) : <p>{t("Väntar på ritningen.")}</p>}
        </section>
      </div>
      <div inert={locked} className="rad rita-status">
        <span role="status" tabIndex={-1} className={`chip ${!saving && saveError === null && view.state === "in_use" ? "gron" : ""}`}>
          {saving ? t("Sparar …") : saveError !== null ? t("Ej sparat") : STATES[view.state] ?? view.state}
        </span>
        {saveError !== null ? <button type="button" onClick={() => void save()}>{t("Spara igen")}</button> : null}
        {drawing.proposal ? <span className="liten">{t("Rita om motorns förslag för att spara det som stationens spårplan.")}</span> : null}
        <span className="tm-fyll" />
        {unconfirmed ? (
          <div className="rad rita-granskning">
            <ReviewOne items={remaining} pick={pick} />
            <button type="button" className="gul-knapp" onClick={() => commit(changed(state, confirmAll(drawing)))}>
              {t("Bekräfta förslaget ({unconfirmed})", { unconfirmed })}
            </button>
          </div>
        ) : null}
        <button type="button" className="lank" disabled={busy || saving || (view.state !== "draft" && saveError === null)} onClick={() => void forget()}>
          {t("Släng utkastet")}
        </button>
        <button type="button" className="primar" disabled={busy || saving || saveError !== null || view.state !== "draft" || blocking > 0} onClick={() => void use()}>
          {t("Använd ritningen")}
        </button>
      </div>
      {!panel ? (
        <details className="rita-tips">
          <summary>{t("Så använder du")} {TOOLS.find(t => t.tool === tool)?.label} {t("och tangentbordet")}</summary>
          <p>{t("{tip} Förstora och välj Flytta vy för att dra ritningen utan att ändra den.", { tip })}</p>
          <p id="rita-tangenter">
            {t("Gå till rutnätet med Tab. Flytta med piltangenterna och använd verktyget med Enter. För ett spår, tryck Enter i början och slutet. I Markera går Page Down och Page Up mellan växlar. Välj fler med Skift och Enter. Escape avbryter och avmarkerar.")}
          </p>
        </details>
      ) : null}
      <div className="rita-listor" inert={locked}>
        {!panel ? <LeversView drawing={drawing} selected={selected} act={act} pick={pick} /> : null}
        {current && <RoutesView routes={view.route_list ?? []} counts={view.routes} chosen={route} onChoose={setRoute} />}
      </div>
      {underlay ? (
        <figure className="ladda-underlag rita-underlag">
          <img src={underlay} alt={t("Den uppladdade ritningen, uträtad")} />
          <figcaption className="liten">
            {t("Underlaget: ritningen som TrainMeet CAD läste den.")}{" "}
            <button type="button" className="lank" onClick={() => setUnderlay(null)}>
              {t("Dölj")}
            </button>
          </figcaption>
        </figure>
      ) : null}
    </div>
  );
}

/** TKL94. A yellow suggestion can be confirmed in bulk. A lost connection cannot. */
export function MissingLinks({ missing, resolved, disabled, onChange }: {
  missing: string[];
  resolved: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  return (
    <fieldset className="ruta rita-saknas" disabled={disabled}>
      <legend>{t("Saknade kopplingar")}</legend>
      <p>{t("Spår har försvunnit ur CAD. Rita in det som ska vara kvar och granska sedan varje rad. Släng utkastet om du vill behålla den tidigare ritningen.")}</p>
      {missing.map((item) => (
        <label key={item}>
          <input
            type="checkbox"
            checked={resolved.includes(item)}
            onChange={(event) => onChange(event.target.checked ? [...resolved, item] : resolved.filter((r) => r !== item))}
          />
          <span><strong>{item}</strong> {t("· Jag har ersatt kopplingen eller godtar att den tas bort.")}</span>
        </label>
      ))}
    </fieldset>
  );
}

export type Way = "rita" | "upload" | "cad" | "jmri";
type Entry = { open: boolean; reason: string | null };

/** Från CAD is open where Ladda upp ritning is: the same TrainMeet CAD and the same login. */
export function cadWay(entry: Entry): Entry {
  return { open: entry.open, reason: entry.reason ? entry.reason.replace(t("Ladda upp ritning"), t("Från CAD")) : null };
}

/** The ways in (STUDIO-01): Rita, and Ladda upp ritning and Från CAD when TKL reaches TrainMeet
 * CAD with a login with TrainMeet ID; grey with the reason otherwise, and Rita still works (CAD6). */
export function WaysIn({ way, entry, cad = cadWay(entry), blocked = false, onWay }: { way: Way; entry: Entry; cad?: Entry; blocked?: boolean; onWay: (way: Way) => void }) {
  return (
    <>
      <nav className="rita-vagar" aria-label={t("Väg in")}>
        <button type="button" aria-pressed={way === "rita"} disabled={blocked && way !== "rita"} onClick={() => onWay("rita")}>
          {t("Rita")}
        </button>
        <button type="button" aria-pressed={way === "upload"} disabled={blocked || !entry.open} title={entry.reason ?? undefined} onClick={() => onWay("upload")}>
          {t("Ladda upp ritning")}
        </button>
        <button type="button" aria-pressed={way === "cad"} disabled={blocked || !cad.open} title={cad.reason ?? undefined} onClick={() => onWay("cad")}>
          {t("Från CAD")}
        </button>
        <AnyRailLink available={entry.open} />
        <button type="button" aria-pressed={way === "jmri"} disabled={blocked} onClick={() => onWay("jmri")}>
          JMRI
        </button>
      </nav>
      {!entry.open && entry.reason ? <p className="liten ladda-gra">{entry.reason}</p> : null}
    </>
  );
}

function switchAt(model: FullModel, at: Cell): Ref[] {
  const g = geometry(model);
  for (const s of model.switches) {
    const c = g.cells.get(s.node);
    if (c && Math.abs(c[0] - at[0]) < 1e-3 && Math.abs(c[1] - at[1]) < 1e-3) return [{ kind: "switch", id: s.number }];
  }
  return [];
}

/** The checks: problems first, then what is good to know. A finding about an object selects
 * it in the drawing (RS7). */
export function FindingsView({ findings, onPick }: { findings: Finding[]; onPick: (ref: Ref | null) => void }) {
  const problems = findings.filter((f) => f.problem);
  const notes = findings.filter((f) => !f.problem);
  const item = (f: Finding) => {
    const ref = refOf(f.target);
    return (
      <li key={f.text}>
        {ref ? (
          <button type="button" className="lank" data-target={`${ref.kind}:${ref.id}`} onClick={() => onPick(ref)}>
            {f.text}
          </button>
        ) : (
          f.text
        )}
      </li>
    );
  };
  return (
    <section className="kolumn" aria-label={t("Kontroller")}>
      <h2>{t("Att göra")} <span className={problems.length ? "rita-felantal" : "ok"}>{problems.length}</span></h2>
      {problems.length ? (
        <>
          <h3>{t("Problem · ritningen kan inte användas än")}</h3>
          <ul className="problem">{problems.map(item)}</ul>
        </>
      ) : (
        <p className="ok">{t("Inga problem: ritningen kan användas.")}</p>
      )}
      {notes.length ? (
        <>
          <h3>{t("Att veta · stoppar inte")}</h3>
          <ul className="noter">{notes.map(item)}</ul>
        </>
      ) : null}
    </section>
  );
}

// --- The drawing on the grid ----------------------------------------------------------------

type CanvasProps = {
  drawing: FullDrawing;
  circuits: TrackCircuit[];
  selected: Ref[];
  route: Route | null;
  tool: Tool;
  zoom?: number;
  pan?: boolean;
  onPick?: (refs: Ref[], add: boolean) => void;
  onTool?: (at: Cell) => void;
  onDraw?: (from: Cell, to: Cell) => void;
  onMove?: (node: string, to: Cell) => void;
  onBend?: (piece: string, from: Cell, to: Cell) => void;
};

const refFrom = (text: string | null | undefined): Ref | null => {
  if (!text) return null;
  const at = text.indexOf(":");
  return at > 0 ? (refOf({ kind: text.slice(0, at), id: text.slice(at + 1) }) as Ref | null) : null;
};

/** The drawing in SVG on the grid, in the template's way: the switch's
 * number by its knot, the signal's lamp beside the track pointing the way it applies, a short
 * stroke for a boundary, a thick bar for a buffer stop, the exit's name in a box, one label per
 * track circuit, and a red dot where a track ends in the air (RS7). */
export function Canvas({ drawing, circuits, selected, route, tool, zoom = 0, pan = false, onPick, onTool, onDraw, onMove, onBend }: CanvasProps) {
  const model = drawing.model;
  const { dx, dy } = model.panel.grid;
  const u = Math.min(dx, dy);
  const g = useMemo(() => geometry(model), [model]);
  const box = useMemo(() => extent(model, g), [model, g]);
  const loose = useMemo(() => new Set(looseEnds(model)), [model]);
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [cursor, setCursor] = useState<Cell | null>(null);
  const [anchor, setAnchor] = useState<Cell | null>(null);
  const pointer = useRef<SVGCircleElement>(null);
  const grid = useId();
  const hereId = useId();
  const objects = cursor ? objectsAt(model, g, cursor) : [];
  useEffect(() => {
    if (cursor && svg.current === document.activeElement) {
      pointer.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [cursor, zoom]);
  useEffect(() => { setAnchor(null); setDrag(null); }, [tool, drawing, pan]);
  const keyDown = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      setAnchor(null);
      setDrag(null);
      return;
    }
    const at: Cell = cursor ?? [0, 0];
    const moved = moveCursor(model, g, box, at, event.key);
    if (moved) {
      event.preventDefault();
      setCursor(moved);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (event.repeat) return;
    const point = snapPoint(g, at);
    if (tool === "track") {
      if (!anchor) setAnchor(point);
      else {
        const to = snapStraight(anchor, point);
        onDraw?.(anchor, to);
        setCursor(to);
        setAnchor(null);
      }
    } else if (tool === "select") {
      const current = objects.findIndex(r => selected.some(item => item.kind === r.kind && item.id === r.id));
      const picked = objects[current + 1] ?? objects[0];
      onPick?.(picked ? [picked] : [], event.shiftKey && picked?.kind === "switch");
    } else onTool?.(point);
  };
  const lit = new Set(route?.pieces ?? []);
  const chosen = { nodes: new Set<string>(), pieces: new Set<string>() };
  for (const ref of selected) {
    const found = litBy(model, ref, circuits);
    found.nodes.forEach((n) => chosen.nodes.add(n));
    found.pieces.forEach((p) => chosen.pieces.add(p));
  }
  const selectedSignals = new Set(selected.filter((r) => r.kind === "signal").map((r) => r.id));
  const cellOf = (event: ReactPointerEvent): Cell | null => {
    const found = svg.current;
    const matrix = found?.getScreenCTM?.();
    if (!found || !matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return [point.x / dx, point.y / dy];
  };
  const snapped = (c: Cell): Cell => [Math.round(c[0]), Math.round(c[1])];
  const down = (event: ReactPointerEvent<SVGSVGElement>) => {
    const at = cellOf(event);
    if (!at || event.button !== 0) return;
    setCursor(null);
    setAnchor(null);
    const ref = refFrom((event.target as Element).closest?.("[data-ref]")?.getAttribute("data-ref"));
    if (tool === "track") {
      const from = snapPoint(g, at);
      setDrag({ kind: "track", from, to: from });
    } else if (tool === "select") {
      if (ref?.kind === "node" && model.panel.nodes[ref.id]) setDrag({ kind: "node", node: ref.id, to: g.cells.get(ref.id)!, moved: false });
      else if (ref?.kind === "piece") setDrag({ kind: "bend", piece: ref.id, from: snapPoint(g, at), to: snapped(at), moved: false });
      const picked = ref?.kind === "node" ? selectedNode(model, ref.id) : ref;
      onPick?.(picked ? [picked] : [], event.shiftKey && picked?.kind === "switch");
    } else {
      onTool?.(snapPoint(g, at));
    }
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const at = cellOf(event);
    if (!at || !drag) return;
    if (drag.kind === "track") setDrag({ ...drag, to: snapStraight(drag.from, at) });
    else {
      const to = snapped(at);
      const from = drag.kind === "node" ? g.cells.get(drag.node)! : drag.from;
      setDrag({ ...drag, to, moved: drag.moved || to[0] !== Math.round(from[0]) || to[1] !== Math.round(from[1]) });
    }
  };
  const up = () => {
    if (drag?.kind === "track" && (drag.to[0] !== drag.from[0] || drag.to[1] !== drag.from[1])) onDraw?.(drag.from, drag.to);
    if (drag?.kind === "node" && drag.moved) onMove?.(drag.node, drag.to);
    if (drag?.kind === "bend" && drag.moved) onBend?.(drag.piece, drag.from, drag.to);
    setDrag(null);
  };
  const px = (c: Cell): [number, number] => [c[0] * dx, c[1] * dy];
  const line = (cells: Cell[]) => cells.map((c) => px(c).map((v) => Math.round(v * 100) / 100).join(",")).join(" ");
  const routeColour = route?.kind === "shunting" ? "vaxling" : "tagvag";
  return (
    <div
      className="rita-ram"
      data-pan={pan}
      role={pan ? "region" : undefined}
      aria-label={pan ? t("Flytta vyn med piltangenterna eller dra") : undefined}
      tabIndex={pan ? 0 : undefined}
      onPointerDown={event => {
        if (pan && event.pointerType === "mouse" && event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (pan && event.pointerType === "mouse" && event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.scrollBy(-event.movementX, -event.movementY);
        }
      }}
    >
      <svg
        ref={svg}
        className={`rita-rutnat verktyg-${tool}`}
        viewBox={`${box.x * dx} ${box.y * dy} ${box.width * dx} ${box.height * dy}`}
        data-dx={dx}
        data-dy={dy}
        role={pan ? "img" : "application"}
        aria-label={t("Ritningen på rutnätet")}
        aria-describedby={pan ? undefined : `rita-tangenter ${hereId}`}
        tabIndex={pan ? undefined : 0}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setCursor([0, 0]);
        }}
        onKeyDown={pan ? undefined : keyDown}
        onBlur={() => { setAnchor(null); setCursor(null); }}
        onPointerCancel={() => setDrag(null)}
        onPointerDown={pan ? undefined : down}
        onPointerMove={pan ? undefined : move}
        onPointerUp={pan ? undefined : up}
        width={zoom ? box.width * dx * (CELL_ON_SCREEN / u) * zoom / 100 : "100%"}
        height={zoom ? box.height * dy * (CELL_ON_SCREEN / u) * zoom / 100 : undefined}
        style={{ fontSize: 0.5 * u }}
      >
        <rect x={box.x * dx} y={box.y * dy} width={box.width * dx} height={box.height * dy} className="papper" />
        <defs>
          <pattern id={grid} width={dx} height={dy} patternUnits="userSpaceOnUse" x={-dx / 2} y={-dy / 2}>
            <circle cx={dx / 2} cy={dy / 2} r={u * 0.05} fill="#3f4955" />
          </pattern>
        </defs>
        <rect x={box.x * dx} y={box.y * dy} width={box.width * dx} height={box.height * dy} fill={`url(#${grid})`} />
        {model.panel.turntable ? <circle className="skiva" cx={px(g.cells.get(model.panel.turntable.node) ?? [0, 0])[0]} cy={px(g.cells.get(model.panel.turntable.node) ?? [0, 0])[1]} r={model.panel.turntable.radius} strokeWidth={0.08 * u} /> : null}
        <g className="spar">
          {[...g.paths].map(([piece, path]) => (
            <g key={piece} data-ref={`piece:${piece}`} className={`${chosen.pieces.has(piece) ? "vald" : ""}${assumed(model.pieces.find((p) => p.id === piece)?.origin) ? " antagen" : ""}`}>
              <polyline className="traff" points={line(path)} strokeWidth={0.7 * u} />
              <polyline className="linje" data-piece={piece} points={line(path)} strokeWidth={0.15 * u} />
            </g>
          ))}
        </g>
        <g className={`vag-linje ${routeColour}`} strokeWidth={0.22 * u}>
          {[...g.paths].filter(([piece]) => lit.has(piece)).map(([piece, path]) => (
            <polyline key={piece} data-lit={piece} points={line(path)} />
          ))}
        </g>
        {model.nodes.map((node) => {
          const c = g.cells.get(node.id);
          if (!c) return null;
          const [x, y] = px(c);
          const pieces = g.touching.get(node.id) ?? [];
          const dir = direction(model, g, pieces[0], node.id);
          const across: [number, number] = [-dir[1], dir[0]];
          const pinned = !!model.panel.nodes[node.id];
          const isLoose = loose.has(node.id);
          const sw = model.switches.find((s) => s.node === node.id);
          const derailer = model.derailers.find((x) => x.node === node.id);
          const exit = model.line_exits.find((e) => e.node === node.id);
          const yellow = assumed(sw?.origin) || assumed(exit?.origin);
          return (
            <g key={node.id} data-ref={`node:${node.id}`} data-node={node.id} className={`nod ${node.type}${chosen.nodes.has(node.id) ? " vald" : ""}${yellow ? " antagen" : ""}`}>
              {node.type === "block_boundary" ? <line className="streck" x1={x - across[0] * 0.3 * u} y1={y - across[1] * 0.3 * u} x2={x + across[0] * 0.3 * u} y2={y + across[1] * 0.3 * u} strokeWidth={0.08 * u} /> : null}
              {derailer ? (
                <g className="sparr" data-ref={`derailer:${derailer.number}`} data-derailer={derailer.number}>
                  <title>{t("Spårspärr {number}", { number: derailer.number })}</title>
                  <line x1={x - across[0] * 0.3 * u} y1={y - across[1] * 0.3 * u} x2={x + across[0] * 0.3 * u} y2={y + across[1] * 0.3 * u} strokeWidth={0.16 * u} />
                  <text className="vaxelnummer" x={x + Math.abs(across[0]) * 0.7 * u} y={y + Math.abs(across[1]) * 0.85 * u + 0.15 * u} textAnchor={Math.abs(across[0]) > 0.5 ? "start" : "middle"}>
                    {derailer.number}
                  </text>
                  <circle className="traff" cx={x} cy={y} r={0.4 * u} />
                </g>
              ) : null}
              {node.type === "buffer_stop" ? <line className="stoppbock" x1={x - across[0] * 0.35 * u} y1={y - across[1] * 0.35 * u} x2={x + across[0] * 0.35 * u} y2={y + across[1] * 0.35 * u} strokeWidth={0.2 * u} /> : null}
              {exit && (
                <ExitMark
                  exit={exit} x={x} y={y} dir={dir} u={u}
                  bounds={[box.x * dx, box.y * dy, (box.x + box.width) * dx, (box.y + box.height) * dy]}
                />
              )}
              {model.line_places
                .filter((p) => (p.kind === "halt" && p.node === node.id) || (p.kind === "junction" && sw?.number === p.switch))
                .map((place) => {
                  const width = Math.max(1.8, place.name.length * 0.32) * u;
                  const chosenPlace = selected.some((r) => r.kind === "line_place" && (r.id === place.id || r.id === place.name));
                  return (
                    <g key={place.id} className={`linjeplats${chosenPlace ? " vald" : ""}`} data-ref={`line_place:${place.id}`} data-line-place={place.id}>
                      <title>{`${place.kind === "halt" ? t("Hållplats") : t("Förgrening")} ${place.name}`}</title>
                      <rect x={x - width / 2} y={y - 1.55 * u} width={width} height={0.7 * u} rx={0.2 * u} />
                      <text x={x} y={y - 1.05 * u} textAnchor="middle">
                        {place.name}
                      </text>
                    </g>
                  );
                })}
              {sw ? (
                <text className="vaxelnummer" data-ref={`node:${node.id}`} x={x} y={y + (sw.diverging && (g.paths.get(sw.diverging)?.some((p) => p[1] < c[1]) ?? false) ? 0.94 * u : -0.59 * u)} textAnchor="middle">
                  {sw.number}
                </text>
              ) : null}
              <circle className="traff" cx={x} cy={y} r={0.4 * u} />
              {isLoose ? (
                <circle className="knut los" cx={x} cy={y} r={0.24 * u} data-loose="ja" />
              ) : sw || (pinned && node.type === "joint") ? (
                <circle className="knut egen" cx={x} cy={y} r={0.15 * u} />
              ) : chosen.nodes.has(node.id) ? (
                <circle className="knut" cx={x} cy={y} r={0.12 * u} />
              ) : null}
              {chosen.nodes.has(node.id) ? <circle className="ring" cx={x} cy={y} r={0.47 * u} strokeWidth={0.09 * u} /> : null}
            </g>
          );
        })}
        {model.signals.map((s) => {
          const c = g.cells.get(s.node);
          if (!c) return null;
          const back = direction(model, g, s.approach, s.node);
          return <SignalMark key={s.name} name={s.name} type={s.type} at={px(c)} toward={[-back[0], -back[1]]} u={u} chosen={selectedSignals.has(s.name)} yellow={assumed(s.origin)} />;
        })}
        {circuits.map((circuit) => {
          const middle = circuit.pieces[Math.floor(circuit.pieces.length / 2)];
          const path = middle ? g.paths.get(middle) : undefined;
          if (!path) return null;
          const [a, b] = [path[0]!, path[path.length - 1]!];
          const [x, y] = px([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
          const text = circuit.name;
          const w = (0.32 * text.length + 0.5) * u;
          return (
            <g key={circuit.name} className="blocketikett" data-ref={`circuit:${circuit.name}`}>
              <rect x={x - w / 2} y={y - 0.37 * u} width={w} height={0.74 * u} rx={0.12 * u} />
              <text x={x} y={y + 0.18 * u} textAnchor="middle">
                {text}
              </text>
            </g>
          );
        })}
        {model.station_tracks.map((track) => {
          const middle = (track.pieces ?? [])[Math.floor((track.pieces ?? []).length / 2)];
          const path = middle ? g.paths.get(middle) : undefined;
          if (!path) return null;
          const [a, b] = [path[0]!, path[path.length - 1]!];
          const [x, y] = px([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
          const width = Math.max(0.9, 0.32 * track.id.length + 0.4) * u;
          return (
            <g key={track.id} className="sparbeteckning" data-ref={`piece:${middle}`}>
              <rect x={x - width / 2} y={y - 1.4 * u} width={width} height={0.8 * u} rx={0.1 * u} />
              <text x={x} y={y - 0.83 * u} textAnchor="middle">
                {track.id}
              </text>
            </g>
          );
        })}
        {drag?.kind === "track" ? <polyline className="forslag" points={line([drag.from, drag.to])} strokeWidth={0.12 * u} /> : null}
        {drag && drag.kind !== "track" && drag.moved ? <circle className="forslag-punkt" cx={drag.to[0] * dx} cy={drag.to[1] * dy} r={0.25 * u} /> : null}
        {anchor && cursor ? <polyline className="forslag" points={line([anchor, snapStraight(anchor, cursor)])} strokeWidth={0.12 * u} /> : null}
        {cursor && <circle ref={pointer} className="rita-markor" cx={cursor[0] * dx} cy={cursor[1] * dy} r={u * 0.5} />}
      </svg>
      <span className="rita-plats" id={hereId} role="status">
        {cursor ? t("Kolumn {v}, rad {v2}. {v3}", { v: cursor[0], v2: cursor[1], v3: objects.map(objectLabel).join(", ") }) : ""}
        {anchor ? t(" Välj spårets andra ände.") : ""}
      </span>
    </div>
  );
}

function direction(model: FullModel, g: Geometry, piece: string | undefined, node: string): [number, number] {
  const path = piece ? g.paths.get(piece) : undefined;
  const found = model.pieces.find((p) => p.id === piece);
  if (!path || path.length < 2 || !found) return [1, 0];
  const [a, b] = found.start === node ? [path[0]!, path[1]!] : [path[path.length - 1]!, path[path.length - 2]!];
  const vx = (b[0] - a[0]) * model.panel.grid.dx;
  const vy = (b[1] - a[1]) * model.panel.grid.dy;
  const size = Math.hypot(vx, vy) || 1;
  return [vx / size, vy / size];
}

/** Free-text exits may be longer than a grid cell. Keep the name by its
 * track, with the full text available in the inspector and on hover. */
function ExitMark({ exit, x, y, dir, u, bounds }: {
  exit: FullModel["line_exits"][number];
  x: number;
  y: number;
  dir: [number, number];
  u: number;
  bounds: [number, number, number, number];
}) {
  const [left, top, right, bottom] = bounds;
  const label = exit.neighbour ? `${exit.id} · ${exit.neighbour}` : exit.id;
  const letters = Array.from(label);
  const text = letters.length > 15 ? letters.slice(0, 14).join("") + "…" : label;
  const width = Math.max(1.5, 0.28 * Math.min(letters.length, 15) + 0.5) * u;
  const cx = Math.max(left + width / 2, Math.min(right - width / 2, x - dir[0] * (width / 2 + 0.85 * u)));
  const cy = Math.max(top + 0.45 * u, Math.min(bottom - 0.45 * u, y - dir[1] * u));
  return (
    <g className="utfart" data-ref={`exit:${exit.id}`}>
      <title>{label}</title>
      <line x1={x} y1={y} x2={cx} y2={cy} strokeWidth={0.1 * u} />
      <rect x={cx - width / 2} y={cy - 0.4 * u} width={width} height={0.8 * u} rx={0.4 * u} />
      <text x={cx} y={cy + 0.16 * u} fontSize={0.45 * u} textAnchor="middle">{text}</text>
    </g>
  );
}

/** A signal as the template draws it: a mast beside the track, on the left of the way it
 * applies, and its lamp pointing that way. Hsi a filled lamp, Fsi a hollow one, Hdvsi both, Dvsi
 * a triangle, the stop lamp a red square, so that it is never taken for a loose end's dot. */
function SignalMark({ name, type, at, toward, u, chosen, yellow }: { name: string; type: SignalType; at: [number, number]; toward: [number, number]; u: number; chosen: boolean; yellow: boolean }) {
  const left: [number, number] = [toward[1], -toward[0]];
  const foot: [number, number] = [at[0] + left[0] * 0.15 * u, at[1] + left[1] * 0.15 * u];
  const top: [number, number] = [at[0] + left[0] * 0.65 * u, at[1] + left[1] * 0.65 * u];
  const lamp: [number, number] = [top[0] + toward[0] * 0.28 * u, top[1] + toward[1] * 0.28 * u];
  const label: [number, number] = [at[0] + left[0] * 1.15 * u, at[1] + left[1] * 1.15 * u + 0.15 * u];
  const r = 0.17 * u;
  const tri = [
    [lamp[0] + toward[0] * r * 1.4, lamp[1] + toward[1] * r * 1.4],
    [lamp[0] - toward[0] * r + left[0] * r, lamp[1] - toward[1] * r + left[1] * r],
    [lamp[0] - toward[0] * r - left[0] * r, lamp[1] - toward[1] * r - left[1] * r],
  ];
  return (
    <g className={`signal ${type}${chosen ? " vald" : ""}${yellow ? " antagen" : ""}`} data-ref={`signal:${name}`} data-signal={name}>
      <title>{`${SIGNAL_NAMES[type] ?? type} ${name}`}</title>
      <polyline className="mast" points={`${foot[0]},${foot[1]} ${top[0]},${top[1]} ${lamp[0]},${lamp[1]}`} strokeWidth={0.06 * u} />
      {type === "dvsi" ? <polygon className="lykta" points={tri.map((p) => p.join(",")).join(" ")} /> : null}
      {type === "hsi" || type === "hdvsi" ? <circle className="lykta" cx={lamp[0]} cy={lamp[1]} r={r} /> : null}
      {type === "stop_lamp" ? <rect className="lykta" x={lamp[0] - r} y={lamp[1] - r} width={2 * r} height={2 * r} /> : null}
      {type === "fsi" || type === "hdvsi" ? <circle className="lykta ihalig" cx={lamp[0] + toward[0] * (type === "hdvsi" ? 2.2 * r : 0)} cy={lamp[1] + toward[1] * (type === "hdvsi" ? 2.2 * r : 0)} r={r} strokeWidth={0.05 * u} /> : null}
      <circle className="traff" cx={lamp[0]} cy={lamp[1]} r={0.45 * u} />
      <text x={label[0]} y={label[1]} textAnchor="middle">
        {name}
      </text>
    </g>
  );
}

// --- The selected object -------------------------------------------------------------------------

type Act = (change: (d: FullDrawing) => FullDrawing, select?: (d: FullDrawing) => Ref[]) => void;

/** Some short pieces have no free grid cell for the keyboard cursor. */
function ReviewOne({ items, pick }: { items: Ref[]; pick: (ref: Ref) => void }) {
  const [selected, setSelected] = useState("");
  const key = (item: Ref) => `${item.kind}:${item.id}`;
  const target = items.find(item => key(item) === selected) ?? items[0]!;
  const show = () => {
    pick(target);
    requestAnimationFrame(() => {
      const confirm = document.querySelector<HTMLButtonElement>(".rita-inspektor .gul-rad button");
      confirm?.focus({ preventScroll: true });
      confirm?.scrollIntoView({ block: "center" });
    });
  };
  return (
    <div className="rita-granska">
      <select aria-label={t("Välj förslag att granska")} value={key(target)} onChange={event => setSelected(event.target.value)}>
        {items.map(item => <option key={key(item)} value={key(item)}>{objectLabel(item)}</option>)}
      </select>
      <button type="button" onClick={show}>{t("Visa förslaget")}</button>
    </div>
  );
}

/** A text field that changes the drawing when it is left or Enter is pressed. */
function Field({ label, value, onSave, mono = false }: { label: string; value: string; onSave: (value: string) => void; mono?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = () => {
    if (text !== value) onSave(text);
  };
  return (
    <label>
      {label}
      <input className={mono ? "tm-mono" : undefined} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === "Enter" && done()} />
    </label>
  );
}

function Inspector({ drawing, circuits, selected, act, pick }: { drawing: FullDrawing; circuits: TrackCircuit[]; selected: Ref[]; act: Act; pick: (ref: Ref | null) => void }) {
  const model = drawing.model;
  const switches = selected.filter((r) => r.kind === "switch");
  if (switches.length > 1) {
    const parts = switches.flatMap((r) => {
      const sw = model.switches.find((s) => s.number === r.id);
      return sw ? partsOf(sw) : [];
    });
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Markerat · växel {v}", { v: switches.map(s => s.id).join(", ") })}</h2>
        <p className="liten">{t("Med en gemensam spak läggs växlarna om tillsammans.")}</p>
        <button
          type="button"
          className="primar"
          onClick={() => {
            let id = "";
            act(
              (d) => {
                const made = joinTogether(d, parts);
                id = made.id;
                return made.drawing;
              },
              () => [{ kind: "lever", id }],
            );
          }}
        >
          {t("Lägg tillsammans ({v})", { v: parts.join(", ") })}
        </button>{" "}
        <button type="button" onClick={() => pick(null)}>{t("Avmarkera")}</button>
      </section>
    );
  }
  const ref = selected[0];
  if (!ref) {
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Inget valt")}</h2>
        <p className="liten">{t("Välj ett spår, en växel, en signal eller en utfart med Markera, eller klicka på ett problem nedanför.")}</p>
      </section>
    );
  }
  const approve = (
    <p className="gul-rad">
      {t("Granska {objectLabel}.", { objectLabel: objectLabel(ref) })}{" "}
      <button type="button" onClick={event => {
        const status = event.currentTarget.closest(".rita")?.querySelector(".rita-status");
        act(d => confirm(d, ref));
        // The button disappears after approval. Keep the keyboard in the review.
        if (event.detail === 0) requestAnimationFrame(() => {
          const next = status?.querySelector<HTMLElement>(".rita-granska select") ??
            status?.querySelector<HTMLElement>('[role="status"]');
          next?.focus({ preventScroll: true });
          next?.scrollIntoView({ block: "center" });
        });
      }}>
        {t("Bekräfta")}
      </button>
    </p>
  );
  const remove = (
    <button type="button" className="fara" onClick={() => act((d) => removeAt(d, ref), () => [])}>
      {t("Ta bort")}
    </button>
  );
  if (ref.kind === "line_place") {
    const place = model.line_places.find((p) => p.id === ref.id || p.name === ref.id);
    if (!place) return null;
    const word = place.kind === "halt" ? t("Hållplats") : t("Förgrening");
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{word} {place.name}</h2>
        <p className="liten">{t("En egen driftplats som stationens TKL styr. En tågväg ut slutar här och inte längre; klareringen gäller utanför (TKL78).")}</p>
        <Field label={t("Namn")} value={place.name} onSave={(v) => act((d) => renameLinePlace(d, place.id, v))} />
        <Field label={t("Signatur")} value={place.code ?? ""} onSave={(v) => act((d) => setLinePlaceCode(d, place.id, v))} />
        {place.kind === "junction" ? <p className="liten">{t("Växel")} {place.switch}{t(". Benen är {v}.", { v: (place.legs ?? []).map((l) => `${l.name} (${l.position})`).join(" och ") || t("inte satta") })}</p> : null}
        <div className="rad">{remove}</div>
      </section>
    );
  }
  if (ref.kind === "derailer") {
    const derailer = model.derailers.find((x) => x.number === ref.id);
    if (!derailer) return null;
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Spårspärr {number}", { number: derailer.number })}</h2>
        <Field label={t("Nummer")} value={derailer.number} mono onSave={(v) => act((d) => renameDerailer(d, derailer.number, v), () => [{ kind: "derailer", id: v.trim() }])} />
        <p className="liten">{t("På när den skyddar en väg bredvid, av när en väg går över den (TKL129). Numret är LocoNet-adressen som förval, som för en växel.")}</p>
        <label>
          {t("Läggs av")}
          <select aria-label={t("Läggs av")} value={derailer.control ?? "tkl"} onChange={(e) => act((d) => setDerailerControl(d, derailer.number, e.target.value as SwitchControl))}>
            {controlLabels().map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="rad">{remove}</div>
      </section>
    );
  }
  if (ref.kind === "switch") {
    const sw = model.switches.find((s) => s.number === ref.id);
    if (!sw) return null;
    const plain = sw.type === "ordinary" || sw.type === "y";
    const lever = model.levers.find((l) => partsOf(sw).some((p) => p in l.plus || p in l.minus));
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Växel {number}", { number: sw.number })}</h2>
        {assumed(sw.origin) ? approve : null}
        <Field label={t("Nummer")} value={sw.number} mono onSave={(v) => act((d) => renameSwitch(d, sw.node, v), (d) => [{ kind: "switch", id: d.model.switches.find((s) => s.node === sw.node)?.number ?? v }])} />
        {plain ? (
          <Field
            label={t("LocoNet-adress")}
            value={sw.address ? String(sw.address.number) : ""}
            mono
            onSave={(v) => act((d) => setSwitchAddress(d, sw.node, v.trim() ? Number.parseInt(v, 10) : null), (d) => [{ kind: "switch", id: d.model.switches.find((s) => s.node === sw.node)?.number ?? sw.number }])}
          />
        ) : null}
        <p className="liten">{t("Numret är LocoNet-adressen som förval och går att byta (STUDIO-19).")}</p>
        <label>
          {t("Typ")}
          <select aria-label={t("Typ")} value={sw.type} onChange={(e) => act((d) => setSwitchType(d, sw.node, e.target.value as SwitchType), (d) => [{ kind: "switch", id: d.model.switches.find((s) => s.node === sw.node)?.number ?? sw.number }])}>
            {(plain ? switchLabels().slice(0, 2) : [...switchLabels().slice(2), ["crossing", t("Korsning utan växel")] as [SwitchType, string]]).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {plain ? (
          <>
            <label>
              {t("Läggs av")}
              <select aria-label={t("Läggs av")} value={sw.control ?? "tkl"} onChange={(e) => act((d) => setControl(d, sw.node, e.target.value as SwitchControl))}>
                {controlLabels().map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => act((d) => swapLegs(d, sw.node))}>
              {t("Byt rakt och avvikande")}
            </button>
          </>
        ) : null}
        {lever ? (
          <p className="liten">
            {t("På spaken")}{" "}
            <button type="button" className="lank" onClick={() => pick({ kind: "lever", id: lever.id })}>
              {lever.id}
            </button>
          </p>
        ) : null}
        <div className="rad">{remove}</div>
      </section>
    );
  }
  if (ref.kind === "signal") {
    const signal = model.signals.find((s) => s.name === ref.id);
    if (!signal) return null;
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>Signal {signal.name}</h2>
        {assumed(signal.origin) ? approve : null}
        <Field label={t("Namn")} value={signal.name} mono onSave={(v) => act((d) => renameSignal(d, signal.name, v), () => [{ kind: "signal", id: v.trim() }])} />
        <label>
          {t("Typ")}
          <select aria-label={t("Typ")} value={signal.type} onChange={(e) => act((d) => setSignal(d, signal.name, { type: e.target.value as SignalType, lamps: e.target.value === "hsi" ? 2 : null }))}>
            {signalLabels().map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {signal.type === "hsi" ? (
          <label>
            {t("Lyktor")}
            <select aria-label={t("Lyktor")} value={signal.lamps ?? 2} onChange={(e) => act((d) => setSignal(d, signal.name, { lamps: Number(e.target.value) }))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  Hsi {n}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="kryss">
          <input type="checkbox" checked={signal.planned} onChange={(e) => act((d) => setSignal(d, signal.name, { planned: e.target.checked }))} />
          {t("Planerad, finns inte än")}
        </label>
        <div className="rad">
          <button type="button" onClick={() => act((d) => flipSignal(d, signal.name))}>
            {t("Vänd riktningen")}
          </button>
          {remove}
        </div>
      </section>
    );
  }
  if (ref.kind === "exit") {
    const line = model.line_exits.find((e) => e.id === ref.id);
    if (!line) return null;
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Linjeutfart {id}", { id: line.id })}</h2>
        {assumed(line.origin) ? approve : null}
        <Field label="Id" value={line.id} mono onSave={(v) => act((d) => renameExit(d, line.id, v), () => [{ kind: "exit", id: v.trim() }])} />
        <Field label={t("Grannstation")} value={line.neighbour ?? ""} onSave={(v) => act((d) => renameExit(d, line.id, line.id, v))} />
        <p className="liten">{t("Grannen behövs inte: utfarten kopplas till en sträcka per träff (H26).")}</p>
        <div className="rad">{remove}</div>
      </section>
    );
  }
  if (ref.kind === "circuit") {
    const circuit = circuits.find((c) => c.name === ref.id);
    if (!circuit) return null;
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Spårledning {name}", { name: circuit.name })}</h2>
        <Field label={t("Namn")} value={circuit.name} mono onSave={(v) => act((d) => renameCircuit(d, circuit.pieces, v), () => [{ kind: "circuit", id: v.trim() }])} />
        <p className="liten">{t("Spårledningarna räknas fram mellan blockstrecken och signalerna; namnet följer spåret och riktningen tills du byter det (STUDIO-19).")}</p>
      </section>
    );
  }
  if (ref.kind === "lever") return <section className="ruta rita-inspektor" aria-label={t("Valt")}><h2>{t("Spak {id}", { id: ref.id })}</h2><p className="liten">{t("Se Spakar nedanför.")}</p></section>;
  if (ref.kind === "piece") {
    const piece = model.pieces.find((p) => p.id === ref.id);
    if (!piece) return null;
    const track = model.station_tracks.find((t) => (t.pieces ?? []).includes(piece.id));
    const circuit = circuits.find((c) => c.pieces.includes(piece.id));
    return (
      <section className="ruta rita-inspektor" aria-label={t("Valt")}>
        <h2>{t("Spår{v}", { v: track ? ` ${track.id}` : "" })}</h2>
        {assumed(piece.origin) ? approve : null}
        {track ? (
          <>
            <Field label={t("Stationsspår, id")} value={track.id} mono onSave={(v) => act((d) => renameStationTrack(d, track.id, v, track.label === `Spår ${track.id}` ? t("Spår {v}", { v: v.trim() }) : track.label))} />
            <Field label={t("Etikett")} value={track.label} onSave={(v) => act((d) => renameStationTrack(d, track.id, track.id, v))} />
            <button type="button" onClick={() => act((d) => unmarkStationTrack(d, track.id))}>
              {t("Inte stationsspår")}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => act((d) => markStationTrack(d, piece.id))}>
            {t("Gör till stationsspår")}
          </button>
        )}
        {circuit ? (
          <p className="liten">
            {t("I spårledningen")}{" "}
            <button type="button" className="lank" onClick={() => pick({ kind: "circuit", id: circuit.name })}>
              {circuit.name}
            </button>
          </p>
        ) : null}
        <div className="rad">
          <button type="button" onClick={() => act((d) => straighten(d, piece.id))}>
            {t("Räta ut")}
          </button>
          {remove}
        </div>
      </section>
    );
  }
  const node = model.nodes.find((n) => n.id === ref.id);
  if (!node) return null;
  const ends = (geometry(model).touching.get(node.id) ?? []).length === 1;
  const at = geometry(model).cells.get(node.id) ?? [0, 0];
  return (
    <section className="ruta rita-inspektor" aria-label={t("Valt")}>
      <h2>{node.type === "buffer_stop" ? t("Stoppbock") : node.type === "block_boundary" ? t("Blockstreck") : ends ? t("Spårände") : t("Punkt")}</h2>
      {ends && node.type !== "buffer_stop" ? (
        <div className="rad">
          <button type="button" onClick={() => act((d) => placeBufferStop(d, at))}>
            {t("Sätt stoppbock")}
          </button>
          <button type="button" onClick={() => act((d) => placeLineExit(d, at).drawing)}>
            {t("Sätt linjeutfart")}
          </button>
        </div>
      ) : null}
      {node.type === "block_boundary" || node.type === "buffer_stop" ? <div className="rad">{remove}</div> : null}
    </section>
  );
}

/** Spakar: the levers with two or more switches (Lägg tillsammans), the parts that lie
 * reversed, and the switches each drags along in one position (STUDIO-34). */
function LeversView({ drawing, selected, act, pick }: { drawing: FullDrawing; selected: Ref[]; act: Act; pick: (ref: Ref | null) => void }) {
  const model = drawing.model;
  const [part, setPart] = useState("");
  const [when, setWhen] = useState<Position>("-");
  const [position, setPosition] = useState<Position>("-");
  const all = model.switches.filter((s) => s.control === "tkl").flatMap(partsOf);
  const sign = (p: Position) => (p === "+" ? t("+ (rakt)") : t("− (avvikande)"));
  return (
    <section className="ruta rita-spakar" aria-label={t("Spakar")}>
      <h2>{t("Spakar")}</h2>
      {model.levers.length ? null : <p className="liten">{t("Varje växel har sin egen spak. Välj två eller flera växlar med skift-klick och lägg dem tillsammans.")}</p>}
      {model.levers.map((lever) => {
        const own = ownParts(lever);
        const open = selected.some((r) => r.kind === "lever" && r.id === lever.id);
        return (
          <div key={lever.id} className={`spak${open ? " vald" : ""}`}>
            <div className="rad">
              <button type="button" className="lank tm-mono" onClick={() => pick({ kind: "lever", id: lever.id })}>
                {t("Spak {id}", { id: lever.id })}
              </button>
              <span className="tm-fyll" />
              <button type="button" className="lank" onClick={() => act((d) => removeAt(d, { kind: "lever", id: lever.id }), () => [])}>
                {t("Dela upp")}
              </button>
            </div>
            <ul>
              {own.map((p) => (
                <li key={p}>
                  <label className="kryss">
                    <input type="checkbox" checked={isReversed(lever, p)} onChange={(e) => act((d) => setReversed(d, lever.id, p, e.target.checked))} />
                    {t("Växel {p} ligger omvänt", { p })}
                  </label>
                </li>
              ))}
              {drags(lever).map((drag) => (
                <li key={`${drag.when}${drag.part}`}>
                  {t("I {when} drar spaken med växel {part} till {sign}", { when: drag.when, part: drag.part, sign: sign(drag.position) })}{" "}
                  <button type="button" className="lank" onClick={() => act((d) => removeDrag(d, lever.id, drag.when, drag.part))}>
                    {t("Ta bort")}
                  </button>
                </li>
              ))}
            </ul>
            {open ? (
              <div className="rad drar-med">
                <span className="liten">{t("I")}</span>
                <select aria-label={t("Spakens läge")} value={when} onChange={(e) => setWhen(e.target.value as Position)}>
                  <option value="+">+</option>
                  <option value="-">−</option>
                </select>
                <span className="liten">{t("drar med växel")}</span>
                <select aria-label={t("Växeln som dras med")} value={part} onChange={(e) => setPart(e.target.value)}>
                  <option value="">{t("välj")}</option>
                  {all.filter((p) => !own.includes(p)).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <span className="liten">{t("till")}</span>
                <select aria-label={t("Läget den dras till")} value={position} onChange={(e) => setPosition(e.target.value as Position)}>
                  <option value="+">+</option>
                  <option value="-">−</option>
                </select>
                <button type="button" disabled={!part} onClick={() => act((d) => addDrag(d, lever.id, when, part, position))}>
                  {t("Lägg till")}
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
