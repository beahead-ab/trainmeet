import { one, tr } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { OutOfTokens } from "@trainmeet/design";
import { Problem } from "@trainmeet/hubben";
import { planning, reviewConflict, type AiPages, type CadAssemblies, type CadChoice, type Draft, type ImportPreview } from "./api";
import { describePreview, plural, sourceType } from "./data";
import { Steg } from "./Niva";
import { sourceSize } from "./text";

// Lägg till underlag (S6), opened from Data: drop or choose Tellurian's planning file (JSON) or
// the station lists. They are read with code, without AI, and nothing is put in before Lägg in
// i utkastet: first the level and exactly what changes in the draft. Lists added beside the
// planning file get a verdict each instead (IMPORT-27); without it they build the draft, with
// places, kinds and sections derived and osäkra (IMPORT-17). Anläggning från CAD (CAD-11, K4)
// lists the planner's assemblies in TrainMeet CAD; one is read like a file, and gives the plan's
// places and the sections' lengths in Bana. Grey, with the reason, without CAD or a login with ID.

type Read =
  | { name: string; state: "reading"; cad?: boolean }
  | { name: string; state: "read"; preview: ImportPreview; transcribed?: string; listedRevision?: number }
  | { name: string; state: "ai"; pages: AiPages; file?: File }
  | { name: string; state: "writing"; pages: AiPages }
  | { name: string; state: "failed"; cad?: boolean };

export function readLine(preview: ImportPreview): string {
  const report = preview.report;
  const verdicts = report.verdicts ?? [];
  const lists = preview.source.kind === "station_lists";
  if (preview.source.kind === "track_picture" && !report.trains) return tr("Banbild · sparas som underlag");
  if (preview.source.kind === "graph_picture" && !report.trains) return tr("Graf · sparas som underlag");
  if (preview.source.kind === "station_outside") return tr("Stationens utsida · kopplas till en driftplats i Data");
  if (preview.source.kind === "cad_assembly") return tr("Anläggning från CAD · {0} får längd", plural(preview.lengths ?? 0, tr("sträcka"), tr("sträckor")));
  if (lists && verdicts.length) {
    const rows = verdicts.reduce((sum, verdict) => sum + verdict.rows, 0);
    return tr("Stationslistor · {0} · {1}", plural(verdicts.length, tr("lista"), tr("listor")), plural(rows, one("tågbesök"), tr("tågbesök")));
  }
  const places = Object.values(report.places ?? {}).reduce((sum, value) => sum + value, 0);
  const counts = `${plural(report.trains, one("tåg"), tr("tåg"))} · ${plural(places, tr("driftplats"), tr("driftplatser"))} · ${plural(report.sections, tr("sträcka"), tr("sträckor"))}`;
  if (preview.source.kind === "track_picture") return tr("Banbild och stationslistor · {0}", counts);
  if (preview.source.kind === "graph_picture") return tr("Graf och stationslistor · {0}", counts);
  return lists ? tr("Stationslistor · {0}, härledda", counts) : tr("Tellurians plan · {0}", counts);
}

