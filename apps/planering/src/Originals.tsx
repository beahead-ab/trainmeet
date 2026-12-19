import { useLayoutEffect, useRef, useState } from "react";
import type { PDFDocument } from "pdf-lib";
import { originalUrl, planning, reviewWrite } from "./api";
import type { ForarnaProps, Language } from "./Forarna";
import { dutyPages } from "./dutyPages";

const words = {
  sv: {
    title: "Körpapper per tjänst",
    changed: "Utkastet har ändrats.",
    uncertain: "Sparningen kunde inte bekräftas.",
    review: "Granska revision",
    chooseAgain: "Välj tjänsten igen och kontrollera vilka sidor som hör till den.",
    note: "Välj en PDF och de sidor som hör till en enda tjänst. Häftet stannar i webbläsaren. När du sparar skickas de valda sidorna till Hubben. I nästa version får den som tar tjänsten tillgång till dem.",
    privacy: "Använd tryckta eller skannade sidor utan personuppgifter. Länkar, formulär och PDF-kommentarer följer inte med.",
    duty: "Tjänst", choose: "Välj tjänst", file: "Välj PDF", attached: "Har PDF", open: "Hämta sparat original",
    pages: "Antal sidor", first: "Första sidan", last: "Sista sidan", invalid: "Kontrollera sidnumren.",
    prepare: "Förbered sidorna", preview: "Granska sidorna som PDF", save: "Spara till tjänsten", replace: "Ersätt originalet",
    failed: "Det gick inte att läsa filen. Välj en PDF utan lösenord.", large: "De valda sidorna är större än 10 MB.",
    saved: "Originalet är sparat i utkastet.", removed: "Originalet är borttaget ur utkastet.",
    confirm: "Ta bort originalet från den här tjänsten i utkastet?", remove: "Ta bort original", cancel: "Avbryt",
  },
  en: {
    title: "Original duty sheets",
    changed: "The draft has changed.",
    uncertain: "We could not confirm the save.",
    review: "Review revision",
    chooseAgain: "Select the duty again and check which pages belong to it.",
    note: "Select a PDF and the pages for a single duty. The booklet stays in your browser. Saving sends the selected pages to the hub. In the next version, the driver who takes the duty can download them.",
    privacy: "Use printed or scanned pages without personal details. Links, forms and PDF comments are omitted.",
    duty: "Duty", choose: "Select a duty", file: "Select PDF", attached: "Has PDF", open: "Download saved original",
    pages: "Pages", first: "First page", last: "Last page", invalid: "Check the page numbers.",
    prepare: "Prepare pages", preview: "Review pages as PDF", save: "Save to duty", replace: "Replace original",
    failed: "Unable to read the file. Select a PDF without a password.", large: "The selected pages exceed 10 MB.",
    saved: "Original saved in the draft.", removed: "Original removed from the draft.",
    confirm: "Remove the original from this duty in the draft?", remove: "Remove original", cancel: "Cancel",
  },
};

type Props = Pick<ForarnaProps, "meet" | "onDraft" | "onFail" | "onTell" | "onUnavailable"> & {
  duties: { id: string; label: string; attached: boolean }[];
  revision: number;
  language: Language;
  saving: boolean;
  setSaving: (value: boolean) => void;
};

