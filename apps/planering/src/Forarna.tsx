import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { InstructionText } from "@trainmeet/hubben";
import { planning, reviewWrite, type Draft, type InstructionLanguage, type PaperReadingPayer, type PaperReadingSettings } from "./api";
import type { Duty, Package } from "./data";
import { Originals } from "./Originals";
import { LANGUAGE } from "./i18n";

// Förarna (PLAN-40, LOK-34, LF21): the duties per driver level, as the papers' fronts say it,
// and the general instructions the duties refer to, as text or as a PDF. They are kept in the
// meet package, the text in the package's about and the PDF as its attachment, and go with the
// next version to Drift, where Lokföraren shows what there is. And the meet's choice of whose
// tokens read a duty a driver photographs because it is missing from the plan (LOK-33): the
// meet's or the driver's own, kept in the hub, not in the package. Swedish and English (ST10).

export type Language = "sv" | "en";
// The meet package can carry more languages than the planning interface (ST10).
const languages: InstructionLanguage[] = ["sv", "en", "da", "nb", "de"];

export const LEVELS: [string, Record<Language, string>][] = [
  ["easy", { sv: "Lätt", en: "Easy" }],
  ["medium", { sv: "Medel", en: "Medium" }],
  ["experienced", { sv: "Erfaren", en: "Experienced" }],
  ["", { sv: "Utan svårighet", en: "No difficulty" }],
];