export function Underlag({ meet, onClose, onApplied, onReview, onFail, initial, cad }: {
  meet: string;
  onClose: () => void;
  onApplied: (draft: Draft) => void;
  onReview?: (draft: Draft | null, pending?: ImportPreview["source"]) => void;
  onFail?: (error: unknown) => void;
  initial?: Read;
  cad?: CadAssemblies;
}) {
  const [read, setRead] = useState<Read | null>(initial ?? null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const locked = busy || read?.state === "writing";
  useEffect(() => () => { latest.current++; }, [meet]);
  const [problem, setProblem] = useState("");
  const warning = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!problem) return;
    warning.current?.focus({ preventScroll: true });
    warning.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [choices, setChoices] = useState<File[]>([]);
  const choose = useRef<HTMLHeadingElement>(null);
  // An older preview can no longer be applied, even if fetching the draft
  // fails. Only refresh Data. Never repeat an upload or a paid transcription.
  const failed = async (error: unknown, request: number) => {
    let fresh: Draft | undefined;
    if (error instanceof Problem && error.status === 412) setRead(null);
    const reason = await reviewConflict(error, meet, (draft) => { fresh = draft; });
    if (request !== latest.current) return;
    if (error instanceof Problem && error.status === 412) onReview?.(fresh ?? null);
    setProblem(reason instanceof Error ? reason.message : tr("Det gick inte."));
    // Leave ordinary errors in the drawer. The page behind it must not
    // repeat a stale warning after a successful read. Pass changes to
    // the login, home or draft on to the shared session.
    if (reason instanceof Problem && [401, 403, 409, 412].includes(reason.status)) onFail?.(reason);
  };

  // Checking the home refreshes Data's callbacks. Only focus the panel when
  // it opens, so the person reading the module list keeps their place.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => { if (choices.length) choose.current?.focus(); }, [choices]);

  // Only the chosen file leaves the browser. Invalidate an older preview
  // and its pending response as soon as a new selection is made.
  const select = (files: FileList | null) => {
    if (!files?.length || locked) return;
    if (files.length === 1) return void take(files[0]!);
    latest.current++;
    setRead(null);
    setProblem("");
    setChoices(Array.from(files));
  };

  const take = async (file: File) => {
    if (locked) return;
    if (choices.length) input.current?.focus();
    setChoices([]);
    const request = ++latest.current;
    setRead({ name: file.name, state: "reading" });
    setProblem("");
    try {
      const answer = await planning.read(meet, file);
      if (request !== latest.current) return;
      setRead("pages" in answer ? { name: file.name, state: "ai", pages: answer.pages, file } : { name: file.name, state: "read", preview: answer.preview });
    } catch (error) {
      if (request !== latest.current) return;
      setRead({ name: file.name, state: "failed" });
      await failed(error, request);
    }
  };

  // Anläggning från CAD (CAD-11): fetched with the planner's login, read, nothing put in yet.
  const fromCad = async (choice: CadChoice) => {
    if (locked) return;
    setChoices([]);
    const request = ++latest.current;
    setRead({ name: choice.name, state: "reading", cad: true });
    setProblem("");
    try {
      const preview = await planning.readCad(meet, choice.id);
      if (request !== latest.current) return;
      setRead({ name: preview.cad?.name ?? choice.name, state: "read", preview, listedRevision: choice.revision });
    } catch (error) {
      if (request !== latest.current) return;
      setRead({ name: choice.name, state: "failed", cad: true });
      await failed(error, request);
    }
  };

  // A format switch asks only for the price. It must never start the AI.
  const price = async (kind: Avskrift, rewrite?: number[]) => {
    if (read?.state !== "ai" || !read.file) return;
    const request = ++latest.current;
    const { name, file } = read;
    setRead({ name, state: "reading" });
    setProblem("");
    try {
      const answer = await planning.read(meet, file, undefined, "own", kind, undefined, rewrite);
      if (request !== latest.current) return;
      if (!("pages" in answer) || answer.pages.format !== kind) throw new Error(tr("Kunde inte bekräfta priset för valt underlag."));
      setRead({ name, state: "ai", pages: answer.pages, file });
    } catch (error) {
      if (request !== latest.current) return;
      setRead(read);
      await failed(error, request);
    }
  };

  // Skriv av (IMPORT-05): only now does anything go to the AI, as lists or as the track picture.
  const transcribe = async (kind: "lists" | "picture" | "graph", by: AiBy) => {
    if (read?.state !== "ai" || !read.file) return;
    const request = ++latest.current;
    const { name, pages, file } = read;
    setRead({ name, state: "writing", pages });
    setProblem("");
    try {
      const answer = await planning.read(meet, file, kind, by, undefined, pages.quote, pages.rewrite);
      if (request !== latest.current) return;
      if ("pages" in answer) {
        setProblem(tr("Villkoren för avskriften har ändrats. Kontrollera pris, mottagare och betalare och välj på nytt."));
      }
      const transcribed = pages.saved === pages.pages ? tr("Sparad avskrift")
        : by === "own" ? tr("Egen AI på hubben")
        : pages.trainmeet_ai?.own_ai ? tr("Egen AI på kontot") : tr("TrainMeets AI");
      setRead("pages" in answer ? { name, state: "ai", pages: answer.pages, file } : { name, state: "read", preview: answer.preview, transcribed });
    } catch (error) {
      if (request !== latest.current) return;
      // The Hub can have saved some or all pages before the response was lost.
      // A new read checks the saved work before offering a new price.
      if (error instanceof Problem && (error.status === 0 || error.status >= 500)) {
        setRead({ name, state: "failed" });
        await failed(new Problem(tr("Avskriften kunde inte bekräftas. Välj samma fil igen för att se vilka sidor som redan är avskrivna."), error.status), request);
      } else {
        setRead({ name, state: "ai", pages, file });
        await failed(error, request);
      }
    }
  };

  const apply = async () => {
    if (read?.state !== "read" || !read.preview.review || busy) return;
    const request = ++latest.current;
    setBusy(true);
    setProblem("");
    try {
      const draft = await planning.apply(meet, read.preview.source.id, read.preview.review);
      if (request !== latest.current) return;
      onApplied(draft);
    } catch (error) {
      if (request !== latest.current) return;
      if (error instanceof Problem && (error.status === 0 || error.status >= 500)) {
        // The source may already be in the draft. Invalidate the comparison
        // even if we also lose the GET. Never retry either POST.
        setRead(null);
        const fresh = await planning.draft(meet).catch(() => null);
        if (request !== latest.current) return;
        onReview?.(fresh, read.preview.source);
      } else {
        if (error instanceof Problem && error.status === 409) setRead(null);
        await failed(error, request);
      }
    }
    setBusy(false);
  };

  const transcription = read?.state === "ai" || read?.state === "writing" ? read.pages : null;
  const saved = transcription && transcription.saved === transcription.pages;
  const preview = read?.state === "read" ? read.preview : null;
  const fileLine = preview ? readLine(preview)
    : saved ? tr("Sparad avskrift")
    : read?.state === "writing" ? tr("Skannad · skrivs av med AI")
    : read?.state === "ai" ? tr("Skannad · välj avskrift")
    : read && "cad" in read && read.cad ? tr("Anläggning från CAD") : tr("Underlag");
  const assembly = preview?.source.kind === "cad_assembly" ? preview.cad : null;
  const listedRevision = read?.state === "read" ? read.listedRevision : undefined;
  const selection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!assembly) return;
    selection.current?.focus({ preventScroll: true });
    selection.current?.scrollIntoView({ block: "nearest" });
  }, [assembly]);
  return (
    <dialog id="drawer" className="lada" ref={dialog} aria-labelledby="drawer-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
      <div className="lada-bakgrund" onClick={busy ? undefined : onClose} />
      <div className="lada-panel">
        <header>
          <h2 id="drawer-title">{tr("Lägg till underlag")}</h2>
          <button type="button" className="ikon" aria-label={tr("Stäng")} disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="lada-innehall">
          <label
            className={"slapp" + (over ? " over" : "")}
            id="drop"
            onDragOver={(event) => {
              event.preventDefault();
              if (!locked) setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              select(event.dataTransfer.files);
            }}
          >
            <input id="file" ref={input} disabled={locked} type="file" multiple
              accept=".json,.gz,application/json,.odt,.zip,.xlsx,.csv,.pdf,application/pdf,.jpg,.jpeg,.png,image/jpeg,image/png"
              className="osynlig" onChange={event => { select(event.target.files); event.target.value = ""; }} />
            <b>{tr("Släpp filer här eller välj på enheten")}</b>
            <span>{tr("Planeringsfil, stationslistor, graf eller banbild. Du granskar en fil i taget.")}</span>
          </label>
          {choices.length > 0 && (
            <section id="valj-fil" aria-labelledby="filval">
              <h3 id="filval" ref={choose} tabIndex={-1}>{choices.length} {tr("filer · välj en att läsa")}</h3>
              <p className="liten">{tr("Filerna finns kvar på din enhet. Bara den du väljer skickas till Hubben.")}</p>
              <ol>
                {choices.map((file, index) => (
                  <li key={index}>
                    <button type="button" onClick={() => void take(file)}>
                      <span className="liten">{index + 1}</span>
                      <bdi>{file.name}</bdi>
                      <span className="liten">{sourceSize(file)}</span>
                      <strong>{tr("Läs")}</strong>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {read && (
            <ul id="files" className="filer" aria-live="polite">
              <li>
                <span className="kalla">{read.state === "read" ? sourceType(read.preview.source.kind).tag : "cad" in read && read.cad ? "CAD" : tr("FIL")}</span>
                <div>
                  <b dir="auto">{read.name}</b>
                  <div className="liten">{fileLine}</div>
                </div>
                {read.state === "reading" && <span className="pill likely">{tr("Läser …")}</span>}
                {read.state === "ai" && <span className="pill unsure">{read.pages.saved === read.pages.pages ? tr("Avskriven") : tr("Behöver AI")}</span>}
                {read.state === "writing" && <span className="pill likely">{saved ? tr("Läser …") : tr("Skriver av …")}</span>}
                {read.state === "read" && <span className="pill sure">{tr("Läst")}</span>}
                {read.state === "failed" && <span className="pill conflict">{tr("Gick inte")}</span>}
              </li>
            </ul>
          )}
          {problem && (
            <p id="drawer-problem" ref={warning} tabIndex={-1} className="problem" role="alert">
              {problem}
            </p>
          )}
          {preview && (
            <div id="preview">
              {preview.review ? (
                <p id="preview-revision" className="liten">{tr("Jämfört med utkastets revision")} {preview.review.revision}.</p>
              ) : (
                <p role="alert" className="problem">{tr("Hubben behöver uppdateras innan det går att lägga in underlaget.")}</p>
              )}
              <p className="overrubrik">{tr("Underlagets nivå")}</p>
              <Steg id="levels" level={preview.report.level} />
              {preview.source.kind === "station_lists" && preview.report.verdicts?.length ? (
                <Domar preview={preview} text={tr("Utkastet ändras inte. Varje lista får en dom, rad för rad (IMPORT-27).")} />
              ) : (
                <div className="andras">
                  <b>{tr("Det här ändras i utkastet")}</b>
                  <p id="changes">{describePreview(preview)}</p>
                  {preview.source.kind === "station_lists" ? (
                    <p className="liten" id="derived">
                      {tr("Härlett ur listorna: platstyperna och sträckorna är osäkra tills du bekräftar dem i Bana. Banbilden, grafen eller planeringsfilen höjer nivån.")}
                    </p>
                  ) : preview.source.kind === "station_outside" ? null : preview.source.kind === "cad_assembly" ? (
                    <div className="liten" id="derived">
                      {preview.report.notes?.map((note, i) => <p key={i}>{note}</p>)}
                    </div>
                  ) : preview.source.kind === "track_picture" || preview.source.kind === "graph_picture" ? (
                    <p className="liten" id="derived">
                      {preview.report.notes?.[0] ?? tr("Banbilden sparas som underlag.")}
                    </p>
                  ) : (
                    <p className="liten">{tr("Allt får källa och säkerhet och syns som kolumner i Data.")}</p>
                  )}
                </div>
              )}
              {preview.report.left_out?.length ? (
                <div className="att-kolla" id="left-out">
                  <b>{tr("Det här följer inte med")}</b>
                  <ul>{preview.report.left_out.map((note, i) => <li key={i}>{note}</li>)}</ul>
                </div>
              ) : null}
              {preview.source.kind !== "station_lists" && preview.report.verdicts?.length ? (
                <Domar preview={preview} text={tr("Stationslistorna som redan är underlag får en dom var, rad för rad, mot planeringsfilen (IMPORT-27).")} />
              ) : null}
              {assembly && (
                <section ref={selection} id="cad-review" aria-labelledby="cad-review-title" tabIndex={-1}>
                  <h3 id="cad-review-title">{assembly.name}</h3>
                  <p className="liten">{tr("Revision {0} · {1} · {2}", assembly.revision, assembly.scale, plural(assembly.modules.length, tr("modul"), tr("moduler")))}</p>
                  {listedRevision !== undefined && listedRevision !== assembly.revision && (
                    <p className="att-kolla" role="status">
                      {tr("Listan visade revision")} {listedRevision}{tr(". Granska den hämtade revisionen innan du lägger in den.")}
                    </p>
                  )}
                  <details open={assembly.modules.length <= 8}>
                    <summary>{tr("Moduler som följer med")}</summary>
                    <ul>
                      {assembly.modules.map((part, i) => (
                        <li key={i}>
                          <span>{part.number}</span>
                          <b>{part.name}</b>
                          <span>{tr("Version")} {part.version}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                  <p className="liten">{tr("Hela anläggningen följer med. Ändra urvalet i CAD om du vill använda andra moduler.")}</p>
                </section>
              )}
              {preview.source.kind === "cad_assembly" ? (
                <div className="kostnad">
                  <b>{tr("Ingen AI")}</b>
                  <span>{tr("Anläggningen läses med kod ur modulernas riktiga geometri. Inga tokens. Den följer med versionerna till träffens Pi.")}</span>
                </div>
              ) : read?.state === "read" && read.transcribed ? (
                <div className="kostnad">
                  <b>{read.transcribed}</b>
                  <span>{tr("Avskriften är läst med kod. Allt är osäkert tills du bekräftar det.")}</span>
                </div>
              ) : (
                <div className="kostnad">
                  <b>{tr("Ingen AI")}</b>
                  <span>{tr("Filen läses med kod. Inga tokens.")}</span>
                </div>
              )}
            </div>
          )}
          {(read?.state === "ai" || read?.state === "writing") && <Skriv key={read.pages.quote ?? read.name} pages={read.pages} onPrice={(kind, rewrite) => void price(kind, rewrite)} writing={read.state === "writing"} onWrite={(kind, by) => void transcribe(kind, by)} />}
          <details className="filformat">
            <summary>{tr("Vilka filer kan jag använda?")}</summary>
            <p>{tr("Tellurians planeringsfil (JSON), stationslistorna (ODT, ZIP, Excel, CSV eller PDF) eller banbilden på sidan Topologi i Tellurians PDF. Utan planeringsfilen bygger listorna utkastet och banbilden bekräftar banan.")}</p>
            <p>{tr("Skannade listor, foton av banan och grafen som bild (JPEG eller PNG) kan skrivas av med AI. Du får se alternativen först.")}</p>
          </details>
          <FranCad meet={meet} busy={locked || read?.state === "reading"} onRead={(choice) => void fromCad(choice)} initial={cad ?? null} />
        </div>
        <footer>
          <button id="apply" type="button" className="primar" disabled={!preview?.review || busy} onClick={() => void apply()}>
            {tr("Lägg in i utkastet")}
          </button>
          <button type="button" className="lank" disabled={busy} onClick={onClose}>
            {tr("Avbryt")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/** Anläggning från CAD (CAD-11, K4): the planner's assemblies in TrainMeet CAD, each read like
 * a file. Grey, with the reason, without CAD for this hub or a login with TrainMeet ID. */
export function FranCad({ meet, busy, onRead, initial = null }: { meet: string; busy: boolean; onRead: (choice: CadChoice) => void; initial?: CadAssemblies | null }) {
  const [found, setFound] = useState<CadAssemblies | null>(initial);
  useEffect(() => {
    if (initial) return;
    let live = true;
    planning
      .cadAssemblies(meet)
      .then((given) => live && setFound(given))
      .catch((error: unknown) => live && setFound({ available: false, reason: error instanceof Error ? error.message : tr("TrainMeet CAD går inte att nå just nu."), assemblies: [] }));
    return () => {
      live = false;
    };
  }, [meet, initial]);
  const assemblies = found?.assemblies ?? [];
  return (
    <section id="cad" className={"fran-cad" + (found && !found.available ? " gra" : "")} aria-labelledby="cad-title">
      <div className="fran-cad-rubrik">
        <b id="cad-title">{tr("Anläggning från CAD")}</b>
        <span className="liten">{tr("Exakta platser och längder i Bana, ur modulernas riktiga geometri.")}</span>
      </div>
      {!found ? (
        <p className="liten">{tr("Frågar CAD …")}</p>
      ) : !found.available ? (
        <p className="liten" id="cad-grey">
          {found.reason}
        </p>
      ) : assemblies.length === 0 ? (
        <p className="liten" id="cad-empty">
          {tr("Du har inga anläggningar i CAD än. Lägg ihop modulerna under Anläggningar i TrainMeet CAD.")}
        </p>
      ) : (
        <ul className="filer" id="cad-list">
          {assemblies.map((choice) => (
            <li key={choice.id}>
              <span className="kalla">CAD</span>
              <div>
                <b>{choice.name}</b>
                <div className="liten">{`${plural(choice.modules, tr("modul"), tr("moduler"))} · ${choice.scale} · revision ${choice.revision} · ${choice.owner}` + (choice.problems ? tr(" · {0} att kolla i CAD", plural(choice.problems, tr("sak"), tr("saker"))) : "")}</div>
              </div>
              <button type="button" className="sekundar" disabled={busy} aria-label={tr("Läs {0}", choice.name)} onClick={() => onRead(choice)}>
                {tr("Läs")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Domar({ preview, text }: { preview: ImportPreview; text: string }) {
  return (
    <div className="andras" id="verdicts">
      <b>{tr("Stationslistorna prövade mot planeringsfilen")}</b>
      <p className="liten">{text}</p>
      <ul className="domar">
        {(preview.report.verdicts ?? []).map((verdict) => (
          <li key={verdict.document}>
            <span className={`pill ${verdict.differences?.length ? "conflict" : "sure"}`}>{verdict.differences?.length ? tr("Skiljer") : tr("Stämmer")}</span>
            <span>
              <b>{verdict.document}</b>
              <span className="liten">{tr(" · {0} av {1} tågbesök stämmer", verdict.agreeing, verdict.rows)}</span>
              {(verdict.differences ?? []).slice(0, 5).map((difference) => (
                <span key={difference} className="liten skillnad">
                  {difference}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}


/** Sidor att skriva av (IMPORT-05): what the scanned file needs, before anything goes to the AI. */
type Avskrift = "lists" | "picture" | "graph";
/** Who writes it down: the hub's own AI, or TrainMeets AI through the meter in ID (#79). */
export type AiBy = "own" | "trainmeet";

/** 12 400 as Swedish writes it, with a space that does not break. */
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");

export function Skriv({ pages, writing, onWrite, onPrice }: { pages: AiPages; onPrice?: (kind: Avskrift, rewrite?: number[]) => void; writing: boolean; onWrite: (kind: Avskrift, by: AiBy) => void }) {
  const left = pages.pages - pages.saved;
  const chosen = pages.format ?? "lists";
  // Egen AI is the first choice; TrainMeets AI is chosen by the planner, after being told
  // where the pages go and who pays (TK12, TK16).
  const offer = pages.trainmeet_ai ?? null;
  const enough = offer !== null && offer.available >= offer.price;
  const [by, setBy] = useState<AiBy | null>(pages.model ? "own" : null);
  const [page, setPage] = useState(1);
  const expired = pages.expired ?? [];
  const ready = !expired.length && (!left || (by === "own" && Boolean(pages.model)) || (by === "trainmeet" && enough));
  const write = (kind: Avskrift) => {
    if (kind === chosen) onWrite(kind, by ?? "own");
    else onPrice?.(kind);
  };
  const names = { lists: tr("stationslista"), picture: tr("banbild"), graph: tr("graf") };
  const label = (kind: Avskrift, text: string) => {
    if (chosen !== kind) return tr("Visa pris för ") + names[kind];
    if (writing) return left ? tr("Skriver av …") : tr("Läser …");
    return left ? text : tr("Läs avskriften");
  };
  return (
    <div id="ai-pages">
      <div className="andras">
        <b>{expired.length ? tr("Den betalda avskriften har gått ut") : pages.rewrite?.length ? tr("Ny avskrift för sida ") + pages.rewrite.join(", ") : left ? tr("Filen är skannad och behöver AI") : tr("Avskriften finns redan")}</b>
        <p>{tr("Pris för")} {names[chosen]}. {chosen === "picture" ? tr("Bara första sidan läses.") : tr("Varje unik sida räknas en gång.")}</p>
        {!!pages.rewrite?.length && <p>{tr("Du får granska ändringarna innan du lägger in dem i utkastet.")}</p>}
        {!!expired.length && <p role="alert">{tr("ID sparar svaret i ett dygn. Sida")} {expired.join(", ")} {tr("saknas i Hubben. Inget mer har dragits. En ny avskrift kräver ett nytt godkännande.")}</p>}
        <p id="ai-count">
          {left ? tr("{0} att skriva av", plural(left, tr("sida"), tr("sidor")))
            : tr("{0} · kostar inget", plural(pages.saved, tr("sida redan avskriven"), tr("sidor redan avskrivna")))}
          {/* The price before the AI starts (IMPORT-05): TrainMeets AI's tokens, 12 a page,
              when it is chosen or the only way; else about what the own AI service counts. */}
          {(by === "trainmeet" || !pages.model) && offer && left
            ? offer.own_ai
              ? tr(" · inga tokens")
              : ` · ${thousands(offer.price)} tokens`
            : left && pages.tokens
              ? tr(" · cirka {0} tokens", thousands(pages.tokens))
              : ""}
          {left && pages.saved ? tr(" · {0}, kostar inget", plural(pages.saved, tr("redan avskriven"), tr("redan avskrivna"))) : ""}
        </p>
        <p className="liten">{tr("AI:n skriver bara av vad som står, och koden läser det. Allt blir osäkert tills du bekräftar det. Välj vad filen är: en stationslista (det som står om fordonen i tåget skrivs inte av), en bild av banan, som blir bakgrunden i Bana, eller grafen, där linjernas stationer skrivs av.")}</p>
      </div>
      {!left ? <p>{tr("Inget skickas till AI:n.")}</p> : !expired.length && <div className="kostnad">
        {offer ? (
          <label className="val">
            <input type="radio" name="ai-by" value="own" checked={by === "own"} disabled={writing || !pages.model} onChange={() => setBy("own")} /> <b>{tr("Egen AI")}</b>
          </label>
        ) : (
          <b>{tr("Egen AI")}</b>
        )}
        {pages.model ? (
          <span>{plural(left, tr("sida"), tr("sidor"))} {tr("betalas av din AI-tjänst (")}{pages.model}).</span>
        ) : (
          <span>
            {tr("Ingen egen AI är inkopplad än. Koppla in den under")}{" "}
            <a href="/installningar#ai" className="understruken">
              {tr("Inställningar → Den här hubben → AI")}
            </a>{" "}
            {tr("och tryck sedan Skriv av.")}
          </span>
        )}
      </div>}
      {offer && left && !expired.length ? (
        <div className="kostnad" id="trainmeet-ai">
          <label className="val">
            <input type="radio" name="ai-by" value="trainmeet" checked={by === "trainmeet"} disabled={writing || !enough} onChange={() => setBy("trainmeet")} />{" "}
            <b>{offer.own_ai ? tr("Egen AI på kontot") : tr("TrainMeets AI")}</b>
          </label>
          <span>
            {offer.own_ai
              ? tr("Sidorna läses av den egna AI:n som {0} har kopplat in i TrainMeet ID ({1}). Inga tokens dras.", offer.payer, offer.own_ai)
              : tr("Sidorna läses av {0}. {1} tokens dras från {2}, som har {3} kvar.", offer.where, thousands(offer.price), offer.payer, thousands(offer.available))}
          </span>
          {enough ? null : <span className="liten"><OutOfTokens /></span>}
        </div>
      ) : null}
      <div className="knapprad">
        <button type="button" id="transcribe" className="primar" disabled={writing || (chosen === "lists" && !ready)} onClick={() => write("lists")}>
          {label("lists", left ? tr("Skriv av {0} som stationslista", plural(left, tr("sida"), tr("sidor"))) : tr("Läs avskriften"))}
        </button>
        <button type="button" id="transcribe-picture" className="sekundar" disabled={writing || (chosen === "picture" && !ready)} onClick={() => write("picture")}>
          {label("picture", tr("Skriv av som banbild"))}
        </button>
        <button type="button" id="transcribe-graph" className="sekundar" disabled={writing || (chosen === "graph" && !ready)} onClick={() => write("graph")}>
          {label("graph", tr("Skriv av som graf"))}
        </button>
      </div>
      {onPrice && pages.pageCount && !pages.rewrite?.length && (!left || !!expired.length) ? (
        <div className="knapprad">
          {!expired.length && pages.pageCount > 1 && <label>{tr("Sida")}{" "}
            <select id="rewrite-page" value={page} disabled={writing} onChange={event => setPage(Number(event.target.value))}>
              {Array.from({ length: pages.pageCount }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>}
          <button type="button" className="sekundar" id="rewrite-price" disabled={writing} onClick={() => onPrice(chosen, expired.length ? expired : [page])}>{tr("Visa pris för ny avskrift")}</button>
        </div>
      ) : null}
      {onPrice && !!pages.rewrite?.length && <button type="button" className="sekundar" id="keep-transcript" disabled={writing} onClick={() => onPrice(chosen)}>{tr("Tillbaka till tidigare avskrift")}</button>}
    </div>
  );
}
