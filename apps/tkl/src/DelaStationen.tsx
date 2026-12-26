// Studio › Dela stationen (#87 del b, TKL97–TKL103): the owner divides the station into parts.
// A part has a name, and is its own driftplats in Hubben with an id and a signature when it is
// staffed on its own (TKL101). Its area is drawn on the station's panel, section by section,
// with its own switches, its border switches with their owner and position towards the part,
// and the signals in it and at its border (TKL99). The rules at the border are on by default.
// Its switch streets are chosen by an end and a track, computed by TKL from the track graph, and
// its routes out from the station's routes that leave the area. Studio's checks are listed and
// each shows what it is about. Everything is saved as a draft on the computer, as Rita's
// drawing, until Använd makes it the station model's; that waits while routes are set (409).
// The local releases are on the same page and in the same draft: the same area picker
// (omrade.ts, TKL103), with their own lists in LokalFrigivning.tsx.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, Problem, type Dela, type DelaCheck, type DelaEdit, type DelaFound, type Panel, type PartSide, type RouteOut, type StationPart, type SwitchStreet, type TrackPlan } from "./api";
import {
  addStreet,
  changePart,
  checkList,
  clickPiece,
  DraftSaver,
  clickSignal,
  clickSwitch,
  hasRouteOut,
  markOf,
  newPart,
  readParts,
  removeStreet,
  renamed,
  renameRouteOut,
  renameStreet,
  routesOutAt,
  setBorder,
  sideLabels,
  streetsAt,
  toggleRouteOut,
  TOOLS,
  validId,
  type Marked,
  type Tool,
} from "./dela";
import { asArea, clickReleaseSignal, clickReleaseSwitch, newRelease, RELEASE_TOOLS, type Release } from "./frigivning";
import { FrigivningForm, FrigivningListor } from "./LokalFrigivning";
import { inArea, toggleSection } from "./omrade";
import { arrangeNames, type PanelName } from "./delaNamn";
import { hitRadius, panelSignals, panelUnit } from "./signalLayout";
import { points, round, viewBox } from "./sparplan";
import "./dela.css";
import { t } from "./i18n";

const SAVE_AFTER_MS = 400;
const reviewMessage = () => t("Stationen eller delarna har ändrats. Åtgärden stoppades. Granska det nya underlaget innan du fortsätter.");
const STATES: Record<string, string> = {
  get draft() { return t("Utkast, sparat på datorn"); },
  get in_use() { return t("Används i Ställverket"); },
};