export const TEXT = {
  sv: {
    title: "Förarna",
    unavailable: "Det går inte att bekräfta vem som betalar just nu.",
    retry: "Försök igen",
    empty: "Lägg till underlag i Data först.",
    duties: "Köruppdragen per nivå",
    dutiesNote: "Föraren anger sin nivå i Lokföraren, och listan visar de passande först.",
    none: "Träffen har inga köruppdrag. Förarna väljer då ett tåg och kör efter tidtabellen.",
    count: (count: number) => (count === 1 ? "1 köruppdrag" : `${count} köruppdrag`),
    instructions: "Allmänna instruktioner till förarna",
    instructionsLink: "Instruktioner",
    payerLink: "Vem betalar?",
    dutiesLink: "Köruppdrag",
    unsaved: "Osparad text",
    preview: "Förhandsvisa texten",
    dismiss: "Dölj förhandsvisningen",
    previewTitle: "Så delar Lokföraren upp texten i rutan",
    noText: "Det finns ingen text på det här språket.",
    instructionsNote: "Lägg in det som köruppdragen hänvisar till. Både text och PDF följer med nästa version till Lokföraren.",
    language: "Språk",
    languages: { sv: "Svenska", en: "Engelska", da: "Danska", nb: "Norska", de: "Tyska" } satisfies Record<InstructionLanguage, string>,
    inDraft: "Sparad text",
    noSaved: "Ingen text är sparad i utkastet.",
    fallback: "Lokföraren kan visa text på ett annat språk om förarens språk saknas.",
    review: "Granska ändringen",
    mine: "Din text",
    changed: "Nu i utkastet",
    removed: "Texten har tagits bort ur utkastet.",
    compare: "Du sparar i nästa steg.",
    keep: "Behåll min text",
    keepEmpty: "Behåll fältet tomt",
    take: "Använd sparad text",
    clear: "Använd det tomma fältet",
    text: "Instruktionerna som text",
    save: "Spara texten",
    textLost: "Sparningen kunde inte bekräftas.",
    textRejected: "Utkastet har ändrats. Ditt val sparades inte.",
    textHere: "Samma text finns i utkastet.",
    textEmpty: "Det finns ingen text på det här språket i utkastet.",
    textLocal: "Din text skiljer sig från utkastet. Kontrollera den innan du sparar igen.",
    saved: "Instruktionerna är sparade i utkastet. De följer med nästa version.",
    pdf: "Instruktionerna som PDF",
    noPdf: "Ingen PDF är inlagd.",
    upload: "Lägg in PDF",
    replace: "Byt PDF",
    remove: "Ta bort PDF:en",
    show: "Visa",
    readOnly: "Bara arrangören ändrar instruktionerna.",
    oldCopy: "Du ser den gamla kopian. Spara undan egen text innan du laddar om.",
    previous: "Tidigare fil",
    pdfSaved: "PDF:en är inlagd i utkastet.",
    pdfRemoved: "PDF:en är borttagen ur utkastet.",
    pdfRejected: "Utkastet har ändrats. Ditt val sparades inte. Granska PDF:en i det nya utkastet.",
    pdfUncertain: "Sparningen kunde inte bekräftas. Kontrollera om rätt PDF finns i utkastet innan du väljer igen.",
    size: (kilobytes: number) => `${kilobytes} kB`,
    paper: "När en förare fotar ett köruppdrag",
    paperNote: "Saknas tjänsten i planen kan Lokföraren läsa tidtabellen från förarens foton.",
    paperLegend: "AI-läsning av köruppdrag som saknas",
    meetTokens: "Träffens tokens",
    meetTokensNote: "Föraren behöver inget konto. Klubben betalar för sin träff i TrainMeet ID. Annars betalar den som gör valet.",
    driverTokens: "Förarens egna tokens",
    driverTokensNote: "Kräver att föraren har TrainMeet ID. Förval.",
    balance: (title: string, available: number) => `${title} har ${available} tokens kvar.`,
    price: (perPage: number) => `Med TrainMeets AI kostar en sida ${perPage} tokens och fyra sidor ${perPage * 4}. Med egen AI på kontot går det inte åt några tokens.`,
    ownAi: (model: string) => `Hubben har egen AI (${model}): den läser fotona utan tokens.`,
    noAi: "Hubben har ingen egen AI och når inte TrainMeets AI. Förarna kan inte få pappret läst här.",
    paperSaved: (meet: boolean): string => (meet ? "Träffens tokens läser fotade köruppdrag." : "Förarens egna tokens läser fotade köruppdrag."),
    paperReadOnly: "Bara arrangören ändrar valet.",
  },
  en: {
    title: "Drivers",
    unavailable: "The payer could not be confirmed.",
    retry: "Try again",
    empty: "Add a source in Data first.",
    duties: "The duties by level",
    dutiesNote: "The driver gives a level in Lokföraren, and the list shows matching duties first.",
    none: "The meet has no duties. The drivers then choose a train and drive by the timetable.",
    count: (count: number) => (count === 1 ? "1 duty" : `${count} duties`),
    instructions: "General instructions for drivers",
    instructionsLink: "Instructions",
    payerLink: "Who pays?",
    dutiesLink: "Duties",
    unsaved: "Unsaved text",
    preview: "Preview text",
    dismiss: "Hide preview",
    previewTitle: "How Lokföraren displays the text in the field",
    noText: "There is no text in this language.",
    instructionsNote: "Add the instructions referenced by the duties. The next version includes both text and PDF in Lokföraren.",
    language: "Language",
    languages: { sv: "Swedish", en: "English", da: "Danish", nb: "Norwegian", de: "German" } satisfies Record<InstructionLanguage, string>,
    inDraft: "Saved text",
    noSaved: "No text is saved in the draft.",
    fallback: "Lokföraren may show text in another language if the driver’s language is missing.",
    review: "Review the change",
    mine: "Your text",
    changed: "Now in the draft",
    removed: "The text was removed from the draft.",
    compare: "Save in the next step.",
    keep: "Keep my text",
    keepEmpty: "Keep the field empty",
    take: "Use saved text",
    clear: "Use the empty field",
    text: "The instructions as text",
    save: "Save the text",
    textLost: "We could not confirm the save.",
    textRejected: "The draft has changed. Your choice was not saved.",
    textHere: "The same text is in the draft.",
    textEmpty: "The draft has no text for this language.",
    textLocal: "Your text differs from the draft. Check it before you save again.",
    saved: "The instructions are saved in the draft. They go with the next version.",
    pdf: "The instructions as PDF",
    noPdf: "No PDF is added.",
    upload: "Add PDF",
    replace: "Replace PDF",
    remove: "Remove the PDF",
    show: "Show",
    readOnly: "Only the organiser changes the instructions.",
    oldCopy: "You are viewing the old copy. Keep a copy of your own text before reloading.",
    previous: "Previous file",
    pdfSaved: "The PDF is added to the draft.",
    pdfRemoved: "The PDF is removed from the draft.",
    pdfRejected: "The draft has changed. Your choice was not saved. Review the PDF in the new draft.",
    pdfUncertain: "We could not confirm the save. Check whether the right PDF is in the draft before choosing again.",
    size: (kilobytes: number) => `${kilobytes} kB`,
    paper: "When a driver photographs a duty",
    paperNote: "If the plan lacks a duty, Lokföraren can read the timetable from the driver’s photos.",
    paperLegend: "AI reading of missing duties",
    meetTokens: "The meet's tokens",
    meetTokensNote: "The driver needs no account. The club pays for its meet in TrainMeet ID. Otherwise, the person making this choice pays.",
    driverTokens: "The driver's own tokens",
    driverTokensNote: "The driver needs TrainMeet ID. The default.",
    balance: (title: string, available: number) => `${title} has ${available} tokens left.`,
    price: (perPage: number) => `With TrainMeet AI, one page costs ${perPage} tokens and four pages cost ${perPage * 4}. Using the account’s own AI costs no tokens.`,
    ownAi: (model: string) => `The hub has its own AI (${model}): it reads the photos without tokens.`,
    noAi: "The hub has no AI of its own and does not reach TrainMeet’s AI. The drivers cannot have a paper read here.",
    paperSaved: (meet: boolean): string => (meet ? "The meet's tokens read photographed duties." : "The driver's own tokens read photographed duties."),
    paperReadOnly: "Only the organiser changes the choice.",
  },
};