export function Originals({ meet, duties, revision, language, saving, setSaving, onDraft, onFail, onTell, onUnavailable }: Props) {
  const text = words[language];
  const [id, setId] = useState("");
  const [book, setBook] = useState<PDFDocument | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [ready, setReady] = useState<File | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const preview = useRef<HTMLAnchorElement>(null);
  const [notice, setNotice] = useState<{ revision: number; text: string } | null>(null);
  const review = useRef<HTMLParagraphElement>(null);
  const duty = duties.find(d => d.id === id);
  const count = book?.getPageCount() ?? 0;
  const valid = Number.isInteger(+start) && Number.isInteger(+end) && +start >= 1 && +end >= +start && +end <= count;
  const busy = saving || reading;
  const clear = () => { setStart(""); setEnd(""); setReady(null); setConfirm(false); setError(""); };
  const generation = useRef(0);
  useLayoutEffect(() => {
    setId("");
    setReading(false);
    clear();
    return () => { generation.current++; };
  }, [revision]);
  useLayoutEffect(() => {
    if (!notice) return;
    review.current?.focus({ preventScroll: true });
    review.current?.scrollIntoView({ block: "center" });
  }, [notice]);
  useLayoutEffect(() => {
    if (!ready || !preview.current) return;
    const url = URL.createObjectURL(ready);
    preview.current.href = url;
    return () => URL.revokeObjectURL(url);
  }, [ready]);

  const read = async (file?: File) => {
    clear();
    setBook(null);
    if (!file) return;
    const mark = generation.current;
    setReading(true);
    try {
      const { PDFDocument } = await import("pdf-lib");
      const source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
      if (mark !== generation.current) return;
      if (!source.getPageCount()) throw new Error();
      setBook(source);
      if (source.getPageCount() === 1) { setStart("1"); setEnd("1"); }
    } catch {
      if (mark === generation.current) setError(text.failed);
    } finally { if (mark === generation.current) setReading(false); }
  };
  const prepare = async () => {
    if (!duty || !book || !valid || busy) return;
    const mark = generation.current;
    setError("");
    setReading(true);
    try {
      const bytes = await dutyPages(book, +start, +end);
      if (mark !== generation.current) return;
      if (bytes.length > 10 * 1024 * 1024) { setError(text.large); return; }
      setReady(new File([new Uint8Array(bytes)], "koruppdrag.pdf", {type:"application/pdf"}));
    } catch {
      if (mark === generation.current) setError(text.failed);
    } finally { if (mark === generation.current) setReading(false); }
  };
  const save = async (remove: boolean) => {
    if (!duty || busy || (remove ? !confirm : !ready)) return;
    const mark = generation.current;
    setSaving(true);
    try {
      const next = await planning.original(meet, duty.id, revision, remove ? null : ready);
      if (mark !== generation.current) return;
      onDraft(next);
      onTell(remove ? text.removed : text.saved, true);
    } catch (reason) {
      if (mark !== generation.current) return;
      const result = await reviewWrite(reason, meet);
      if (mark !== generation.current) return;
      if (!result) return onFail(reason);
      // The local booklet is reusable. The chosen duty, page range and any
      // confirmation to remove or replace an original belong to the old draft.
      clear();
      setId("");
      onTell("");
      if (!result.fresh) return onUnavailable?.();
      const next = result.fresh.revision ?? 0;
      setNotice({
        revision: next,
        text: `${result.uncertain ? text.uncertain : text.changed} ${text.review} ${next}. ${text.chooseAgain}`,
      });
      onDraft(result.fresh);
      if (!result.uncertain) onFail(reason);
    } finally { setSaving(false); }
  };
  return (
    <section id="forarna-original" className="kort" aria-labelledby="original-title">
      <h2 id="original-title">{text.title}</h2>
      <p className="liten">{text.note}</p>
      {notice?.revision === revision && <p id="original-review" ref={review} tabIndex={-1} className="att-kolla" role="status">{notice.text}</p>}
      <label>{text.duty}
        <select value={id} disabled={busy} onChange={event => { clear(); setNotice(null); setId(event.target.value); }}>
          <option value="">{text.choose}</option>
          {duties.map(d => <option key={d.id} value={d.id}>{d.label}{d.attached ? " · " + text.attached : ""}</option>)}
        </select>
      </label>
      {duty && <p className="original-val"><b>{text.duty} {duty.label}</b></p>}
      {duty?.attached && <div className="rad">
        <a href={originalUrl(meet, id)} download="koruppdrag.pdf">{text.open}</a>
        <button type="button" className="fara" disabled={busy || confirm} onClick={() => setConfirm(true)}>{text.remove}</button>
      </div>}
      {confirm && duty && <div className="att-kolla">
        <p>{text.confirm}</p>
        <div className="rad">
          <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{text.cancel}</button>
          <button type="button" className="fara" disabled={busy} onClick={() => void save(true)}>{text.remove}</button>
        </div>
      </div>}
      <div hidden={!duty || confirm}>
        <p className="liten">{text.privacy}</p>
        <label>{text.file}
          <input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={e => void read(e.target.files?.[0])} />
        </label>
        {book && <>
          <p>{text.pages} · {count}</p>
          <div className="original-sidor">
            <label>{text.first}<input type="number" min={1} max={count} value={start} disabled={busy}
              onChange={e => { setReady(null); setError(""); setStart(e.target.value); }} /></label>
            <label>{text.last}<input type="number" min={1} max={count} value={end} disabled={busy}
              onChange={e => { setReady(null); setError(""); setEnd(e.target.value); }} /></label>
          </div>
          {start && end && !valid && <p role="alert">{text.invalid}</p>}
          {ready ? <div className="rad">
            <a ref={preview} download="koruppdrag.pdf">{text.preview}</a>
            <button type="button" className="primar" disabled={busy} onClick={() => void save(false)}>
              {duty?.attached ? text.replace : text.save}
            </button>
          </div> : <button type="button" disabled={!valid || busy} onClick={() => void prepare()}>{text.prepare}</button>}
        </>}
        {error && <p role="alert" className="att-kolla">{error}</p>}
      </div>
    </section>
  );
}