export function DelaStationen({ onChanged }: { onChanged?: () => void }) {
  const [plan, setPlan] = useState<TrackPlan | null | undefined>(undefined);
  const [view, setView] = useState<Dela | null>(null);
  const [parts, setParts] = useState<StationPart[]>([]);
  const [releases, setReleases] = useState<Release[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [chosenRelease, setChosenRelease] = useState<number | null>(null);
  const [tool, setTool] = useState<Tool>("area");
  const [detail, setDetail] = useState(false);
  const [side, setSide] = useState<PartSide>("left");
  const [marked, setMarked] = useState<Marked>(null);
  // A review is an outstanding warning even after a language change.
  const [noticeText, setMessage] = useState<string | null>("");
  const message = noticeText ?? reviewMessage();
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saver = useRef<DraftSaver<DelaEdit> | null>(null);
  const reading = useRef(0);
  const [retryRead, setRetryRead] = useState<{ review: boolean; used?: Dela } | null>(null);
  const notice = useRef<HTMLDivElement>(null);

  const load = useCallback((found: Dela) => {
    saver.current?.reviewed(found);
    setView(found);
    setMarked(null);
    setParts(found.parts ?? []);
    const local = found.releases ?? [];
    setReleases(local);
    // A station with only local releases opens on the first one.
    setChosenRelease((before) => (before !== null && before < local.length ? before : local.length && !(found.parts ?? []).length ? 0 : null));
    setChosen((before) => (found.parts ?? []).find((p) => p.id === before)?.id ?? found.parts?.[0]?.id ?? null);
  }, []);

  const refresh = useCallback(async (review: boolean, used?: Dela) => {
    const token = ++reading.current;
    setBusy(true);
    setSaveError(null);
    setProblems([]);
    setMessage("");
    try {
      const current = await readParts(api.stationModel, api.dela);
      if (token !== reading.current) return;
      setPlan(current.drawing);
      load(current.view);
      setRetryRead(null);
      if (review) setMessage(null);
      else if (used) setMessage(used.revision === current.view.revision ? inUseMessage(used) :
        t("Delarna togs i bruk. Stationen ändrades sedan igen. Granska det nya underlaget."));
    } catch (error) {
      if (token !== reading.current) return;
      setRetryRead({ review, used });
      const reason = error instanceof Error ? error.message : t("TKL svarar inte.");
      setMessage((review ? t("Ditt äldre underlag stoppades. ") : used ? t("Delarna togs i bruk. ") : "") + reason);
    } finally {
      if (token === reading.current) setBusy(false);
    }
  }, [load]);

  saver.current ??= new DraftSaver(api.saveParts, setView, setSaveError, setSaving, SAVE_AFTER_MS, () => void refresh(true));

  useEffect(() => {
    void refresh(false);
    return () => { reading.current++; };
  }, [refresh]);

  useEffect(() => {
    if (!message) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, [message]);

  // Keep the selected object in the visible part of a magnified panel.
  // Changing an owner must leave the focus on the select, even on a phone.
  useEffect(() => {
    if (!detail || !marked) return;
    const pane = document.querySelector(".dela-panel-ruta .panel-ram");
    const target = pane?.querySelector(".dela-svg .dela-markerad");
    if (pane && target) {
      const box = pane.getBoundingClientRect();
      const at = target.getBoundingClientRect();
      pane.scrollBy(at.left - box.left + (at.width - box.width) / 2, at.top - box.top + (at.height - box.height) / 2);
    }
  }, [detail, marked]);

  const change = (next: DelaEdit) => {
    if (busy) return;
    setParts(next.parts);
    setReleases(next.releases);
    setMessage("");
    saver.current?.later(next);
  };

  const act = async (apply: boolean) => {
    if (busy || saving || !view || (apply && saveError !== null)) return;
    setBusy(true);
    setMessage("");
    setProblems([]);
    try {
      if (apply) {
        const used = await api.useParts(view.revision);
        onChanged?.();
        await refresh(false, used);
      } else {
        const before = await api.forgetParts(view.revision);
        saver.current?.drop();
        load(before);
      }
    } catch (error) {
      if (error instanceof Problem && error.status === 412) {
        saver.current?.drop();
        await refresh(true);
        return;
      }
      setMessage(error instanceof Error ? error.message : t("Det gick inte."));
      setProblems(error instanceof Problem ? error.problems : []);
    } finally {
      setBusy(false);
    }
  };

  if (retryRead) return (
    <div className="tom-sida" role="alert" ref={notice} tabIndex={-1}>
      <p>{message || t("Hämtar stationen …")}</p>
      <button type="button" disabled={busy} onClick={() => void refresh(retryRead.review, retryRead.used)}>{t("Läs in igen")}</button>
    </div>
  );

  if (plan === undefined || (plan && !view)) return <p className="tom">{message || t("Hämtar stationen …")}</p>;
  if (!plan?.panel || !view) {
    return (
      <div className="tom-sida">
        <p>{message || t("Stationen har ingen spårplan att dela. Importera eller rita stationen först, i Spårplan eller Rita.")}</p>
      </div>
    );
  }
  return (
    <DelaVy
      plan={plan}
      view={view}
      parts={parts}
      releases={releases}
      chosen={chosen}
      chosenRelease={chosenRelease}
      tool={tool}
      side={side}
      marked={marked}
      detail={detail}
      onDetail={setDetail}
      saving={saving}
      saveError={saveError}
      onRetry={() => void saver.current?.flush()}
      busy={busy}
      message={message}
      notice={notice}
      problems={problems}
      onChoose={(id) => { setChosen(id); setChosenRelease(null); setMarked(null); }}
      onChooseRelease={(index) => { setChosenRelease(index); setMarked(null); }}
      onTool={setTool}
      onSide={setSide}
      onMark={setMarked}
      onChange={(next) => change({ parts: next, releases })}
      onReleases={(next) => change({ parts, releases: next })}
      onUse={() => void act(true)}
      onForget={() => void act(false)}
    />
  );
}

export const inUseMessage = (used?: Dela) => [
  (used?.parts ?? []).length || !(used?.releases ?? []).length ? t("Delarna är stationsmodellens. Ställverket kör dem, och utsidan listar delarna som är egna driftplatser.") : "",
  (used?.releases ?? []).length ? t("Lokal frigivning slås på med sin knapp under Panelens knappar i Ställverket.") : "",
].filter(Boolean).join(" ");

type VyProps = {
  plan: TrackPlan;
  view: Dela;
  parts: StationPart[];
  releases?: Release[];
  chosen: string | null;
  /** The local release that is open instead of a part, by its place in the list. */
  chosenRelease?: number | null;
  tool: Tool;
  side: PartSide;
  marked: Marked;
  detail?: boolean;
  onDetail: (detail: boolean) => void;
  saving: boolean;
  saveError: string | null;
  onRetry: () => void;
  busy: boolean;
  message: string;
  notice?: React.Ref<HTMLDivElement>;
  problems: string[];
  onChoose: (id: string | null) => void;
  onTool: (tool: Tool) => void;
  onSide: (side: PartSide) => void;
  onMark: (marked: Marked) => void;
  onChange: (parts: StationPart[]) => void;
  onChooseRelease?: (index: number | null) => void;
  onReleases?: (releases: Release[]) => void;
  onUse: () => void;
  onForget: () => void;
};

/** The page with its state from DelaStationen: the parts, the panel, the lists and the checks. */
export function DelaVy({ plan, view, parts, releases = [], chosen, chosenRelease = null, tool: picked, side, marked, detail = false, onDetail, saving, saveError, onRetry, busy, message, notice, problems, onChoose, onTool, onSide, onMark, onChange, onChooseRelease, onReleases, onUse, onForget }: VyProps) {
  const panel = plan.panel as Panel;
  const sections = view.sections ?? {};
  const local = chosenRelease === null ? null : (releases[chosenRelease] ?? null);
  const localFound = local ? foundFor(view, releases, local) : null;
  const part = local ? null : (parts.find((p) => p.id === chosen) ?? null);
  const area = local ? asArea(local, localFound, "frigivning") : part;
  // A release has no border signals: its routes stay outside while it is on.
  const tool = local && picked === "border_signals" ? "area" : picked;
  const tools = local ? RELEASE_TOOLS : TOOLS;
  const found = (view.found ?? []).find((f) => f.part === chosen) ?? null;
  const { list, problems: blocking } = checkList(view.checks);
  const draft = view.state === "draft";
  const edit = (change: (p: StationPart) => StationPart) => {
    if (part) onChange(changePart(parts, part.id, change));
  };
  const add = () => {
    const made = newPart(parts);
    onChange([...parts, made]);
    onChoose(made.id);
    onTool("area");
  };
  const editLocal = (change: (r: Release) => Release) => {
    if (local) onReleases?.(releases.map((r, i) => (i === chosenRelease ? change(r) : r)));
  };
  const addLocal = () => {
    onReleases?.([...releases, newRelease(releases)]);
    onChooseRelease?.(releases.length);
    onTool("area");
  };
  const show = (check: DelaCheck) => {
    if (check.part) onChoose(check.part);
    const at = releases.findIndex((r) => r.name === check.release);
    if (at >= 0) onChooseRelease?.(at);
    onMark(markOf(check));
  };
  const hint = tools.find((t) => t.tool === tool)?.hint ?? "";
  const choosePart = (
    <nav className="spar-val dela-delar" aria-label={t("Delar")}>
      {parts.map((p) => (
        <button key={p.id} type="button" aria-pressed={p.id === part?.id} onClick={() => onChoose(p.id)}>
          {p.name || p.id}
        </button>
      ))}
      <button type="button" onClick={add}>{t("+ Ny del")}</button>
    </nav>
  );
  const chooseLocal = (
    <nav className="spar-val dela-delar dela-lokala" aria-label={t("Lokal frigivning")}>
      {releases.map((r, i) => (
        <button key={i} type="button" aria-pressed={i === chosenRelease} onClick={() => onChooseRelease?.(i)}>
          {r.name}
        </button>
      ))}
      <button type="button" onClick={addLocal}>{t("+ Ny lokal frigivning")}</button>
    </nav>
  );
  return (
    <div className="dela">
      <div className="sidrubrik">
        <h1>{t("Dela stationen")}</h1>
        <p className="liten">{t("Rita varje dels område och välj vem som styr gränsväxlarna. Delarna använder samma ställverk.")} {t("En lokal frigivning är ett område som tågklareraren släpper för växling en stund.")}</p>
      </div>
      <div className="rad dela-status">
        <span role="status" className={`chip ${draft || saving || saveError !== null ? "" : "gron"}`}>
          {saving ? t("Sparar …") : saveError !== null ? t("Ej sparat") : STATES[view.state] ?? view.state}
        </span>
        {saveError !== null ? (
          <button type="button" disabled={busy} onClick={onRetry}>{t("Spara igen")}</button>
        ) : !saving ? (
          <span className="liten">{blocking ? t("{blocking} problem att rätta före Använd", { blocking }) : draft ? t("Inga problem: delarna kan användas.") : null}</span>
        ) : null}
        <span className="tm-fyll" />
        <button type="button" className="lank" disabled={busy || saving || (!draft && saveError === null)} onClick={onForget}>
          {t("Släng utkastet")}
        </button>
        <button type="button" className="primar" disabled={busy || saving || saveError !== null || !draft || blocking > 0} onClick={onUse}>
          {t("Använd")}
        </button>
      </div>
      {saveError !== null ? (
        <div className="fel" role="alert">
          <p>{t("Delarna sparades inte. Spara igen innan du lämnar sidan.")}</p>
          <p>{saveError}</p>
        </div>
      ) : null}
      {message ? (
        <div className={problems.length || message === reviewMessage() ? "fel" : "notis"} role="alert" ref={notice} tabIndex={-1}>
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
      {area ? (
        <>
          <div className="dela-yta">
            <section className="ruta dela-panel-ruta" aria-label={t("Panelen")}>
              <nav className="spar-val" aria-label={t("Verktyg")}>
                {tools.map((t) => (
                  <button key={t.tool} type="button" aria-pressed={tool === t.tool} onClick={() => onTool(t.tool)}>
                    {t.label}
                  </button>
                ))}
              </nav>
              <p className="liten">{hint}</p>
              <button type="button" className="dela-hoppa" onClick={(event) => {
                event.currentTarget.closest(".dela-yta")?.querySelector<HTMLButtonElement>('.dela-delar button[aria-pressed="true"]')?.focus();
              }}>{t("Hoppa till vald del")}</button>
              <DelaPanel
                panel={panel}
                part={area}
                parts={local ? [...parts, ...releases.filter((r) => r !== local).map((r, i) => asArea(r, null, `frigivning ${i}`))] : parts}
                edge={(local ? localFound : found)?.edge ?? []}
                words={local ? localWords(local) : undefined}
                sections={sections}
                tool={tool}
                marked={marked}
                detail={detail}
                onPiece={(piece) => (local ? editLocal((r) => toggleSection(r, piece, sections)) : edit((p) => clickPiece(p, piece, sections)))}
                onSwitch={(number) => (local ? editLocal((r) => clickReleaseSwitch(r, number, tool, localFound)) : edit((p) => clickSwitch(p, number, tool, found)))}
                onSignal={(name) => (local ? editLocal((r) => clickReleaseSignal(r, name)) : edit((p) => clickSignal(p, name, tool)))}
              />
              <div className="rad dela-skala">
                <div className="liten forklaring">
                  <span><i className="dela-omrade" />{area.name || area.id}</span>
                  <span><i className="dela-ring" />{local ? t("Skyddsväxel") : t("Gränsväxel")}</span>
                  <span><i className="dela-egen" />{local ? t("Lokal växel") : t("Egen växel")}</span>
                  {local ? (parts.length + releases.length > 1 ? <span><i className="dela-annan" />{t("Annat område")}</span> : null)
                    : parts.length > 1 ? <span><i className="dela-annan" />{t("Annan del")}</span> : null}
                </div>
                <div className="spar-val" role="group" aria-label={t("Förstoring")}>
                  <button type="button" aria-pressed={!detail} onClick={() => onDetail(false)}>{t("Översikt")}</button>
                  <button type="button" aria-pressed={detail} onClick={() => onDetail(true)}>{t("Närbild")}</button>
                </div>
              </div>
            </section>
            <div className="dela-val">
              <h2>{t("Delar")}</h2>
              <p className="dela-station"><strong>{t("Stationen")}</strong> <span className="liten">{t("Tågklareraren styr resten.")}</span></p>
              {choosePart}
              {part ? (
                <DelForm
                  part={part}
                  parts={parts}
                  area={inArea(part, sections).pieces.size}
                  onPart={(next) => {
                    onChange(changePart(parts, part.id, () => next));
                    if (next.id !== part.id) onChoose(next.id);
                  }}
                  onRemove={() => {
                    onChange(parts.filter((p) => p.id !== part.id));
                    onChoose(parts.find((p) => p.id !== part.id)?.id ?? null);
                  }}
                />
              ) : null}
              <h2>{t("Lokal frigivning")}</h2>
              {chooseLocal}
              {local ? (
                <FrigivningForm
                  release={local}
                  area={inArea(area, sections).pieces.size}
                  onRelease={(next) => editLocal(() => next)}
                  onRemove={() => {
                    onReleases?.(releases.filter((r) => r !== local));
                    onChooseRelease?.(releases.length > 1 ? 0 : null);
                  }}
                />
              ) : null}
            </div>
            <div className="dela-listor dela-gransregler">
              {local ? <FrigivningListor release={local} found={localFound} marked={marked} onMark={onMark} onEdit={editLocal} /> : null}
              {part ? (
                <>
                  <Gransvaxlar part={part} found={found} marked={marked} onMark={onMark} onEdit={edit} />
                  <Regler part={part} onEdit={edit} />
                </>
              ) : null}
            </div>
          </div>
          {part ? <div className="dela-listor dela-vagar">
            <div className="spar-val dela-ande" role="group" aria-label={t("Ände")}>
              {sideLabels().map(([id, name]) => (
                <button key={id} type="button" aria-pressed={side === id} onClick={() => onSide(id)}>
                  {name}
                </button>
              ))}
            </div>
            <Gator part={part} found={found} side={side} marked={marked} onEdit={edit} />
            <VagarUt part={part} found={found} side={side} marked={marked} onEdit={edit} />
          </div> : null}
        </>
      ) : (
        <>
          {choosePart}
          {chooseLocal}
          <p className="tom">{t("Stationen har inga delar. Tryck Ny del för att dela den.")} {t("Tryck Ny lokal frigivning för ett område som tågklareraren kan släppa för växling.")}</p>
        </>
      )}
      {saving || saveError !== null ? (
        <section className="kolumn dela-kontroller" aria-label={t("Kontroller")}>
          <h2>{t("Kontroller")}</h2>
          <p>{t("Stationen kontrollerar ändringarna när de sparas.")}</p>
        </section>
      ) : <Kontroller list={list} parts={parts} onShow={show} />}
    </div>
  );
}

/** What TKL worked out for a release: by its name, or by its place while a new name is saved. */
function foundFor(view: Dela, releases: Release[], release: Release) {
  const found = view.releases_found ?? [];
  return found.find((f) => f.release === release.name) ?? (found.length === releases.length ? found[releases.indexOf(release)] : undefined) ?? null;
}

type AreaWords = { area: string; own: string; locked: (position: string) => string };
const localWords = (release: Release): AreaWords => ({
  area: t("Området för {name} på panelen", { name: release.name }),
  own: t("läggs med knappen på modulen"),
  locked: (position) => t("låst i {position}", { position: position === "-" ? "−" : position }),
});

const press = (work: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    work();
  }
};

type PanelProps = {
  panel: Panel;
  part: StationPart;
  parts: StationPart[];
  /** The nodes where the area meets the rest of the station. */
  edge: string[];
  /** What the area and its switches are called when it is not a part's. */
  words?: AreaWords;
  sections: Record<string, string[]>;
  tool: Tool;
  marked: Marked;
  detail?: boolean;
  onPiece: (piece: string) => void;
  onSwitch: (number: string) => void;
  onSignal: (name: string) => void;
};

/** The station's panel with the part's area tinted, the other parts' fainter, the border where
 * the area meets the rest, and the part's switches and signals. What the tool clicks is a
 * button. */
export function DelaPanel({ panel, part, parts, edge, words, sections, tool, marked, detail = false, onPiece, onSwitch, onSignal }: PanelProps) {
  const [dx, row] = panel.cell;
  const original = viewBox(panel, "schematic", null);
  // Give the tracks and their numbers more vertical room in a wide yard.
  // Keep the underlying cells and use the panel's original spacing up close.
  const pitch = detail ? 1 : Math.max(1, Math.min(dx / row, original.width / (2 * original.height)));
  const dy = row * pitch;
  const u = Math.min(dx, dy);
  const box = { ...original, y: original.y * pitch, height: original.height * pitch };
  const mine = inArea(part, sections);
  const others = new Set<string>();
  for (const other of parts) if (other.id !== part.id) for (const piece of inArea(other, sections).pieces) others.add(piece);
  const nodes = new Map((panel.nodes ?? []).map((n) => [n.id, n.cell] as const));
  const border = new Map((part.border ?? []).map((b) => [b.switch, b] as const));
  const borderSignals = new Set(part.border_signals ?? []);
  const scale: [number, number] = [dx, dy];
  const pieceButton = tool === "area";
  const switchButton = tool === "switches" || tool === "border";
  const signalButton = tool === "signals" || tool === "border_signals";
  const signals = panelSignals(panel.signals ?? [], scale, panelUnit({ ...panel, cell: scale }));
  const centres = signals.map(s => ({ at: s.symbol }));
  const tinted = panel.lines.filter((line) => mine.piece(line.piece));
  const isMarked = (kind: string, id: string) => marked?.kind === kind && marked.id === id;
  const names: PanelName[] = [];
  const keepClear: [number, number][] = [];
  for (const sw of panel.switches ?? []) {
    const active = isMarked("switch", sw.number);
    const edge = border.has(sw.number);
    if (switchButton || active || edge || mine.switch(sw.number) || detail) keepClear.push(sw.cell);
    if (!active && (signalButton || (!switchButton && !detail && !edge))) continue;
    names.push({
      key: "v" + sw.number, text: sw.number, at: sw.cell,
      cell: edge ? [sw.cell[0], sw.cell[1] + (detail ? 0.95 : 1.15)] : sw.label,
      size: (edge && !detail ? 0.7 : 0.42) * u,
      kind: active ? "valt-namn" : edge ? "grans-namn" : undefined,
    });
  }
  for (const signal of signals) {
    const active = isMarked("signal", signal.name);
    if (!signalButton && !active) continue;
    keepClear.push(signal.symbol);
    names.push({
      key: "s" + signal.name, text: signal.name, at: signal.symbol,
      cell: signal.label, size: 0.39 * u, kind: active ? "valt-namn" : undefined,
    });
  }
  for (const [i, track] of (panel.track_names ?? []).entries()) {
    names.push({ key: "t" + i, text: track.name, kind: "spar-namn", cell: track.cell, anchor: "end", size: (detail ? 0.42 : 0.63) * u });
  }
  if (detail) {
    for (const [i, label] of (panel.labels ?? []).entries()) {
      names.push({ key: "l" + i, text: label.text, cell: label.cell, anchor: label.anchor ?? "middle", size: 0.42 * u });
    }
  }
  const labels = arrangeNames(names, keepClear, scale, u, box);
  return (
    <div className="panel-ram" tabIndex={detail ? 0 : undefined} aria-label={detail ? t("Rulla i närbilden") : undefined}>
      <svg className="panel schematisk dela-svg" data-detail={detail ? "ja" : "nej"} data-tool={tool}
        style={detail ? { minWidth: Math.ceil(40 * box.width / u) } : undefined}
        viewBox={`${round(box.x)} ${round(box.y)} ${round(box.width)} ${round(box.height)}`} role="group" aria-label={words?.area ?? t("{name}s område på panelen", { name: part.name })} preserveAspectRatio="xMidYMid meet">
        <rect x={box.x} y={box.y} width={box.width} height={box.height} className="botten" />
        {/* Tint only the actual pieces. A bounding polygon would include
            neighbouring tracks and hide gaps when an area has several arms. */}
        <g className="dela-falt" aria-hidden="true" fill="none" strokeWidth={round(1.05 * u)} strokeLinecap="round" strokeLinejoin="round">
          {tinted.map((line) => <polyline key={line.piece} points={points(line.cells, scale)} />)}
        </g>
        <g className="spar" strokeWidth={0.16 * u}>
          {panel.lines.map((line) => {
            const kind = mine.piece(line.piece) ? "dela-i" : others.has(line.piece) ? "dela-annan" : "";
            const click = () => onPiece(line.piece);
            return (
              <polyline
                key={line.piece}
                data-piece={line.piece}
                data-area={mine.piece(line.piece) ? "ja" : undefined}
                className={`${kind}${isMarked("piece", line.piece) ? " dela-markerad" : ""}`}
                points={points(line.cells, scale)}
                strokeWidth={round((mine.piece(line.piece) ? 0.2 : 0.14) * u)}
                {...(pieceButton ? { role: "button", tabIndex: 0, "aria-label": t("Spårbit {piece}", { piece: line.piece }), "aria-pressed": mine.piece(line.piece), onClick: click, onKeyDown: press(click), style: { cursor: "pointer" } } : {})}
              />
            );
          })}
        </g>
        <g className="dela-kanter">
          {edge.map((node) => {
            const at = nodes.get(node);
            return at ? <circle key={node} data-edge={node} cx={round(at[0] * dx)} cy={round(at[1] * dy)} r={round(0.3 * u)} /> : null;
          })}
        </g>
        <g className="dela-vaxlar" pointerEvents={switchButton ? undefined : "none"}>
          {(panel.switches ?? []).map((s) => {
            const own = mine.switch(s.number);
            const at = border.get(s.number);
            const click = () => onSwitch(s.number);
            const said = words ? (at ? words.locked(at.towards_part) : own ? words.own : "")
              : at ? t("gränsväxel, {v}, mot delen {towards_part}", { v: at.owner === "part" ? t("delens") : t("stationens"), towards_part: at.towards_part }) : own ? t("delens egen") : "";
            return (
              <g
                key={s.node}
                data-switch={s.number}
                data-own={own ? "ja" : undefined}
                data-border={at ? at.owner ?? "station" : undefined}
                className={isMarked("switch", s.number) ? "dela-markerad" : undefined}
                {...(switchButton ? { role: "button", tabIndex: 0, "aria-label": t("Växel {number}", { number: s.number }), "aria-pressed": tool === "border" ? !!at : own, onClick: click, onKeyDown: press(click), style: { cursor: "pointer" } } : {})}
              >
                <title>{t("Växel {number}{v}", { number: s.number, v: said ? ` · ${said}` : "" })}</title>
                <circle cx={round(s.cell[0] * dx)} cy={round(s.cell[1] * dy)} r={round((at ? 0.4 : 0.22) * u)} className={at ? "grans" : own ? "egen" : "vaxel"} strokeWidth={round(0.1 * u)} />
              </g>
            );
          })}
        </g>
        <g className="dela-signaler" pointerEvents={signalButton ? undefined : "none"}>
          {signals.map((s) => {
            const inside = mine.signal(s.name);
            const atBorder = borderSignals.has(s.name);
            const click = () => onSignal(s.name);
            return (
              <g
                key={s.name}
                data-signal={s.name}
                data-inside={inside ? "ja" : undefined}
                data-border={atBorder ? "ja" : undefined}
                className={isMarked("signal", s.name) ? "dela-markerad" : undefined}
                {...(signalButton ? { role: "button", tabIndex: 0, "aria-label": `Signal ${s.name}`, "aria-pressed": tool === "border_signals" ? atBorder : inside, onClick: click, onKeyDown: press(click), style: { cursor: "pointer" } } : {})}
              >
                <title>{`Signal ${s.name}${atBorder ? t(" · vid gränsen") : inside ? t(" · i området") : ""}`}</title>
                <circle cx={round(s.symbol[0] * dx)} cy={round(s.symbol[1] * dy)} r={round(Math.min(0.3 * u, hitRadius(s.symbol, centres, scale, u) * 0.84))} className={atBorder ? "grans" : inside ? "egen" : "signal"} strokeWidth={round(0.08 * u)} />
              </g>
            );
          })}
        </g>
        <g className="dela-texter" aria-hidden="true">
          {labels.map(({ key, start, x, y }) => start ? (
            <line key={"link" + key} x1={round(start[0])} y1={round(start[1])} x2={round(x)} y2={round(y)} />
          ) : null)}
          {labels.map(({ key, x, y, size, text, kind }) => (
            <text key={key} className={kind} x={round(x)} y={round(y)} textAnchor="middle" dominantBaseline="central" fontSize={round(size)}>
              {text}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}

function DelForm({ part, parts, area, onPart, onRemove }: { part: StationPart; parts: StationPart[]; area: number; onPart: (part: StationPart) => void; onRemove: () => void }) {
  const idWrong = !validId(part.id) || parts.filter((p) => p.id === part.id).length > 1;
  return (
    <section className="ruta dela-del" aria-label={t("Delen")}>
      <label>
        {t("Namn")}
        <input aria-label={t("Delens namn")} value={part.name} onChange={(e) => onPart(renamed(part, e.target.value, parts))} />
      </label>
      <p className="dela-storlek"><strong>{t("Område")}</strong> {t("· {v} · {n} egna växlar", { v: area === 1 ? t("1 spårbit") : t("{area} spårbitar", { area }), n: (part.switches ?? []).length })}</p>
      <label className="kryss">
        <input type="checkbox" checked={!!part.own_place} onChange={(e) => onPart({ ...part, own_place: e.target.checked })} />
        <span><strong>{t("Egen driftplats i Hubben")}</strong><br />{t("Bemannas för sig på träffen.")}</span>
      </label>
      {part.own_place ? (
        <label>
          {t("Signatur")}
          <input aria-label={t("Driftplatsens signatur")} className="tm-mono" value={part.code ?? ""} placeholder={part.name} onChange={(e) => onPart({ ...part, code: e.target.value || null })} />
        </label>
      ) : (
        <p className="liten">{t("Delen syns inte i Hubben när samma person kör den och stationen.")}</p>
      )}
      <label>
        Id
        <input aria-label={t("Delens id")} className="tm-mono" value={part.id} aria-invalid={idWrong} onChange={(e) => onPart({ ...part, id: e.target.value.trim() })} />
      </label>
      <p className="liten">{t("Öppna /del/{id} med samma PIN som TKL.", { id: part.id })}</p>
      <button type="button" className="lank" onClick={onRemove}>
        {t("Ta bort delen")}
      </button>
    </section>
  );
}

type ListProps = { part: StationPart; found: DelaFound | null; marked?: Marked; onEdit: (change: (p: StationPart) => StationPart) => void };

function Gransvaxlar({ part, found, marked, onEdit, onMark }: ListProps & { onMark: (item: Marked) => void }) {
  const border = part.border ?? [];
  const missing = (found?.border_switches ?? []).filter((b) => !border.some((m) => m.switch === b.switch));
  return (
    <section className="ruta" aria-label={t("Gränsväxlar")}>
      <h2>{t("Gränsväxlar")}</h2>
      {border.length ? (
        <table className="dela-grans">
          <thead>
            <tr>
              <th>{t("Växel")}</th>
              <th>{t("Ägare")}</th>
              <th>{t("Mot delen")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {border.map((b) => (
              <tr key={b.switch} data-border-row={b.switch} className={marked?.kind === "switch" && marked.id === b.switch ? "dela-markerad" : undefined}
                onFocus={() => onMark({ kind: "switch", id: b.switch })}>
                <td data-rubrik={t("Växel")} className="tm-mono">
                  <button type="button" className="dela-hitta" aria-label={t("Visa växel {switch} på panelen", { switch: b.switch })} onClick={(event) => {
                    onMark({ kind: "switch", id: b.switch });
                    const target = event.currentTarget.closest(".dela-yta")?.querySelector(`[data-switch="${CSS.escape(b.switch)}"]`);
                    target?.scrollIntoView({ block: "center", inline: "center" });
                  }}>{b.switch}</button>
                </td>
                <td data-rubrik={t("Ägare")}>
                  <select aria-label={t("Ägare för {switch}", { switch: b.switch })} value={b.owner ?? "station"} onChange={(e) => onEdit((p) => setBorder(p, b.switch, { owner: e.target.value as BorderOwner }))}>
                    <option value="station">{t("Stationen")}</option>
                    <option value="part">{t("Delen")}</option>
                  </select>
                </td>
                <td data-rubrik={t("Mot delen")}>
                  <select aria-label={t("Läge mot delen för {switch}", { switch: b.switch })} value={b.towards_part} onChange={(e) => onEdit((p) => setBorder(p, b.switch, { towards_part: e.target.value as "+" | "-" }))}>
                    <option value="+">{t("+ rakt")}</option>
                    <option value="-">{t("− avvikande")}</option>
                  </select>
                </td>
                <td>
                  <button type="button" className="lank" aria-label={t("Ta bort gränsväxel {switch}", { switch: b.switch })} onClick={() => onEdit((p) => ({ ...p, border: (p.border ?? []).filter((m) => m.switch !== b.switch) }))}>
                    {t("Ta bort")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="tom">{t("Inga gränsväxlar.")}</p>
      )}
      {missing.length ? (
        <p className="liten">
          {t("Vid gränsen:")}{" "}
          {missing.map((b) => (
            <button key={b.switch} type="button" className="lank" onClick={() => onEdit((p) => ({ ...p, border: [...(p.border ?? []), b] }))}>
              {t("+ {switch} ({towards_part} mot delen)", { switch: b.switch, towards_part: b.towards_part })}
            </button>
          ))}
        </p>
      ) : null}
    </section>
  );
}

type BorderOwner = "station" | "part";

function Regler({ part, onEdit }: Omit<ListProps, "found">) {
  const rules = part.rules ?? { lays_towards_part: true, one_way: true };
  return (
    <section className="ruta" aria-label={t("Regler")}>
      <h2>{t("Regler vid gränsen")}</h2>
      <label className="kryss">
        <input type="checkbox" checked={rules.lays_towards_part ?? true} onChange={(e) => onEdit((p) => ({ ...p, rules: { ...rules, lays_towards_part: e.target.checked } }))} />
        {t("Delen får lägga stationens gränsväxlar mot sitt område, aldrig ut.")}
      </label>
      <label className="kryss">
        <input type="checkbox" checked={rules.one_way ?? true} onChange={(e) => onEdit((p) => ({ ...p, rules: { ...rules, one_way: e.target.checked } }))} />
        {t("En godkänd väg kan bara lämnas tillbaka av delen.")}
      </label>
    </section>
  );
}

const positionsText = (positions: Record<string, string>) =>
  Object.entries(positions)
    .map(([k, v]) => `${k}${v === "-" ? "−" : v}`)
    .join(" ");

function Gator({ part, found, side, marked, onEdit }: ListProps & { side: PartSide }) {
  const offered = streetsAt(found, part, side);
  const streets = part.streets ?? [];
  return (
    <section className="ruta" aria-label={t("Växelgator")}>
      <h2>{t("Växelgator")}</h2>
      <p className="liten">{t("Välj ände och spår. TKL räknar fram växlarna ur spårplanen; namnge gatan som knappen ska säga den.")}</p>
      <div className="dela-erbjudna">
        {offered.length ? (
          offered.map((s: SwitchStreet) => (
            <button key={`${s.side}${s.track}`} type="button" data-offer-street={s.track} title={positionsText(s.positions)} onClick={() => onEdit((p) => addStreet(p, s))}>
              + {s.track}
            </button>
          ))
        ) : (
          <span className="liten">{t("Inga fler spår att nå från den änden.")}</span>
        )}
      </div>
      {streets.length ? (
        <ul className="dela-lista">
          {streets.map((s) => (
            <li key={s.id} data-street={s.id} className={marked?.kind === "street" && marked.id === s.id ? "dela-markerad" : undefined}>
              <input aria-label={t("Namn på gatan {id}", { id: s.id })} value={s.name} onChange={(e) => onEdit((p) => renameStreet(p, s.id, e.target.value))} />
              <span className="liten">
                {s.side === "left" ? t("vänster") : s.side === "right" ? t("höger") : ""} → {s.track} · <span className="tm-mono">{positionsText(s.positions)}</span>
              </span>
              <button type="button" className="lank" onClick={() => onEdit((p) => removeStreet(p, s.id))}>
                {t("Ta bort")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function VagarUt({ part, found, side, marked, onEdit }: ListProps & { side: PartSide }) {
  const offered = routesOutAt(found, side);
  const chosen = part.routes_out ?? [];
  return (
    <section className="ruta" aria-label={t("Vägar ut")}>
      <h2>{t("Vägar ut")}</h2>
      <p className="liten">{t("Stationens växlingsvägar som börjar i området och lämnar det. Delen begär dem, och stationen lägger dem (RANG-03).")}</p>
      <ul className="dela-lista dela-erbjudna-vagar">
        {offered.map((r: RouteOut) => (
          <li key={`${r.start}|${r.end}`}>
            <label className="kryss">
              <input type="checkbox" data-offer-route={`${r.start}|${r.end}`} checked={hasRouteOut(part, r)} onChange={() => onEdit((p) => toggleRouteOut(p, r))} />
              <span className="tm-mono">
                {r.start} → {r.end}
              </span>
              <span className="liten">{t("spår {track}", { track: r.track })}</span>
            </label>
          </li>
        ))}
        {offered.length ? null : <li className="liten">{t("Inga vägar lämnar området åt det hållet.")}</li>}
      </ul>
      {chosen.length ? (
        <ul className="dela-lista">
          {chosen.map((r) => (
            <li key={r.id} data-route-out={r.id} className={marked?.kind === "route_out" && marked.id === r.id ? "dela-markerad" : undefined}>
              <input aria-label={t("Namn på vägen ut {id}", { id: r.id })} value={r.name} onChange={(e) => onEdit((p) => renameRouteOut(p, r.id, e.target.value))} />
              <span className="liten tm-mono">
                {r.start} → {r.end}
              </span>
              <button type="button" className="lank" onClick={() => onEdit((p) => toggleRouteOut(p, r))}>
                {t("Ta bort")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Kontroller({ list, parts, onShow }: { list: DelaCheck[]; parts: StationPart[]; onShow: (check: DelaCheck) => void }): ReactNode {
  const name = (id: string | null | undefined) => parts.find((p) => p.id === id)?.name ?? id ?? "";
  return (
    <section className="kolumn dela-kontroller" aria-label={t("Kontroller")}>
      <h2>{t("Kontroller")}</h2>
      {list.length ? (
        <ul className="dela-lista">
          {list.map((c, i) => (
            <li key={`${c.text}${i}`}>
              <button type="button" className={`dela-kontroll ${c.problem ?? true ? "problem" : "not"}`} data-check={c.kind ? `${c.kind}:${c.id ?? ""}` : undefined} onClick={() => onShow(c)}>
                {c.problem ?? true ? t("Problem") : t("Att veta")}
                {c.part ? ` · ${name(c.part)}` : c.release ? ` · ${t("Lokal frigivning")}` : ""}: {c.text}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ok">{t("Inga problem: varje gata leder till sitt spår, vägarna ut börjar i området, gränsväxlarna har en ägare och områdena hänger ihop.")}</p>
      )}
    </section>
  );
}