type Text = (typeof TEXT)["sv"];
type Edit = { base: string; value: string };

/** A duty as the paper's front says it: start and end with time and place, and the trains. */
export function dutyFront(duty: Duty, pkg: Package): string {
  const trains = new Map((pkg.trains ?? []).map((train) => [train.id, train]));
  const places = new Map((pkg.places ?? []).map((place) => [place.id, place.name]));
  const legs = duty.legs ?? [];
  const first = legs[0];
  const last = legs.at(-1);
  const call = (train: string | undefined, id: string | undefined) => trains.get(train ?? "")?.calls.find((found) => found.id === id);
  const start = first ? call(first.train, first.from_call) : undefined;
  const end = last ? call(last.train, last.to_call) : undefined;
  const numbers = [...new Set(legs.map((leg) => trains.get(leg.train)?.number ?? leg.train))].join(", ");
  const at = (found: typeof start, arrival: boolean) => (found ? `${(arrival ? (found.arrival ?? found.departure) : (found.departure ?? found.arrival)) ?? ""} ${places.get(found.place) ?? found.place}`.trim() : "");
  return `${at(start, false)} – ${at(end, true)} · ${numbers}`;
}

/** The duties by level, in the order Lätt, Medel, Erfaren and those without one. */
export function byLevel(pkg: Package): [string, Duty[]][] {
  const duties = pkg.duties ?? [];
  return LEVELS.map(([level]) => [level, duties.filter((duty) => (duty.level ?? "") === level)] as [string, Duty[]]).filter(([, found]) => found.length > 0);
}

export type ForarnaProps = {
  onPending?: (pending: boolean) => void;
  onUnavailable?: () => void;
  stale?: boolean;
  admin: boolean;
  meet: string;
  draft: Draft | null;
  language?: Language;
  onDraft: (draft: Draft) => void;
  onTell: (text: string, good?: boolean) => void;
  onFail: (error: unknown) => void;
  /** Given in tests; the page reads it from the hub itself. */
  paperReading?: PaperReadingSettings | null;
};

/** A payer response belongs to a single meet and permission state. */
function PayerChoice({ meet, admin, onFail, onTell, paperReading, text }: Pick<ForarnaProps, "meet" | "admin" | "onFail" | "onTell" | "paperReading"> & { text: Text }) {
  const [reading, setReading] = useState<PaperReadingSettings | null>(paperReading ?? null);
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    if (!paperReading) {
      void planning.paperReading(meet).then(
        found => { if (active.current) setReading(found); },
        () => { if (active.current) setFailed(true); },
      );
    }
    return () => { active.current = false; };
  }, [meet, paperReading, attempt]);
  const choose = async (payer: PaperReadingPayer) => {
    if (!admin || !reading?.may_change || choosing || failed) return;
    setChoosing(true);
    try {
      const updated = await planning.choosePaperReading(meet, payer);
      if (!active.current) return;
      setReading(updated);
      onTell(text.paperSaved(updated.payer === "meet"), true);
    } catch (error) {
      if (!active.current) return;
      setFailed(true);
      onFail(error);
    } finally {
      if (active.current) setChoosing(false);
    }
  };
  if (failed) return (
    <section className="kort" id="forarna-papper" tabIndex={-1}>
      <h2>{text.paper}</h2>
      <p role="status">{text.unavailable}</p>
      <button type="button" onClick={() => { setFailed(false); setReading(null); retry(n => n + 1); }}>{text.retry}</button>
    </section>
  );
  if (!reading) return <section className="kort" id="forarna-papper" tabIndex={-1} aria-busy="true"><h2>{text.paper}</h2></section>;
  return <PaperReading reading={{ ...reading, may_change: admin && reading.may_change }} busy={choosing} text={text} onChoose={(payer) => void choose(payer)} />;
}

export function ForarnaPage({ admin, onPending, onUnavailable, stale, meet, draft, language = LANGUAGE, onDraft, onTell, onFail, paperReading = null }: ForarnaProps) {
  const text: Text = TEXT[language];
  const pkg = draft?.package ?? null;
  const [lang, setLang] = useState<InstructionLanguage>("sv");
  const [preview, setPreview] = useState(false);
  const kept = pkg?.about?.[lang]?.instructions ?? "";
  const [edits, setEdits] = useState<Partial<Record<InstructionLanguage, Edit>>>({});
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const comparison = useRef<HTMLElement>(null);
  const focusReview = useRef<InstructionLanguage | null>(null);
  const [textReview, setTextReview] = useState<{ draft: Draft; lang: InstructionLanguage; uncertain: boolean } | null>(null);
  const textNotice = useRef<HTMLParagraphElement>(null);
  const reviewingText = textReview && textReview.draft === draft && textReview.lang === lang;
  const [pdfReview, setPdfReview] = useState<{ draft: Draft; uncertain: boolean } | null>(null);
  const pdfNotice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!pdfReview || document.activeElement === field.current) return;
    pdfNotice.current?.focus({ preventScroll: true });
    pdfNotice.current?.scrollIntoView({ block: "center" });
  }, [pdfReview]);
  const written = edits[lang]?.value ?? kept;
  const saved = languages.filter(key => pkg?.about?.[key]?.instructions?.trim());
  const pending = languages.filter(key => edits[key] !== undefined &&
    (saving || edits[key].value !== (pkg?.about?.[key]?.instructions ?? "")));
  // A newer draft may arrive via a PDF change or another language too. Never
  // let that revision alone authorise overwriting a changed translation.
  const review = pending.filter(key => edits[key]?.base !== (pkg?.about?.[key]?.instructions ?? ""));
  const conflict = review.includes(lang);
  const dirty = pending.length > 0;
  // If another planner saved exactly our text, it is no longer a local edit.
  // Do not bring it back when the same language changes again later.
  useLayoutEffect(() => {
    if (saving || !pkg) return;
    setEdits(current => {
      const same = languages.filter(key => current[key]?.value === (pkg.about?.[key]?.instructions ?? ""));
      if (!same.length) return current;
      const remaining = { ...current };
      for (const key of same) delete remaining[key];
      return remaining;
    });
  }, [pkg, saving]);
  useLayoutEffect(() => {
    if (saving) return;
    if (focusReview.current === lang && document.activeElement !== field.current) {
      const target = comparison.current ?? textNotice.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: comparison.current ? "end" : "center" });
    }
    focusReview.current = null;
  }, [saving, lang, conflict]);
  useLayoutEffect(() => {
    onPending?.(dirty);
    return () => onPending?.(false);
  }, [dirty, onPending]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const edit = (value: string, base = edits[lang]?.base ?? kept) => {
    if (reviewingText) setTextReview(null);
    const next = { ...edits, [lang]: { value, base } };
    if (value === kept && !saving) delete next[lang];
    setEdits(next);
  };
  const chooseText = (value: string) => {
    edit(value, kept);
    field.current?.focus({ preventScroll: true });
    field.current?.scrollIntoView({ block: "center" });
  };
  const pdf = (pkg?.attachments ?? []).find((attachment) => attachment.kind === "instructions") ?? null;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!admin || !draft || saving || conflict || written === kept) return;
    setSaving(true);
    setTextReview(null);
    try {
      const next = await planning.change(meet, { revision: draft.revision ?? 0, changes: [{ instructions: "text", language: lang, text: written.trim() || null, pdf: null }] });
      onDraft(next);
      setEdits(current => {
        const value = current[lang]?.value;
        const base = next.package?.about?.[lang]?.instructions ?? "";
        // A later keystroke is based on our own successful save.
        if (value !== undefined && value !== written && value !== base) return { ...current, [lang]: { base, value } };
        const remaining = { ...current };
        delete remaining[lang];
        return remaining;
      });
      onTell(text.saved, true);
    } catch (error) {
      const result = await reviewWrite(error, meet);
      if (!result) return onFail(error);
      onTell("");
      if (!result.fresh) return onUnavailable?.();
      focusReview.current = lang;
      setTextReview({ draft: result.fresh, lang, uncertain: result.uncertain });
      onDraft(result.fresh);
      if (!result.uncertain) onFail(error);
    } finally {
      setSaving(false);
    }
  };
  const savePdf = async (file: File | null) => {
    if (!admin || !draft || saving || (!file && !pdf)) return;
    setSaving(true);
    setPdfReview(null);
    try {
      const revision = draft.revision ?? 0;
      const next = file
        ? await planning.instructionsPdf(meet, revision, file)
        : await planning.change(meet, { revision, changes: [{ instructions: "pdf", language: "sv", text: null, pdf: null }] });
      onDraft(next);
      onTell(file ? text.pdfSaved : text.pdfRemoved, true);
    } catch (error) {
      const result = await reviewWrite(error, meet);
      if (!result) return onFail(error);
      onTell("");
      if (!result.fresh) return onUnavailable?.();
      onDraft(result.fresh);
      setPdfReview({ draft: result.fresh, uncertain: result.uncertain });
      if (!result.uncertain) onFail(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="forarsida">
      <div className="sidrubrik">
        <h1>{text.title}</h1>
        {draft && <span className="under">{draft.meet.name}</span>}
      </div>
      {!pkg ? (
        <section className="kort">
          <p>{text.empty}</p>
        </section>
      ) : (
        <>
          <nav className="forarlankar" aria-label={text.title}>
            <a href="#forarna-instruktioner">{text.instructionsLink}</a>
            <a href="#forarna-papper">{text.payerLink}</a>
            <a href="#forarna-nivaer">{text.dutiesLink}</a>
          </nav>
          <div className="forarkolumner">
            <section id="forarna-instruktioner" className="kort" tabIndex={-1} aria-labelledby="instruktioner-rubrik">
              <h2 id="instruktioner-rubrik">{text.instructions}</h2>
              <p className="liten">{stale ? text.oldCopy : admin ? text.instructionsNote : text.readOnly}</p>
              <h3>{text.pdf}</h3>
              {pdfReview && pdfReview.draft === draft && (
                <p id="pdf-review" ref={pdfNotice} tabIndex={-1} className="att-kolla" role="status">
                  {pdfReview.uncertain ? text.pdfUncertain : text.pdfRejected}
                </p>
              )}
              <div className="instruktionsfil">
                {pdf ? (
                  <p id="instruktioner-pdf">
                    {stale ? `${text.previous} · ${pdf.filename}` : (
                      <a href={`/api/planering/1/meets/${encodeURIComponent(meet)}/attachments/${encodeURIComponent(pdf.id)}`} target="_blank" rel="noreferrer">
                        {`${text.show} ${pdf.filename}`}
                      </a>
                    )}{" "}
                    <span className="liten filstorlek">{text.size(Math.max(1, Math.round(pdf.size / 1024)))}</span>
                  </p>
                ) : (
                  <p className="tom">{text.noPdf}</p>
                )}
                {admin && (
                  <div className="rad filval">
                    <label className="tm-knapp">
                      {pdf ? text.replace : text.upload}
                      <input type="file" disabled={saving} accept="application/pdf,.pdf" className="osynlig" onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void savePdf(file);
                      }} />
                    </label>
                    {pdf && (
                      <button type="button" className="fara" disabled={saving} onClick={() => void savePdf(null)}>
                        {text.remove}
                      </button>
                    )}
                  </div>
                )}
              </div>
              <form onSubmit={(event) => void save(event)}>
                <label className="instruktionssprak">
                  {text.language}
                  <select value={lang} onChange={(event) => setLang(event.target.value as InstructionLanguage)} aria-describedby="sparade-sprak">
                    {languages.map((key) => (
                      <option key={key} value={key}>
                        {text.languages[key]}
                      </option>
                    ))}
                  </select>
                </label>
                <div role="status" className="sprakstatus">
                  <span id="sparade-sprak">{saved.length ? `${text.inDraft} · ${saved.map(key => text.languages[key]).join(", ")}` : text.noSaved}</span>
                  {dirty && <span id="osparat-sprak">{text.unsaved} · {pending.map(key => text.languages[key]).join(", ")}</span>}
                  {review.length > 0 && <span className="granska-sprak">{text.review} · {review.map(key => text.languages[key]).join(", ")}</span>}
                  {!written.trim() && saved.some(key => key !== lang) && <span id="annat-sprak">{text.fallback}</span>}
                </div>
                {reviewingText && admin && !conflict && (
                  <p id="text-review" ref={textNotice} className="att-kolla" role="status" tabIndex={-1}>
                    <b>{text.languages[lang]}</b>{" · "}{textReview.uncertain ? text.textLost : text.textRejected}{" "}
                    {written !== kept ? text.textLocal : kept ? text.textHere : text.textEmpty}
                  </p>
                )}
                <label className="block">
                  {conflict ? `${text.mine} · ${text.languages[lang]}` : text.text}
                  <textarea ref={field} id="instruktioner-text" lang={lang} rows={conflict ? 3 : 12} placeholder={text.noText} maxLength={20000} value={written} readOnly={!admin} onChange={(event) => edit(event.target.value)} />
                </label>
                {conflict && admin && (
                  <section ref={comparison} id="jamfor-instruktioner" className="block" tabIndex={-1} aria-labelledby="jamfor-rubrik">
                    {reviewingText && textReview.uncertain && <p role="status">{text.textLost}</p>}
                    <h3 id="jamfor-rubrik">{text.changed} · {text.languages[lang]}</h3>
                    {kept ? <div className="sparad-text" lang={lang} tabIndex={0}>{kept}</div> : <p>{text.removed}</p>}
                    <p>{text.compare}</p>
                    <div className="textval">
                      <button type="button" disabled={saving} onClick={() => chooseText(kept)}>{kept ? text.take : text.clear}</button>
                      <button type="button" disabled={saving} onClick={() => chooseText(written)}>{written.trim() ? text.keep : text.keepEmpty}</button>
                    </div>
                  </section>
                )}
                <div className="textval">
                  {admin && (
                    <button type="submit" className="tm-knapp primar" disabled={saving || conflict || written === kept}>
                      {text.save}
                    </button>
                  )}
                  <button type="button" id="forhandsvisa-text" aria-expanded={preview} aria-controls="forarprov"
                    onClick={() => setPreview(open => !open)}>
                    {preview ? text.dismiss : text.preview}
                  </button>
                </div>
                <section id="forarprov" hidden={!preview} aria-labelledby="provtext-rubrik">
                  <h3 id="provtext-rubrik">{text.previewTitle} · {text.languages[lang]}</h3>
                  {preview && (written.trim() ? (
                    <div id="forartext" lang={lang}>
                      <InstructionText text={written} heading="h3" />
                    </div>
                  ) : <p className="liten">{text.noText}</p>)}
                </section>
              </form>
            </section>
            <div className="foraruppdrag">
              <PayerChoice key={JSON.stringify([meet, admin])} admin={admin} meet={meet} text={text} paperReading={paperReading} onTell={onTell} onFail={onFail} />
              <section id="forarna-nivaer" className="kort" tabIndex={-1} aria-labelledby="nivaer-rubrik">
                <div className="uppdragshuvud">
                  <h2 id="nivaer-rubrik">{text.duties}</h2>
                  <span className="antal-tjanster">{text.count(pkg.duties?.length ?? 0)}</span>
                </div>
                <p className="liten">{text.dutiesNote}</p>
                {(pkg.duties ?? []).length === 0 ? (
                  <p className="tom">{text.none}</p>
                ) : (
                  byLevel(pkg).map(([level, duties]) => (
                    <details key={level || "none"} className="forarniva" open={duties.length <= 12}>
                      <summary>
                        <b>{LEVELS.find(([key]) => key === level)?.[1][language] ?? level}</b> <span className="liten">{text.count(duties.length)}</span>
                      </summary>
                      <ul className="lista">
                        {duties.map((duty) => (
                          <li key={duty.id}>
                            <b>{duty.name}</b> <span className="liten">{dutyFront(duty, pkg)}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))
                )}
              </section>
              {admin && draft && !!pkg.duties?.length && (
                <Originals key={meet} meet={meet} revision={draft.revision ?? 0} language={language}
                  duties={pkg.duties.map(d => ({id:d.id, label:d.name + " · " + dutyFront(d, pkg), attached:!!d.original_sha256}))}
                  saving={saving} setSaving={setSaving} onUnavailable={onUnavailable} onDraft={onDraft} onFail={onFail} onTell={onTell} />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Vem står för AI-läsningen (LOK-33, PLAN-40): the meet's tokens or the driver's own, the
 * driver's by default. The hub's own AI reads without tokens whichever is chosen (TOKEN-13). */
export function PaperReading({ reading, text, onChoose, busy = false }: { busy?: boolean; reading: PaperReadingSettings; text: Text; onChoose: (payer: PaperReadingPayer) => void }) {
  const option = (payer: PaperReadingPayer, label: string, note: string) => (
    <label className="val">
      <input type="radio" name="vem-betalar" value={payer} checked={reading.payer === payer} disabled={busy || !reading.may_change} onChange={() => onChoose(payer)} />{" "}
      <span>
        <b>{label}</b> <span className="liten">{note}</span>
      </span>
    </label>
  );
  return (
    <section id="forarna-papper" className="kort" tabIndex={-1} aria-labelledby="papper-rubrik">
      <h2 id="papper-rubrik">{text.paper}</h2>
      <p className="liten">{text.paperNote}</p>
      <fieldset>
        <legend>{text.paperLegend}</legend>
        {option("meet", text.meetTokens, text.meetTokensNote)}
        {option("driver", text.driverTokens, text.driverTokensNote)}
      </fieldset>
      {reading.may_change && reading.payer === "meet" && reading.payer_title && reading.available != null && (
        <p className="liten">{text.balance(reading.payer_title, reading.available)}</p>
      )}
      <p className="liten">
        {reading.own_ai ? text.ownAi(reading.own_ai) : reading.trainmeet_ai ? text.price(reading.per_page) : text.noAi}
      </p>
      {!reading.may_change && <p className="liten">{text.paperReadOnly}</p>}
    </section>
  );
}
