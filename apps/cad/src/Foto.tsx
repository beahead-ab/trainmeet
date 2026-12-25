import { disclosure, measureLabel, recipient } from "./display";
import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Foto och kontroll (#89 del c1, CAD-02, CAD-17, CAD-18, CAD-29): a module's photo taken in,
// its corners and Kant 1 confirmed, the price before it is read, the AI's tracks over the photo
// and the owner's measures against it (the view Foto-kontroll); Längden ur fotot when only the
// width is known (Matt-ur-foto); and Osäkert parti, where the owner answers what the code and
// the AI could not agree on (Osakert). Code measures; AI only reads which tracks connect (CAD2).
import { linkClick, OutOfTokens, type Navigate } from "@trainmeet/design";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Module, PhotoChoice, PhotoConsent, PhotoJob, PhotoLayer, PhotoMeasure, PhotoQuestion, PhotoStart, Scale, StorageUse } from "./api";
import { count, dayText } from "./common";
import { f, kantOne, outline, pathOf, poly, segsOf } from "./Drawing";
import { Icon } from "./Icon";
import { mmText, type Point } from "./geometry";
import { dimensions, DrawingView, GableMarks } from "./FotomattBild";
import { compared, samePhoto, withMeasurement, type MeasureChoice } from "./fotomatt";
import { drawingPath, editPath, modulePath, PATHS, photoPath, type PhotoView } from "./routes";

export const MAX_PHOTOS = 4;
const MB = 1024 * 1024;

const nr = (value: number, digits = 1) => value.toLocaleString(locale(), { maximumFractionDigits: digits, useGrouping: false });

/** The price before the photo is read: 12 tokens per measuring image, follow-ups included, or
 * nothing with the account's own AI or without AI (CAD3, CAD-29). */
export function PriceText({ consent }: { consent: PhotoConsent | null }) {
  if (!consent) return <p className="cad-dampad">{tr("Hämtar priset …")}</p>;
  if (!consent.available) {
    return (
      <p className="cad-dampad">
        {consent.message ?? tr("AI-avläsningen går inte att använda just nu.")} {tr("Utan AI är det gratis: du svarar själv på vilka spår som hänger ihop.")}
      </p>
    );
  }
  if (consent.own_ai) {
    return (
      <p className="cad-pris">
        <b>{tr("Gratis")}</b> {tr("med din egen AI (")}{consent.own_ai}).{consent.payer ? ` · ${consent.payer}` : ""}
      </p>
    );
  }
  return (
    <p className="cad-pris">
      <b>{consent.price} tokens</b> {tr("för mätbilden, med följdfrågorna. Samma bild igen kostar inget.")}
      {consent.balance != null ? (
        <span className="cad-dampad">
          {" "}
          {consent.payer ? tr("{0} har", consent.payer) : tr("Du har")} {consent.balance} tokens.
        </span>
      ) : null}
      {consent.balance != null && consent.balance < consent.price ? (
        <span className="cad-dampad">
          {" "}
          <OutOfTokens />
        </span>
      ) : null}
    </p>
  );
}

// --- Ladda upp ett foto ------------------------------------------------------------------------

type UploadProps = {
  /** A photo for this module; none: a new module from the photo. */
  module?: Module | null;
  scale: Scale;
  consent: PhotoConsent | null;
  storage?: StorageUse | null;
  busy?: boolean;
  error?: string | null;
  navigate?: Navigate;
  onUpload?: (start: PhotoStart, files: File[]) => void;
  /** The photos dropped on Ny modul. */
  photos?: File[];
  /** The form chosen at first: a straight module unless told otherwise. */
  initialKind?: "straight" | "trapezoid" | "curve";
};

const PHOTO_TYPES = ["image/jpeg", "image/png"];

/** Dra hit fotot eller välj fil: the photos dropped on the box, or chosen (bild ny-modul). */
export function PhotoDrop({ label, onFiles }: { label: string; onFiles?: (files: File[]) => void }) {
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState(false);
  const take = (list: FileList | null) => {
    const found = Array.from(list ?? []);
    const files = found.filter((file) => PHOTO_TYPES.includes(file.type)).slice(0, MAX_PHOTOS);
    setRefused(files.length < Math.min(found.length, MAX_PHOTOS));
    if (files.length) onFiles?.(files);
  };
  return (
    <>
      <label
        className={`cad-dropp${over ? " over" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          take(event.dataTransfer.files);
        }}
      >
        <input
          type="file"
          className="cad-dold"
          name="foton"
          accept={PHOTO_TYPES.join(",")}
          multiple
          aria-label={label}
          onChange={(event) => {
            take(event.currentTarget.files);
            // The same photo can be chosen again.
            event.currentTarget.value = "";
          }}
        />
        <Icon name="upp" />
        <span>
          <b>{tr("Dra hit fotot")}</b> {tr("eller")} <span className="cad-lank">{tr("välj fil")}</span>
        </span>
        <span className="cad-dampad">{tr("Alla fyra hörnen ska synas")}</span>
      </label>
      {refused ? (
        <p className="cad-fel" role="alert">
          {tr("Fotona ska vara JPG eller PNG, högst")} {MAX_PHOTOS}.
        </p>
      ) : null}
    </>
  );
}

/** Ladda upp foto: one to four photos of one module from above, and for a new module its width;
 * the length can come from the photo. A curve module comes with its chord and sagitta on track 1
 * and track 1's distance from Kant 1 (part c2). */
export function PhotoUpload({ module, scale, consent, storage, busy, error, navigate, onUpload, photos, initialKind }: UploadProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"straight" | "trapezoid" | "curve">(initialKind ?? "straight");
  const [width, setWidth] = useState("");
  const [widthB, setWidthB] = useState("");
  const [length, setLength] = useState("");
  const [chord, setChord] = useState("");
  const [sagitta, setSagitta] = useState("");
  const [track1, setTrack1] = useState("");
  const [edge, setEdge] = useState<"outer" | "inner">("outer");
  const [files, setFiles] = useState<File[]>(photos ?? []);
  const [keep, setKeep] = useState(false);
  const number = (text: string) => Number(text.replace(",", "."));
  const curveReady = number(chord) > 0 && number(sagitta) > 0 && number(sagitta) < number(chord) / 2 && number(track1) > 0;
  const ready =
    files.length > 0 &&
    files.length <= MAX_PHOTOS &&
    (module ? true : name.trim() !== "" && number(width) > 0 && (kind !== "trapezoid" || number(widthB) > 0) && (kind !== "curve" || curveReady));
  const submit = () => {
    if (!ready) return;
    const empty = {
      module: null,
      profile: "modulfoto" as const,
      name: null,
      width: null,
      width_b: null,
      length: null,
      offset: null,
      owner: null,
      chord: null,
      sagitta: null,
      track1: null,
      edge: "outer" as const,
    };
    const start: PhotoStart = module
      ? { ...empty, module: module.id, scale: module.scale, kind: module.shape.kind, keep_original: keep }
      : {
          ...empty,
          name: name.trim(),
          scale,
          kind,
          width: number(width),
          width_b: kind === "trapezoid" ? number(widthB) : null,
          length: kind !== "curve" && length.trim() ? number(length) : null,
          chord: kind === "curve" ? number(chord) : null,
          sagitta: kind === "curve" ? number(sagitta) : null,
          track1: kind === "curve" ? number(track1) : null,
          edge,
          keep_original: keep,
        };
    onUpload?.(start, files);
  };
  const size = files.reduce((sum, file) => sum + file.size, 0);
  return (
    <form
      className="cad-kort cad-formular cad-uppladdning"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h2>{module ? tr("Ladda upp ett foto av modulen") : tr("Ladda upp ett foto")}</h2>
      <p className="cad-dampad">
        {tr("Ett foto rakt ovanifrån med hela modulen och lite av golvet runt om. En lång modul får tas i 2–4 foton som överlappar; de sys ihop till ett. Bredden ger fotot dess skala, och längden kan räknas fram ur fotot.")}
      </p>
      {module ? null : (
        <>
          <label className="cad-falt">
            <span>{tr("Namn")}</span>
            <input name="foto-namn" required maxLength={80} value={name} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
          <div className="cad-falt">
            <span>{tr("Form")}</span>
            <div className="cad-segment" role="radiogroup" aria-label={tr("Form")}>
              {(
                [
                  ["straight", tr("Rak")],
                  ["trapezoid", tr("Trapets")],
                  ["curve", tr("Kurva")],
                ] as const
              ).map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="cad-rad">
            <label className="cad-matt-falt">
              <span>{kind === "trapezoid" ? tr("Bredd vid gavel A") : tr("Bredd")}</span>
              <span className="cad-mm">
                <input name="foto-bredd" inputMode="decimal" value={width} onChange={(event) => setWidth(event.currentTarget.value)} />
                <span aria-hidden="true">mm</span>
              </span>
            </label>
            {kind === "trapezoid" ? (
              <label className="cad-matt-falt">
                <span>{tr("Bredd vid gavel B")}</span>
                <span className="cad-mm">
                  <input name="foto-bredd-b" inputMode="decimal" value={widthB} onChange={(event) => setWidthB(event.currentTarget.value)} />
                  <span aria-hidden="true">mm</span>
                </span>
              </label>
            ) : null}
            {kind !== "curve" ? (
              <label className="cad-matt-falt">
                <span>{tr("Längd (om du vet den)")}</span>
                <span className="cad-mm">
                  <input name="foto-langd" inputMode="decimal" placeholder={tr("ur fotot")} value={length} onChange={(event) => setLength(event.currentTarget.value)} />
                  <span aria-hidden="true">mm</span>
                </span>
              </label>
            ) : null}
          </div>
          {kind === "curve" ? (
            <div className="cad-ruta">
              <p className="cad-dampad">
                {tr("Mät spår 1 med ett snöre från spårmitten vid gavel A till spårmitten vid gavel B (kordan), och pilhöjden från snörets mitt till spåret. Radien och vinkeln räknas fram exakt, utan avrundning.")}
              </p>
              <div className="cad-rad">
                <label className="cad-matt-falt">
                  <span>{tr("Korda")}</span>
                  <span className="cad-mm">
                    <input name="foto-korda" inputMode="decimal" value={chord} onChange={(event) => setChord(event.currentTarget.value)} />
                    <span aria-hidden="true">mm</span>
                  </span>
                </label>
                <label className="cad-matt-falt">
                  <span>{tr("Pilhöjd")}</span>
                  <span className="cad-mm">
                    <input name="foto-pilhojd" inputMode="decimal" value={sagitta} onChange={(event) => setSagitta(event.currentTarget.value)} />
                    <span aria-hidden="true">mm</span>
                  </span>
                </label>
                <label className="cad-matt-falt">
                  <span>{tr("Spår 1 från Kant 1")}</span>
                  <span className="cad-mm">
                    <input name="foto-spar1" inputMode="decimal" value={track1} onChange={(event) => setTrack1(event.currentTarget.value)} />
                    <span aria-hidden="true">mm</span>
                  </span>
                </label>
              </div>
              <div className="cad-segment" role="radiogroup" aria-label={tr("Kant 1 på kurvan")}>
                {(
                  [
                    ["outer", tr("Kant 1 ytterst")],
                    ["inner", tr("Kant 1 innerst")],
                  ] as const
                ).map(([value, label]) => (
                  <button key={value} type="button" role="radio" aria-checked={edge === value} onClick={() => setEdge(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
      <div className="cad-falt">
        <span>{tr("Foton, 1–")}{MAX_PHOTOS} {tr("av samma modul")}</span>
        <PhotoDrop label={tr("Foton, 1–{0} av samma modul", MAX_PHOTOS)} onFiles={setFiles} />
      </div>
      {files.length ? (
        <p className="cad-dampad" role="status">
          {count(files.length, tr("foto"), tr("foton"))} · {nr(size / MB)} MB: <bdi>{files.map((file) => file.name).join(", ")}</bdi>
        </p>
      ) : null}
      <label className="cad-kryss">
        <input type="checkbox" name="spara-original" checked={keep} onChange={(event) => setKeep(event.currentTarget.checked)} />
        {tr("Spara originalet. Annars sparas det tills modulen godkänns, högst 30 dagar, och räknas inte i ditt utrymme.")}
      </label>
      <div className="cad-ruta cad-prisruta">
        <PriceText consent={consent} />
        <p className="cad-dampad">
          {tr("Du ser priset igen innan fotot läses av. Utan AI är det gratis. Fotots plats och kamerans uppgifter tas bort innan något sparas.")}
          {storage ? tr(" Ditt utrymme för modulfoton: {0} av {1} MB.", nr(storage.used / MB), nr(storage.limit / MB, 0)) : ""}
        </p>
      </div>
      {error ? (
        <p className="cad-fel" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cad-knapprad">
        {module ? null : (
          <a className="tm-knapp" href={PATHS.new} onClick={linkClick(navigate, PATHS.new)}>
            {tr("Avbryt")}
          </a>
        )}
        <button type="submit" className="tm-knapp primar" disabled={!ready || busy}>
          {busy ? tr("Laddar upp …") : tr("Ladda upp")}
        </button>
      </div>
    </form>
  );
}

/** Från skiss: a hand-drawn track plan with the modules' frames, read into a module (part c2).
 * The frame chosen is this module; its length and width give the sketch its scale. */
export function SketchUpload({ scale, consent, busy, error, navigate, onUpload }: UploadProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"straight" | "trapezoid">("straight");
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [widthB, setWidthB] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const number = (text: string) => Number(text.replace(",", "."));
  const ready = file !== null && name.trim() !== "" && number(length) > 0 && number(width) > 0 && (kind === "straight" || number(widthB) > 0);
  return (
    <form
      className="cad-kort cad-formular cad-uppladdning"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || !file) return;
        onUpload?.(
          {
            module: null,
            profile: "skiss",
            name: name.trim(),
            scale,
            kind,
            width: number(width),
            width_b: kind === "trapezoid" ? number(widthB) : null,
            length: number(length),
            offset: null,
            chord: null,
            sagitta: null,
            track1: null,
            edge: "outer",
            keep_original: false,
            owner: null,
          },
          [file],
        );
      }}
    >
      <h2>{tr("Ladda upp en skiss")}</h2>
      <p className="cad-dampad">
        {tr("En handritad spårplan, skannad eller fotad, med modulernas ramar utritade. Du väljer sedan ramen som är den här modulen. Spåren ritas om som raka och bågar som följer skissen, ± 20 mm, tills du mäter eller godkänner.")}
      </p>
      <label className="cad-falt">
        <span>{tr("Namn")}</span>
        <input name="skiss-namn" required maxLength={80} value={name} onChange={(event) => setName(event.currentTarget.value)} />
      </label>
      <div className="cad-falt">
        <span>{tr("Form")}</span>
        <div className="cad-segment" role="radiogroup" aria-label={tr("Form")}>
          {(
            [
              ["straight", tr("Rak")],
              ["trapezoid", tr("Trapets")],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="cad-rad">
        <label className="cad-matt-falt">
          <span>{tr("Längd")}</span>
          <span className="cad-mm">
            <input name="skiss-langd" inputMode="decimal" value={length} onChange={(event) => setLength(event.currentTarget.value)} />
            <span aria-hidden="true">mm</span>
          </span>
        </label>
        <label className="cad-matt-falt">
          <span>{kind === "trapezoid" ? tr("Bredd vid gavel A") : tr("Bredd")}</span>
          <span className="cad-mm">
            <input name="skiss-bredd" inputMode="decimal" value={width} onChange={(event) => setWidth(event.currentTarget.value)} />
            <span aria-hidden="true">mm</span>
          </span>
        </label>
        {kind === "trapezoid" ? (
          <label className="cad-matt-falt">
            <span>{tr("Bredd vid gavel B")}</span>
            <span className="cad-mm">
              <input name="skiss-bredd-b" inputMode="decimal" value={widthB} onChange={(event) => setWidthB(event.currentTarget.value)} />
              <span aria-hidden="true">mm</span>
            </span>
          </label>
        ) : null}
      </div>
      <label className="cad-falt cad-filval">
        <span>{tr("Skissen")}</span>
        <input type="file" name="skiss" accept="image/jpeg,image/png" onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)} />
      </label>
      <div className="cad-ruta cad-prisruta">
        <PriceText consent={consent} />
        <p className="cad-dampad">
          {tr("Koden läser spåren. AI:n frågas bara om ett parti koden inte kan avgöra, till samma pris som ett foto: 12 tokens för skissen, med följdfrågorna. Utan AI är det gratis.")}
        </p>
      </div>
      {error ? (
        <p className="cad-fel" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cad-knapprad">
        <a className="tm-knapp" href={PATHS.new} onClick={linkClick(navigate, PATHS.new)}>
          {tr("Avbryt")}
        </a>
        <button type="submit" className="tm-knapp primar" disabled={!ready || busy}>
          {busy ? tr("Laddar upp …") : tr("Ladda upp skissen")}
        </button>
      </div>
    </form>
  );
}

export function SketchPage(props: UploadProps) {
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
        <a href={PATHS.library} onClick={linkClick(props.navigate, PATHS.library)}>
          {tr("Moduler")}
        </a>{" "}
        ›{" "}
        <a href={PATHS.new} onClick={linkClick(props.navigate, PATHS.new)}>
          {tr("Ny modul")}
        </a>{" "}
        › <span aria-current="page">{tr("Från en skiss")}</span>
      </nav>
      <div className="cad-rubrikrad">
        <h1 id="rubrik">{tr("Ny modul ur en skiss")}</h1>
      </div>
      <SketchUpload {...props} />
    </section>
  );
}

/** Ny modul ur ett foto: its own page from Ny modul. */
export function UploadPage(props: UploadProps) {
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
        <a href={PATHS.library} onClick={linkClick(props.navigate, PATHS.library)}>
          {tr("Moduler")}
        </a>{" "}
        ›{" "}
        <a href={PATHS.new} onClick={linkClick(props.navigate, PATHS.new)}>
          {tr("Ny modul")}
        </a>{" "}
        › <span aria-current="page">{tr("Ladda upp ett foto")}</span>
      </nav>
      <div className="cad-rubrikrad">
        <h1 id="rubrik">{tr("Ny modul ur ett foto")}</h1>
      </div>
      <PhotoUpload {...props} />
    </section>
  );
}

// --- The photo with the corners and Kant 1 ------------------------------------------------------

type Corners = Point[];

/** Gable A is the side before Kant 1, gable B the side after it (side i runs from corner i). */
/** The same four corners, to a pixel. */
export function sameCorners(a: Corners, b: Corners): boolean {
  return a.length === 4 && b.length === 4 && a.every((p, i) => Math.abs(p[0] - (b[i]?.[0] ?? NaN)) <= 1 && Math.abs(p[1] - (b[i]?.[1] ?? NaN)) <= 1);
}

function sideMiddle(corners: Corners, side: number): Point {
  const a = corners[side % 4] ?? [0, 0];
  const b = corners[(side + 1) % 4] ?? [0, 0];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** The side opposite a side. */
const opposite = (side: number) => (side + 2) % 4;
/** Is the side beside Kant 1, a gable? */
const besideKant1 = (side: number, kant1: number) => side === (kant1 + 1) % 4 || side === (kant1 + 3) % 4;

/** Tap a side: a gable becomes gable A; a long side becomes Kant 1. Gable A then stays at its
 * end when the owner chose it (chosen), else it is the side before Kant 1, as CAD draws a module
 * (part c2). */
export function tapSide(side: number, kant1: number, gableA: number, chosen = false): { kant1: number; gableA: number } {
  if (besideKant1(side, kant1)) return { kant1, gableA: side };
  if (side === kant1) return { kant1, gableA };
  return { kant1: side, gableA: chosen && besideKant1(gableA, side) ? gableA : (side + 3) % 4 };
}

function CornerEditor({
  job,
  corners,
  kant1,
  gableA,
  onCorners,
  onSide,
}: {
  job: PhotoJob;
  corners: Corners;
  kant1: number;
  gableA: number;
  onCorners: (corners: Corners) => void;
  onSide: (side: number) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const preview = job.preview;
  if (!preview) return <p className="cad-dampad">{tr("Fotot finns inte längre.")}</p>;
  const unit = Math.max(preview.width, preview.height) / 100;
  const at = (event: ReactPointerEvent): Point | null => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || !box.width) return null;
    return [((event.clientX - box.left) / box.width) * preview.width, ((event.clientY - box.top) / box.height) * preview.height];
  };
  const move = (event: ReactPointerEvent) => {
    if (dragging === null) return;
    const p = at(event);
    if (!p) return;
    onCorners(corners.map((c, i) => (i === dragging ? [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10] : c)));
  };
  const gableAt = sideMiddle(corners, gableA);
  const gableBt = sideMiddle(corners, opposite(gableA));
  const kant = sideMiddle(corners, kant1);
  return (
    <svg
      ref={svg}
      className="cad-fotobild"
      viewBox={`0 0 ${preview.width} ${preview.height}`}
      role="img"
      aria-label={tr("Fotot med modulens hörn")}
      onPointerMove={move}
      onPointerUp={() => setDragging(null)}
      onPointerLeave={() => setDragging(null)}
    >
      <image href={preview.url} width={preview.width} height={preview.height} />
      {(job.corners?.outlines ?? []).map((o) => (
        <path key={`kontur-${o.id}`} className={`cad-kontur cad-kontur-${o.id}`} data-kontur={o.id} d={poly(o.corners as Point[], (p) => p, true)} strokeWidth={unit * 0.3} />
      ))}
      <path className="cad-fotoram" d={poly(corners, (p) => p, true)} strokeWidth={unit * 0.35} />
      {corners.map((c, side) => {
        const next = corners[(side + 1) % 4] ?? c;
        return (
          <line
            key={`sida${side}`}
            className={side === kant1 ? "cad-fotokant1" : side === gableA ? "cad-fotogavela" : "cad-fotosida"}
            data-sida={side}
            x1={c[0]}
            y1={c[1]}
            x2={next[0]}
            y2={next[1]}
            strokeWidth={unit * (side === kant1 || side === gableA ? 1.1 : 1.6)}
            onClick={() => onSide(side)}
          >
            <title>
              {side === kant1
                ? tr("Kant 1")
                : side === gableA
                  ? tr("Gavel A")
                  : besideKant1(side, kant1)
                    ? tr("Gör den här gaveln till gavel A")
                    : tr("Gör den här sidan till Kant 1")}
            </title>
          </line>
        );
      })}
      {corners.map((c, i) => (
        <circle
          key={`horn${i}`}
          className="cad-fotohorn"
          data-horn={i}
          cx={c[0]}
          cy={c[1]}
          r={unit * 1.3}
          strokeWidth={unit * 0.45}
          onPointerDown={(event) => {
            event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId);
            setDragging(i);
          }}
        />
      ))}
      <g className="cad-fototexter" fontSize={unit * 2.6}>
        <text x={kant[0]} y={kant[1] - unit * 1.8} textAnchor="middle">
          {tr("KANT 1")}
        </text>
        <text x={gableAt[0]} y={gableAt[1]} textAnchor="middle">
          {tr("GAVEL A")}
        </text>
        <text x={gableBt[0]} y={gableBt[1]} textAnchor="middle">
          {tr("GAVEL B")}
        </text>
      </g>
    </svg>
  );
}

/** The photo as taken in, with the AI's tracks over it when the job is read. */
function PhotoWithTracks({ job, tracks }: { job: PhotoJob; tracks: boolean }) {
  const preview = job.preview;
  if (!preview) return <p className="cad-dampad">{tr("Originalfotot är borttaget.")}</p>;
  const unit = Math.max(preview.width, preview.height) / 100;
  const corners = (job.corners?.corners ?? []) as Point[];
  return (
    <svg className="cad-fotobild" viewBox={`0 0 ${preview.width} ${preview.height}`} role="img" aria-label={job.profile === "skiss" ? (tracks ? tr("Skissen med spåren") : tr("Skissen")) : tracks ? (job.ai ? tr("Fotot med AI:ns spår") : tr("Fotot med spåren")) : tr("Fotot")}>
      <image href={preview.url} width={preview.width} height={preview.height} />
      {tracks
        ? (job.tracks_on_photo ?? []).map((line, i) => (
            <path key={i} className="cad-aispar" d={poly(line as Point[], (p) => p, false)} strokeWidth={unit * 0.45} strokeDasharray={`${unit * 1.2} ${unit * 0.8}`} />
          ))
        : null}
      {corners.map((c, i) => (
        <circle key={i} className="cad-fotohorn" cx={c[0]} cy={c[1]} r={unit * 1.1} strokeWidth={unit * 0.4} />
      ))}
    </svg>
  );
}

/** The measuring image under the drawing in the module's millimetres (Fotot under): pixel (0, 0)'s
 * centre at (x0, y0) mm. */
export function PhotoImage({ layer, opacity = 1 }: { layer: PhotoLayer; opacity?: number }) {
  const { grid } = layer;
  const image = (
    <image
      className="cad-fotolager"
      href={layer.url}
      x={grid.x0 - 0.5 / grid.ppm}
      y={grid.y0 - 0.5 / grid.ppm}
      width={grid.width / grid.ppm}
      height={grid.height / grid.ppm}
      opacity={opacity}
      preserveAspectRatio="none"
    />
  );
  // A photo read with another Kant 1 or gable A keeps its image: mirrored into this frame.
  return grid.matrix ? <g transform={`matrix(${grid.matrix.join(" ")})`}>{image}</g> : image;
}

/** The same rectified measurement image on the phone and computer, even after
 * the original is gone. Never draw the original camera's pixel paths on it. */
export function MeasurementImage({ layer, name }: { layer: PhotoLayer; name: string }) {
  const { grid } = layer;
  return (
    <svg
      className="cad-fotobild"
      viewBox={`${f(grid.x0)} ${f(grid.y0)} ${f(grid.width / grid.ppm)} ${f(grid.height / grid.ppm)}`}
      role="img"
      aria-label={tr("Mätbilden av {0}", name)}
    >
      <PhotoImage layer={layer} />
    </svg>
  );
}

/** The rectified drawing in module millimetres. Keep the image on its own
 * layer so toggling it never changes the scale or the measurement markers. */
function Straightened({ module, job, measures, under }: { module: Module; job: PhotoJob; measures: PhotoMeasure[]; under: boolean }) {
  const shape = module.shape;
  const track1 = module.gables.find(g => g.end === "A")?.tracks[0] ?? 0;
  const board = outline(shape, track1);
  const xs = board.map(p => p[0]);
  const ys = board.map(p => p[1]);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const unit = Math.max(right - left, bottom - top) / 100;
  const a = dimensions(module, measures, "A", unit);
  const b = dimensions(module, measures, "B", unit);
  const labels = [...a.labels, ...b.labels].flatMap(m => [m.at[1], m.y]);
  const minY = Math.min(top, ...labels) - unit * 7;
  const maxY = Math.max(bottom, ...labels) + unit * 6;
  const width = right - left + a.gutter + b.gutter;
  const view = [left - a.gutter, minY, width, maxY - minY].map(f).join(" ");
  const segs = segsOf(module.graph);
  const marked = (module.graph.nodes ?? []).filter(n => n.type === "buffer_stop" || n.type === "switch");
  const drawing = (
    <svg className="cad-ritning cad-kontrollbild" data-status={module.status} viewBox={view} role="img" aria-label={tr("Uträtad ritning")}>
      <path className="cad-skiva" d={poly(board, p => p, true)} strokeWidth={unit * 0.25} />
      {under && job.measure && <PhotoImage layer={job.measure} opacity={0.55} />}
      <path className="cad-kant1" d={poly(kantOne(shape, track1), p => p, false)} strokeWidth={unit * 0.68} />
      {segs.map((seg, i) => (
        <g key={i}>
          <path className="cad-spar" d={pathOf(seg, p => p)} strokeWidth={unit * 1.45} />
          <path className="cad-spar-mitt" d={pathOf(seg, p => p)} strokeWidth={unit * 1.03} />
          {module.status !== "approved" && (
            <path className="cad-aispar" d={pathOf(seg, p => p)} strokeWidth={unit * 0.32} strokeDasharray={`${unit * 1.2} ${unit * 0.8}`} />
          )}
        </g>
      ))}
      <g className="cad-texter" fontSize={unit * 1.86}>
        <text x={left} y={top - unit * 1.9} className="cad-kant1-text">{tr("KANT 1")}</text>
        <text x={left} y={maxY - unit * 1.6} className="cad-gavel-text">{tr("GAVEL A")}</text>
        <text x={right} y={maxY - unit * 1.6} textAnchor="end" className="cad-gavel-text">{tr("GAVEL B")}</text>
        {marked.map(n => {
          const label = n.type === "buffer_stop" ? tr("stickspår") : module.graph.switches?.find(s => s.node === n.id)?.number;
          const [x, y] = n.at;
          return <g key={n.id}>
            {n.type === "buffer_stop" && <path className="cad-spar" d={`M${x} ${y - unit * 1.4}v${unit * 2.8}`} strokeWidth={unit * .6} />}
            {label && <text className="cad-rit-ord" x={x} y={y + unit * 3.5} textAnchor="middle">{label}</text>}
          </g>;
        })}
      </g>
      <GableMarks side={a} edge={left} unit={unit} />
      <GableMarks side={b} edge={right} unit={unit} />
    </svg>
  );
  return <DrawingView key={`${module.id}-${module.version}-${job.id}`} width={width} height={maxY - minY} unit={unit}>{drawing}</DrawingView>;
}

// --- Foto och kontroll ---------------------------------------------------------------------------

export type PhotoPageProps = {
  module: Module;
  job: PhotoJob | null;
  view: PhotoView;
  question?: string;
  consent: PhotoConsent | null;
  busy?: boolean;
  error?: string | null;
  navigate?: Navigate;
  onRead?: (corners: Point[], kant1: number, ai: boolean, consent: boolean, gableA?: number, frame?: number) => void;
  /** Another Kant 1 or gable A after reading: at no cost (part c2). */
  onOrientation?: (kant1: number, gableA: number) => void;
  onAnswer?: (key: string, answer: string) => void;
  onCloseup?: (key: string, file: File) => void;
  /** Använd the photo's value for a gable's track, or the length: a new version of the measures. */
  onUseMeasure?: (measure: MeasureChoice) => void;
  onApprovePlan?: () => void;
};

function Crumbs({ module, here, navigate }: { module: Module; here: string; navigate?: Navigate }) {
  return (
    <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
      <a href={PATHS.library} onClick={linkClick(navigate, PATHS.library)}>
        {tr("Moduler")}
      </a>{" "}
      ›{" "}
      <a href={modulePath(module.id)} onClick={linkClick(navigate, modulePath(module.id))}>
        {module.name}
      </a>{" "}
      › <span aria-current="page">{here}</span>
    </nav>
  );
}

const LEVEL_MARK: Record<string, string> = { ok: "✓", low: "!", warn: "⚠", refuse: "✕" };

/** Bekräfta hörnen och Kant 1, see the price, and read it, with AI or without. */
function ConfirmCorners({ module, job, consent, busy, onRead }: Pick<PhotoPageProps, "module" | "job" | "consent" | "busy" | "onRead"> & { job: PhotoJob }) {
  const start = (job.corners?.corners ?? []) as Point[];
  const [corners, setCorners] = useState<Corners>(start.length === 4 ? start : []);
  const [kant1, setKant1] = useState(job.corners?.kant1 ?? 0);
  const [gableA, setGableA] = useState(job.corners?.gable_a ?? ((job.corners?.kant1 ?? 0) + 3) % 4);
  // The frame the corners start on: the one code chose (the largest), or the one read before.
  const startFrame = job.frame ?? job.frames?.findIndex((f) => JSON.stringify(f.corners) === JSON.stringify(start)) ?? -1;
  const [frame, setFrame] = useState<number | undefined>(job.frames?.length ? Math.max(0, startFrame) : undefined);
  const [accepted, setAccepted] = useState<PhotoConsent | null>(null);
  const agreed = consent != null && accepted === consent;
  const aiPossible = Boolean(consent?.available && consent.may_read);
  const needsYes = aiPossible && !consent?.given;
  const sketch = job.profile === "skiss";
  // Gable A chosen by the owner, or derived: it stays at its end when Kant 1 moves.
  const [aChosen, setAChosen] = useState(Boolean(job.corners?.derived));
  // Code not sure (part c5): its outlines in their colours, its own first; with AI, the AI
  // answers when the corners are left as code put them.
  const outlines = job.corners?.outlines ?? [];
  const side = (tapped: number) => {
    const next = tapSide(tapped, kant1, gableA, aChosen);
    if (besideKant1(tapped, kant1)) setAChosen(true);
    setKant1(next.kant1);
    setGableA(next.gableA);
  };
  const chooseFrame = (index: number) => {
    const chosen = job.frames?.[index];
    if (!chosen) return;
    setFrame(index);
    setCorners(chosen.corners as Point[]);
    setKant1(chosen.kant1);
    setGableA((chosen.kant1 + 3) % 4);
    setAChosen(false);
  };
  return (
    <div className="cad-fotolayout">
      <div className="cad-kort cad-fotokort">
        <div className="cad-kortrubrik">
          <h2>{sketch ? tr("Skissen") : tr("Fotot")}</h2>
          <span className="cad-dampad">
            {sketch
              ? job.frames?.length
                ? tr("{0}, välj modulens", count(job.frames.length, tr("ram hittad"), tr("ramar hittade")))
                : tr("Dra hörnen till modulens ram")
              : job.corners?.found
                ? job.corners.certain
                  ? tr("4 hörn hittade")
                  : tr("4 hörn hittade, dra dem rätt om de ligger fel")
                : tr("Dra hörnen till modulens hörn")}{" "}
            {tr("· tryck på den långsida som är Kant 1 och på gavel A")}
          </span>
        </div>
        {sketch && job.frames?.length ? (
          <div className="cad-knapprad" role="radiogroup" aria-label={tr("Modulens ram")}>
            {job.frames.map((_, index) => (
              <button key={index} type="button" role="radio" aria-checked={frame === index} className="tm-knapp liten" onClick={() => chooseFrame(index)}>
                {tr("Ram")} {index + 1}
              </button>
            ))}
          </div>
        ) : null}
        {outlines.length ? (
          <div className="cad-knapprad" role="radiogroup" aria-label={tr("Vilken kontur följer modulens kant?")}>
            <span className="cad-dampad">{tr("Vilken kontur följer modulens kant?")}</span>
            {outlines.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={sameCorners(corners, o.corners as Point[])}
                className={`tm-knapp liten cad-kontur-val cad-kontur-${o.id}`}
                onClick={() => setCorners(o.corners as Point[])}
              >
                {o.text}
              </button>
            ))}
          </div>
        ) : null}
        {corners.length === 4 ? <CornerEditor job={job} corners={corners} kant1={kant1} gableA={gableA} onCorners={setCorners} onSide={side} /> : null}
        <div className="cad-knapprad">
          <button
            type="button"
            className="tm-knapp liten"
            onClick={() => {
              setGableA(opposite(gableA));
              setAChosen(true);
            }}
          >
            {tr("Spegla: gavel A i andra änden")}
          </button>
          <button type="button" className="tm-knapp liten" onClick={() => side(opposite(kant1))}>
            {tr("Andra långsidan som Kant 1")}
          </button>
          <button
            type="button"
            className="tm-knapp liten"
            onClick={() => {
              setKant1((kant1 + 1) % 4);
              setGableA((gableA + 1) % 4);
            }}
          >
            {tr("Vrid ett kvarts varv")}
          </button>
        </div>
        <p className={job.corners?.derived ? "cad-ruta" : "cad-dampad"} role={job.corners?.derived ? "status" : undefined}>
          {job.corners?.why ?? tr("Tryck på den långsida som är Kant 1 och på gavel A.")}{" "}
          {gableA === (kant1 + 3) % 4
            ? tr("Från gavel A längs Kant 1 ligger modulen till höger, sett ovanifrån.")
            : tr("Speglad: från gavel A längs Kant 1 ligger modulen till vänster, sett ovanifrån.")}
          {job.message ? ` ${job.message}` : ""}
        </p>
      </div>
      <div className="cad-sidokolumn">
        <div className="cad-kort">
          <h2 className="cad-overrubrik">{tr("Läs av fotot")}</h2>
          <dl className="cad-fakta-lista">
            <dt>{tr("Modul")}</dt>
            <dd>
              {module.name} · {module.scale}
            </dd>
            <dt>{tr("Bredd")}</dt>
            <dd className="tm-mono">
              {module.shape.kind === "trapezoid" ? `${nr(module.shape.width_a)}/${nr(module.shape.width_b)}` : module.shape.kind === "straight" ? nr(module.shape.width) : "–"} mm
            </dd>
            <dt>{tr("Längd")}</dt>
            <dd className="tm-mono">{job.length_given && module.shape.kind !== "curve" ? `${nr(module.shape.length)} mm` : tr("ur fotot")}</dd>
          </dl>
          <PriceText consent={consent} />
          {needsYes ? (
            <div className="cad-samtycke" role="group" aria-label={tr("Vad som skickas")}>
              <p>{disclosure(consent)}</p>
              <p className="cad-dampad">
                {tr("Bara mätbilden skickas, utan fotots plats och kamerans uppgifter. AI:n får svara med fasta svar om vilka spår som hänger ihop; koden mäter. Du godkänner det en gång.")}
              </p>
              <label className="cad-kryss">
                <input type="checkbox" name="samtycke" checked={agreed} onChange={(event) => setAccepted(event.currentTarget.checked ? consent : null)} />
                {tr("Jag godkänner att mätbilden skickas till")} {recipient(consent)}.
              </label>
            </div>
          ) : null}
          <div className="cad-knapprad">
            {aiPossible ? (
              <button
                type="button"
                className="tm-knapp primar"
                disabled={busy || corners.length !== 4 || (needsYes && !agreed)}
                onClick={() => onRead?.(corners, kant1, true, needsYes && agreed, gableA, frame)}
              >
                {consent?.price ? tr("Läs av med AI · {0} tokens", consent.price) : tr("Läs av med AI")}
              </button>
            ) : null}
            <button type="button" className={aiPossible ? "tm-knapp" : "tm-knapp primar"} disabled={busy || corners.length !== 4} onClick={() => onRead?.(corners, kant1, false, false, gableA, frame)}>
              {tr("Läs av utan AI · gratis")}
            </button>
          </div>
          <p className="cad-dampad">{tr("Utan AI svarar du själv på vilka spår som hänger ihop. Allt är ett förslag tills du godkänner spårplanen.")}</p>
        </div>
      </div>
    </div>
  );
}

function Progress({ job }: { job: PhotoJob }) {
  return (
    <div className="cad-kort cad-fotoprogress" role="status" aria-live="polite">
      <h2>{job.state === "queued" ? tr("Väntar i kön") : tr("Läser av fotot")}</h2>
      <progress max={100} value={job.progress} aria-label={tr("Hur långt det har kommit")} />
      <p>
        {job.step} · {job.progress} %
      </p>
      <p className="cad-dampad">{tr("Det tar ungefär en halv minut på ett vanligt foto. Du kan gå härifrån; modulen får en ny version när det är klart.")}</p>
    </div>
  );
}

function MeasureRow({ measure, previous, module, busy, onUse, navigate }: {
  previous?: PhotoMeasure;
  measure: PhotoMeasure; module: Module; busy?: boolean; onUse?: PhotoPageProps["onUseMeasure"]; navigate?: Navigate;
}) {
  const [kept, setKept] = useState(false);
  const [editing, setEditing] = useState(false);
  const [entry, setEntry] = useState("");
  const owner = measure.owner != null ? nr(measure.owner, measure.key === "proportion" ? 2 : 1) : "–";
  const photo = nr(measure.photo, measure.key === "proportion" ? 2 : 1);
  if (measure.agrees || kept) {
    return (
      <li className="cad-mattrad">
        <span className={measure.agrees ? "cad-ok" : "cad-dampad"} aria-hidden="true">
          {measure.agrees ? "✓" : "–"}
        </span>
        <span>{measureLabel(measure)}</span>
        <span className="tm-mono">{owner} · ≈ {photo}</span>
        {kept && <button className="cad-andra-matt" type="button" onClick={() => setKept(false)}>{tr("Visa avvikelsen")}</button>}
      </li>
    );
  }
  const off = measure.owner != null ? Math.abs(measure.owner - measure.photo) : null;
  const { gable, track, key } = measure;
  const choice = (value: number): MeasureChoice | null => {
    if (gable && track) return { gable, track, offset: value };
    if (module.shape.kind === "curve") return null;
    if (key === "langd") return { length: value };
    if (key === "bredd") return { width: value };
    return null;
  };
  const proposal = choice(measure.photo);
  const typed = /^\d+(?:[,.]\d+)?$/.test(entry.trim()) ? choice(Number(entry.replace(",", "."))) : null;
  const canSave = typed && withMeasurement(module, typed);
  // Never subtract a distance measured on the board from a position in the photo.
  const ownerBefore = previous?.owner;
  const showSpacing = previous && ownerBefore != null && measure.owner != null &&
    measure.photo > previous.photo && measure.owner > ownerBefore;
  return (
    <li className="cad-mattrad avviker">
      <div className="cad-mattrad-topp">
        <span className="cad-varning" aria-hidden="true">!</span>
        <b>{measureLabel(measure)}</b>
        <b className="tm-mono">{owner} · ≈ {photo}</b>
      </div>
      <p>
        {off == null ? tr("Du har inget mått här.") : key === "proportion" ? tr("Längden i förhållande till bredden skiljer sig från fotot.")
          : tr("{0} mm ifrån, mer än fotots ± {1} mm.", nr(off), nr(measure.plus_minus))}
        {showSpacing
          ? tr(" Från spår {0} till {1} är det cirka {2} mm i fotot och {3} mm enligt dina mått.", previous.track, track, nr(measure.photo - previous.photo), nr(measure.owner! - ownerBefore))
          : null}
      </p>
      {module.may_edit && module.latest === module.version && (editing ? (
        <form className="cad-mat-om" onSubmit={e => {
          e.preventDefault();
          if (!busy && canSave && typed) onUse?.(typed);
        }}>
          <label>
            {gable ? tr("Från Kant 1 till spårmitt") : measureLabel(measure)} (mm)
            <input autoFocus inputMode="decimal" value={entry} onChange={e => setEntry(e.target.value)} />
          </label>
          {entry && !canSave && <span role="alert">{gable ? tr("Ange ett nytt mått innanför gaveln i spårens ordning.") : tr("Ange ett nytt mått i millimeter.")}</span>}
          <div className="cad-knapprad">
            <button type="submit" className="tm-knapp primar" disabled={busy || !canSave}>{tr("Spara måttet")}</button>
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => setEditing(false)}>{tr("Avbryt")}</button>
          </div>
        </form>
      ) : (
        <div className="cad-knapprad">
          {proposal ? (
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => setEditing(true)}>{tr("Mät om")}</button>
          ) : (
            <a className="tm-knapp" href={editPath(module.id)} onClick={linkClick(navigate, editPath(module.id))}>{tr("Mät om")}</a>
          )}
          {proposal && withMeasurement(module, proposal) && (
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => onUse?.(proposal)}>{tr("Använd")} {photo}</button>
          )}
          {measure.owner != null && (
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => setKept(true)}>{tr("Behåll")} {owner}</button>
          )}
        </div>
      ))}
    </li>
  );
}

function openQuestions(job: PhotoJob): PhotoQuestion[] {
  return (job.questions ?? []).filter((q) => !q.answer);
}

/** Kant 1 och gavel A after reading: mirror or swap at no cost (part c2). */
function Orientation({ job, busy, onOrientation }: { job: PhotoJob; busy?: boolean; onOrientation?: PhotoPageProps["onOrientation"] }) {
  const kant1 = job.corners?.kant1 ?? 0;
  const gableA = job.corners?.gable_a ?? (kant1 + 3) % 4;
  const mirrored = gableA !== (kant1 + 3) % 4;
  return (
    <div className="cad-kort cad-orientering">
      <div className="cad-kortrubrik">
        <h2>{tr("Kant 1 och gavel A")}</h2>
        <span className="cad-fyll" />
        <span className="cad-tagg gron">{tr("Kostar inget")}</span>
      </div>
      <p className="cad-dampad">
        {mirrored ? tr("Speglad: modulen ligger till vänster om Kant 1 från gavel A.") : tr("Modulen ligger till höger om Kant 1 från gavel A, som CAD ritar den.")} {tr("Ett annat val räknas om ur samma mätbild, utan ny avläsning.")}
      </p>
      <div className="cad-knappstapel">
        <button type="button" className="tm-knapp" disabled={busy} onClick={() => onOrientation?.(kant1, opposite(gableA))}>
          {tr("Byt gavel A och B")}
        </button>
        <button type="button" className="tm-knapp" disabled={busy} onClick={() => onOrientation?.(opposite(kant1), gableA)}>
          {tr("Kant 1 på andra långsidan")}
        </button>
      </div>
    </div>
  );
}

function Result({ module, job, navigate, onAnswer, onUseMeasure, onApprovePlan, onOrientation, busy }: PhotoPageProps & { job: PhotoJob }) {
  const [tracks, setTracks] = useState(true);
  const [under, setUnder] = useState(false);
  const sketch = job.profile === "skiss";
  const measures = compared(module, job);
  const agree = measures.filter((m) => m.agrees).length;
  const open = openQuestions(job);
  const topology = open.filter((q) => q.topology);
  const others = open.filter((q) => !q.topology);
  const quality = job.quality;
  const gauge = job.gauge;
  // A photo can outlive several edits. The accepted plan is the graph of this
  // version, while the original observation still supplies the photo measurements.
  const approved = module.status === "approved";
  const savedImage = !job.preview && job.measure?.job === job.id ? job.measure : null;
  const overview = modulePath(module.id, "oversikt", module.version !== module.latest ? module.version : undefined);
  const summary = approved ? {
    tracks_a: module.gables.find(g => g.end === "A")?.tracks.length ?? 0,
    tracks_b: module.gables.find(g => g.end === "B")?.tracks.length ?? 0,
    switches: module.graph.switches?.length ?? 0,
    crossings: module.graph.nodes?.filter(n => n.type === "crossing").length ?? 0,
    ends: module.graph.nodes?.filter(n => n.type === "buffer_stop").length ?? 0,
    track_length: module.track_length,
    deviation: null,
  } : job.summary;
  const length = job.length;
  const shape = module.shape;
  const width = shape.kind === "trapezoid" ? shape.width_a : shape.kind === "straight" ? shape.width : 0;
  const photoWidth = measures.find(m => m.key === "bredd")?.photo;
  const worstPm = Math.max(job.length_plus_minus ?? 0, ...measures.map((m) => m.plus_minus));
  return (
    <>
      <ul className="cad-kort cad-kedjerad" aria-label={tr("Vad fotot gav")}>
        <li>
          <span className="cad-ok">✓</span> {tr("4 hörn")} {job.corners?.found ? tr("hittade") : tr("satta")}
        </li>
        <li>
          <span className="cad-ok">✓</span> {tr("Bilden uträtad")}
          {quality ? ` · ${nr(quality.px_per_mm)} px per mm` : ""}
        </li>
        {gauge?.value != null ? (
          <li>
            <span className={gauge.agrees ? "cad-ok" : "cad-varning"}>{gauge.agrees ? "✓" : "⚠"}</span> {tr("Skala från spårvidden ·")} {module.scale}{" "}
            {nr(gauge.nominal)} {tr("mm på")} {gauge.places} {tr("ställen")}
          </li>
        ) : null}
        <li>
          <span className="cad-ok">✓</span> {tr("Spåren ritade")}
        </li>
        {measures.length ? (
          <li className={agree < measures.length ? "avviker" : undefined}>
            <span className={agree < measures.length ? "cad-varning" : "cad-ok"}>{agree < measures.length ? "⚠" : "✓"}</span> {agree} {tr("av")}{" "}
            {measures.length} {tr("mått stämmer")}
          </li>
        ) : null}
        <li className="cad-fyll" aria-hidden="true" />
        <li className="cad-dampad">{tr("mätosäkerhet ±")}{nr(worstPm)} mm</li>
      </ul>
      {quality && quality.gates.some((g) => g.level !== "ok") ? (
        <ul className="cad-ruta cad-grindar" aria-label={tr("Fotots kvalitet")}>
          {quality.gates
            .filter((g) => g.level !== "ok")
            .map((g) => (
              <li key={g.key} className={g.level}>
                {LEVEL_MARK[g.level]} {g.text}
              </li>
            ))}
        </ul>
      ) : null}
      <div className="cad-fotolayout cad-kontroll">
        <div className="cad-hoger">
          <div className="cad-kort cad-fotokort">
            <div className="cad-kortrubrik">
              <h2>{savedImage ? tr("Mätbilden") : sketch ? tr("Skissen") : tr("Fotot")}</h2>
              <span className="cad-dampad">
                {savedImage ? tr("från") : sketch ? tr("inläst") : tr("taget")} {dayText(job.created_at)}
                {job.ai ? tr(" · läst av {0}", job.ai) : tr(" · läst utan AI")}
              </span>
              {savedImage && <span className="cad-dampad">{sketch ? tr("Originalskissen är borttagen.") : tr("Originalfotot är borttaget.")}</span>}
              <span className="cad-fyll" />
              {job.preview && <div className="cad-vaxel" role="group" aria-label={tr("Visa")}>
                <button type="button" aria-pressed={!tracks} onClick={() => setTracks(false)}>
                  {sketch ? tr("Bara skissen") : tr("Bara fotot")}
                </button>
                <button type="button" aria-pressed={tracks} onClick={() => setTracks(true)}>
                  {sketch || !job.ai ? tr("Med spåren") : tr("Med AI-spåren")}
                </button>
              </div>}
            </div>
            <div className="cad-kontrollfoto">
              {savedImage ? <MeasurementImage layer={savedImage} name={module.name} /> : <PhotoWithTracks job={job} tracks={tracks} />}
              {job.preview && <span className="cad-fotonyckel" aria-hidden="true">
                {!!job.corners?.corners?.length && <span>{tr("hörn")}</span>}
                {tracks && !!job.tracks_on_photo?.length && <span className="cad-fotosparet">{job.ai && !sketch ? tr("AI-spår") : tr("spår")}</span>}
              </span>}
            </div>
          </div>
          <div className="cad-kort">
            <div className="cad-kortrubrik">
              <h2>{tr("Uträtad ritning")}</h2>
              <span className="cad-dampad">{tr("fotot omräknat till millimeter")}</span>
              <span className="cad-fyll" />
              <span className="cad-legend">
                {approved ? <><i /> {tr("Godkända spår")}</> : (
                  <><i className="streckad orange" /> {sketch ? tr("Förslag ur skissen") : job.ai ? tr("AI-förslag") : tr("Spårförslag")}</>
                )}
              </span>
              <span className="cad-legend">
                <i className="egen" /> {tr("Dina mått")}
              </span>
              {job.measure && (
                <button type="button" className="tm-knapp cad-under" aria-pressed={under} onClick={() => setUnder(!under)}>
                  {sketch ? tr("Skissen under") : tr("Fotot under")}
                </button>
              )}
            </div>
            <Straightened module={module} job={job} measures={measures} under={under} />
            <p className="cad-dampad cad-centrerad">
              {length != null ? tr("{0}{1} mm enligt fotot", nr(length, 0), photoWidth != null ? ` × ${nr(photoWidth, 0)}` : "") : tr("Längden räknas inte ur fotot")}
              {job.length_given && shape.kind !== "curve" ? tr(" · du angav {0} × {1}", nr(shape.length, 0), nr(width, 0)) : ""}
            </p>
          </div>
        </div>
        <div className="cad-sidokolumn">
          <div className="cad-kort">
            <div className="cad-kortrubrik">
              <h2>{tr("Dina mått mot fotot")}</h2>
              <span className="cad-fyll" />
              <span className="cad-dampad">{tr("du · fotot")}</span>
            </div>
            {approved && module.may_edit && module.version === module.latest && (
              <p className="cad-dampad">{tr("Dina mått gäller. Sparar du nya mått får du ett nytt utkast.")}</p>
            )}
            <ul className="cad-mattlista">
              {measures.map((m) => (
                <MeasureRow key={JSON.stringify([job.id, module.version, m.key, m.owner, m.photo])}
                  measure={m} module={module} busy={busy} navigate={navigate} onUse={onUseMeasure}
                  previous={m.gable && m.track ? measures.find(p => p.gable === m.gable && p.track === m.track! - 1) : undefined} />
              ))}
            </ul>
            {!job.length_given && length != null ? (
              <p>
                <a href={photoPath(module.id, job.id, "langd")} onClick={linkClick(navigate, photoPath(module.id, job.id, "langd"))}>
                  {tr("Längden ur fotot:")} {nr(length, 0)} mm ± {nr(job.length_plus_minus ?? 0)}
                </a>
              </p>
            ) : null}
          </div>
          {module.may_edit && module.latest === module.version && (
            <Orientation job={job} busy={busy} onOrientation={onOrientation} />
          )}
          {others.map((q) => (
            <div key={q.key} className="cad-kort cad-fraga">
              <h2>{q.title}</h2>
              <p>{q.text}</p>
              <div className="cad-knapprad">
                {q.choices.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="tm-knapp"
                    disabled={busy}
                    onClick={() => {
                      if (q.kind === "scale" && c.id === "anvand") {
                        const match = /(\d+)$/.exec(q.key);
                        if (match) onUseMeasure?.({ width: Number(match[1]) });
                      }
                      onAnswer?.(q.key, c.id);
                    }}
                  >
                    {c.text}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="cad-kort">
            <div className="cad-kortrubrik">
              <h2>{tr("Spårplanen")}</h2>
              {approved ? <span className="cad-status godkand">{tr("Godkänd")}</span> : (
                <span className="cad-tagg forslag">{sketch ? tr("Förslag ur skissen, ± 20 mm") : job.ai ? tr("AI-förslag") : tr("Spårförslag")}</span>
              )}
            </div>
            {summary ? (
              <dl className="cad-fakta-lista">
                <dt>{tr("Spår vid gavlarna")}</dt>
                <dd>
                  {summary.tracks_a} {tr("vid A ·")} {summary.tracks_b} {tr("vid B")}
                </dd>
                <dt>{tr("Växlar")}</dt>
                <dd>{summary.switches}</dd>
                {summary.crossings ? (
                  <>
                    <dt>{tr("Korsningar")}</dt>
                    <dd>{summary.crossings}</dd>
                  </>
                ) : null}
                {summary.ends ? (
                  <>
                    <dt>{tr("Stickspår")}</dt>
                    <dd>{count(summary.ends, tr("med stoppbock"), tr("med stoppbock"))}</dd>
                  </>
                ) : null}
                <dt>{tr("Spår totalt")}</dt>
                <dd>≈ {nr(summary.track_length / 1000)} m</dd>
                {summary.deviation ? (
                  <>
                    <dt>{tr("Avviker från")} {sketch ? tr("skissen") : tr("fotot")}</dt>
                    <dd>
                      median {nr(summary.deviation.median, 2)} {tr("mm, högst")} {nr(summary.deviation.max, 2)} mm
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {!approved && topology.length ? (
              <p className="cad-ruta">
                {count(topology.length, tr("parti"), tr("partier"))} {tr("att kontrollera innan spårplanen kan godkännas.")}{" "}
                <a href={photoPath(module.id, job.id, "osakert", topology[0]?.key)} onClick={linkClick(navigate, photoPath(module.id, job.id, "osakert", topology[0]?.key))}>
                  {tr("Svara")}
                </a>
              </p>
            ) : null}
            <div className="cad-knappstapel">
              {approved ? (
                <a className="tm-knapp primar" href={overview} onClick={linkClick(navigate, overview)}>
                  {tr("Visa modulen")}
                </a>
              ) : (
                <button type="button" className="tm-knapp primar" disabled={busy || !module.may_edit || topology.length > 0 || module.version !== module.latest} onClick={() => onApprovePlan?.()}>
                  {tr("Godkänn spårplanen")}
                </button>
              )}
              <a className="tm-knapp" href={drawingPath(module.id)} onClick={linkClick(navigate, drawingPath(module.id))}>
                {tr("Rätta i ritningen")}
              </a>
            </div>
            {!approved && <p className="cad-dampad">{tr("Spårplanen sparas som förslag tills du godkänt den. Dina mått ändras bara om du själv väljer det.")}</p>}
          </div>
        </div>
      </div>
    </>
  );
}

function Kontroll(props: PhotoPageProps) {
  const { module, job, navigate } = props;
  const open = job ? openQuestions(job) : [];
  const disagree = job ? compared(module, job).filter((m) => !m.agrees).length : 0;
  const toCheck = disagree + open.length;
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <Crumbs module={module} here={tr("Foto och kontroll")} navigate={navigate} />
      <div className="cad-rubrikrad">
        <h1 id="rubrik">{tr("Foto och kontroll")}</h1>
        <span className="cad-pill tm-mono">{module.number}</span>
        {job?.state === "done" && (module.status === "approved" ? (
          <span className="cad-status godkand">Version {module.version} {tr("godkänd")}</span>
        ) : toCheck ? <span className="cad-tagg orange">{count(toCheck, tr("sak att kolla"), tr("saker att kolla"))}</span> : null)}
        <span className="cad-fyll" />
        <a className="tm-knapp" href={modulePath(module.id, "foto")} onClick={linkClick(navigate, modulePath(module.id, "foto"))}>
          {tr("Byt foto")}
        </a>
      </div>
      {props.error ? (
        <p className="cad-fel" role="alert">
          {props.error}
        </p>
      ) : null}
      {!job ? <p>{tr("Hämtar fotot …")}</p> : null}
      {job && (job.state === "corners" || job.state === "failed") ? <ConfirmCorners key={job.id} {...props} job={job} /> : null}
      {job && (job.state === "queued" || job.state === "running") ? <Progress job={job} /> : null}
      {job && job.state === "done" ? <Result key={job.id} {...props} job={job} /> : null}
    </section>
  );
}

// --- Längden ur fotot ---------------------------------------------------------------------------

function Langd(props: PhotoPageProps) {
  const { module, job, navigate, onUseMeasure } = props;
  const [typed, setTyped] = useState("");
  const input = useRef<HTMLInputElement>(null);
  if (!job || job.state !== "done" || job.length == null) {
    return (
      <section className="cad-sida">
        <Crumbs module={module} here={tr("Längden ur fotot")} navigate={navigate} />
        <p>{job ? tr("Fotot är inte läst än.") : tr("Hämtar fotot …")}</p>
      </section>
    );
  }
  const length = job.length;
  const pm = job.length_plus_minus ?? 0;
  const shape = module.shape;
  const width = shape.kind === "trapezoid" ? shape.width_a : shape.kind === "straight" ? shape.width : 0;
  const sleepers = job.sleepers;
  const gauge = job.gauge;
  const quality = job.quality;
  const tilt = quality?.tilt ?? 0;
  const value = Number(typed.replace(",", "."));
  const outside = typed.trim() !== "" && value > 0 && Math.abs(value - length) > pm;
  const kontroll = photoPath(module.id, job.id);
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={tr("Var du är")}>
        <a href={PATHS.library} onClick={linkClick(navigate, PATHS.library)}>
          {tr("Moduler")}
        </a>{" "}
        ›{" "}
        <a href={modulePath(module.id)} onClick={linkClick(navigate, modulePath(module.id))}>
          {module.name}
        </a>{" "}
        ›{" "}
        <a href={kontroll} onClick={linkClick(navigate, kontroll)}>
          {tr("Foto och kontroll")}
        </a>
      </nav>
      <div className="cad-rubrikrad">
        <h1 id="rubrik">{tr("Längden ur fotot")}</h1>
        <span className="cad-tagg orange">{tr("Förslag")}</span>
        <span className="cad-fyll" />
        <button type="button" className="tm-knapp" onClick={() => input.current?.focus()}>
          {tr("Jag skriver in längden")}
        </button>
        <button
          type="button"
          className="tm-knapp primar"
          onClick={() => {
            if (shape.kind !== "curve" && Math.abs(shape.length - length) > 0.5) onUseMeasure?.({ length });
            navigate?.(kontroll);
          }}
        >
          {tr("✓ Använd")} {nr(length, 0)} mm
        </button>
      </div>
      <div className="cad-fotolayout">
        <div>
          <div className="cad-kort cad-fotokort">
            {job.measure ? (
              <svg
                className="cad-fotobild"
                viewBox={`${f(job.measure.grid.x0 - 4)} ${f(job.measure.grid.y0 - 4)} ${f(job.measure.grid.width / job.measure.grid.ppm + 8)} ${f(job.measure.grid.height / job.measure.grid.ppm + 8)}`}
                role="img"
                aria-label={tr("Mätbilden, längden ≈ {0} mm", nr(length, 0))}
              >
                <PhotoImage layer={job.measure} />
                <line className="cad-langdlinje" x1={0} y1={width - 4} x2={length} y2={width - 4} strokeWidth={3} strokeDasharray="14 8" />
                <line className="cad-breddlinje" x1={length - 6} y1={0} x2={length - 6} y2={width} strokeWidth={4} />
                <text className="cad-langdtext" x={length / 2} y={width - 18} textAnchor="middle" fontSize={Math.max(18, width / 22)}>
                  {tr("längd ≈")} {nr(length, 0)} mm
                </text>
                <text className="cad-breddtext" x={length - 18} y={width / 2} textAnchor="end" fontSize={Math.max(18, width / 22)}>
                  {nr(width, 0)}
                </text>
              </svg>
            ) : null}
          </div>
          <p className="cad-dampad cad-bildtext">
            <span>{tr("Fotot uträtat till")} {quality ? nr(quality.px_per_mm) : "–"} px per mm</span>
            <span>{job.corners?.found ? tr("Hörnen hittade i alla fyra") : tr("Hörnen satta för hand")}</span>
            <span>{tilt < 3 ? tr("Taget nästan rakt ovanifrån") : tr("Taget {0}° från rakt ovanifrån, uträtat", nr(tilt))}</span>
          </p>
        </div>
        <div className="cad-sidokolumn">
          <div className="cad-kort">
            <h2 className="cad-overrubrik">{tr("Dina mått")}</h2>
            <dl className="cad-fakta-lista">
              <dt>{tr("Bredd")}</dt>
              <dd className="tm-mono">{nr(width)} mm</dd>
              <dt>{tr("Längd")}</dt>
              <dd>{job.length_given && shape.kind !== "curve" ? <span className="tm-mono">{nr(shape.length)} mm</span> : tr("ej ifylld")}</dd>
            </dl>
          </div>
          <div className="cad-kort">
            <h2 className="cad-overrubrik">{tr("Uträknat ur fotot")}</h2>
            <p className="cad-stortal">
              <b>{nr(length, 0)}</b> mm <span className="cad-dampad">± {nr(pm)} mm</span>
            </p>
            <p>
              {tr("Bredden")} {nr(width, 0)} {tr("mm och de fyra hörnen ger skalan längs båda ledderna. Det fungerar också för trapetsmoduler, där förskjutningen räknas fram samtidigt.")}
            </p>
          </div>
          <div className="cad-kort">
            <h2 className="cad-overrubrik">{tr("Kontroll med spåret")}</h2>
            <table className="cad-tabell">
              <thead>
                <tr>
                  <th scope="col">{tr("Mätning")}</th>
                  <th scope="col">{tr("Värde")}</th>
                  <th scope="col">
                    <span className="cad-dold">{tr("Stämmer")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{tr("Sliperdelning, raka spår")}</th>
                  <td className="tm-mono">{sleepers?.straight != null ? `${nr(sleepers.straight, 2)} mm` : "–"}</td>
                  <td>{sleepers?.straight != null ? <span className="cad-tagg gron">{tr("✓ mätt")}</span> : <span className="cad-tagg">{tr("inga raka")}</span>}</td>
                </tr>
                <tr>
                  <th scope="row">{tr("Sliperdelning, sneda spåret")}{sleepers?.slanting_angle != null ? ` (${nr(sleepers.slanting_angle, 0)}°)` : ""}</th>
                  <td className="tm-mono">{sleepers?.slanting != null ? `${nr(sleepers.slanting, 2)} mm` : "–"}</td>
                  <td>
                    {sleepers?.agree == null ? (
                      <span className="cad-tagg">{tr("inga sneda")}</span>
                    ) : sleepers.agree ? (
                      <span className="cad-tagg gron">{tr("✓ lika")}</span>
                    ) : (
                      <span className="cad-tagg orange">{tr("olika")}</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <th scope="row">{tr("Spårvidd")}</th>
                  <td className="tm-mono">{gauge?.value != null ? `${nr(gauge.value, 2)} mm` : "–"}</td>
                  <td>
                    {gauge?.agrees == null ? (
                      <span className="cad-tagg">{tr("för brusig")}</span>
                    ) : gauge.agrees ? (
                      <span className="cad-tagg gron">✓ {nr(gauge.nominal)}</span>
                    ) : (
                      <span className="cad-tagg orange">{tr("inte")} {nr(gauge.nominal)}</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="cad-dampad">
              {sleepers?.agree
                ? tr("Sliperdelningen är densamma på raka och sneda spår, så skalan stämmer på längden också.")
                : sleepers?.agree === false
                  ? tr("Sliperdelningen skiljer mellan raka och sneda spår: kontrollera hörnen innan du litar på längden.")
                  : tr("Modulen har inget snett spår att jämföra med; längden vilar på hörnen och bredden.")}
              {gauge?.agrees == null ? tr(" Spårvidden varierar för mycket för att användas här.") : ""}
            </p>
          </div>
          <div className="cad-kort">
            <h2 className="cad-overrubrik">{tr("Mät gärna själv")}</h2>
            <label className="cad-falt cad-uppmatt">
              <span>{tr("Uppmätt längd")}</span>
              <span className="cad-mm">
                <input ref={input} name="uppmatt-langd" inputMode="decimal" placeholder={nr(length, 0)} value={typed} onChange={(event) => setTyped(event.currentTarget.value)} />
                <span aria-hidden="true">mm</span>
              </span>
            </label>
            <p className={outside ? "cad-fel" : "cad-dampad"} role={outside ? "alert" : undefined}>
              {tr("Får du under")} {nr(length - pm, 0)} {tr("eller över")} {nr(length + pm, 0)} {tr("mm stämmer något inte. Lita på tumstocken och ta ett nytt foto.")}
            </p>
            <button
              type="button"
              className="tm-knapp"
              disabled={!(value > 0)}
              onClick={() => {
                onUseMeasure?.({ length: value });
                navigate?.(kontroll);
              }}
            >
              {tr("Spara")} {typed.trim() ? `${typed.trim()} mm` : tr("längden")}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// --- Osäkert parti ------------------------------------------------------------------------------

const SKETCH_HINT: Record<string, string> = {
  get two_switches() { return tr("Spåren förbinds. Ett tåg kan byta spår här."); },
  get crossing() { return tr("Spåren korsar utan förbindelse. Inga växlar."); },
  get single_slip() { return tr("En korsning där ett tåg kan byta spår åt ena hållet."); },
  get double_slip() { return tr("En korsning där ett tåg kan byta spår åt båda hållen."); },
  get joined() { return tr("Spåren hänger ihop."); },
  get apart() { return tr("Spåren hänger inte ihop här."); },
};

/** A choice's sketch: two tracks in grey with the black centre lines, as the view Osakert. */
export function Sketch({ kind }: { kind: NonNullable<PhotoChoice["sketch"]> | null | undefined }) {
  const bed = (d: string, key: string) => <path key={key} d={d} className="cad-skiss-bank" />;
  const line = (d: string, key: string) => <path key={key} d={d} className="cad-skiss-linje" />;
  const paths: [string, string][] =
    kind === "crossing" || kind === "single_slip" || kind === "double_slip"
      ? [
          ["M10 20C70 20 100 50 120 50S170 80 230 80", "a"],
          ["M10 80C70 80 100 50 120 50S170 20 230 20", "b"],
        ]
      : kind === "apart"
        ? [
            ["M10 25H230", "a"],
            ["M10 75H230", "b"],
          ]
        : [
            ["M10 25H230", "a"],
            ["M10 75H230", "b"],
            ["M70 25C110 25 120 75 170 75", "c"],
          ];
  return (
    <svg className="cad-skiss" viewBox="0 0 240 100" aria-hidden="true">
      {paths.map(([d, key]) => bed(d, `bank-${key}`))}
      {paths.map(([d, key]) => line(d, `linje-${key}`))}
      {kind === "two_switches" || kind === "joined" ? (
        <>
          <circle cx={70} cy={25} r={7} className="cad-skiss-vaxel" />
          <circle cx={170} cy={75} r={7} className="cad-skiss-vaxel" />
        </>
      ) : null}
      {kind === "crossing" ? <path d="M120 40L130 50L120 60L110 50Z" className="cad-skiss-korsning" /> : null}
      {kind === "single_slip" || kind === "double_slip" ? (
        <>
          <path d="M85 35C105 40 135 40 155 35" className="cad-skiss-linje" />
          {kind === "double_slip" ? <path d="M85 65C105 60 135 60 155 65" className="cad-skiss-linje" /> : null}
        </>
      ) : null}
    </svg>
  );
}

/** No upload until the owner has seen the price and recipient for this extra image. */
export function CloseupApproval({ file, consent, busy, onSend, onCancel }: {
  file: File;
  consent: PhotoConsent | null;
  busy?: boolean;
  onSend: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="cad-kort">
      <b>{file.name}</b>
      {consent?.available ? (
        <p>{tr("Närbilden skickas utan metadata till")} {recipient(consent)}. {consent.payer ? `${consent.payer} · ` : ""}{consent.price} tokens.</p>
      ) : <p>{consent?.message ?? tr("Hämtar priset …")}</p>}
      <button type="button" className="tm-knapp" disabled={busy} onClick={onCancel}>{tr("Avbryt")}</button>{" "}
      <button type="button" className="tm-knapp primar" disabled={busy || !consent?.available} onClick={onSend}>{tr("Skicka närbild")}</button>
    </div>
  );
}

function Osakert(props: PhotoPageProps) {
  const { module, job, question, navigate, onAnswer, onCloseup, consent, busy } = props;
  const all = job ? (job.questions ?? []).filter((q) => q.topology) : [];
  const open = all.filter((q) => !q.answer);
  const asked = all.find((q) => q.key === question) ?? open[0] ?? all[0];
  const [closeup, setCloseup] = useState<{ job: string; key: string; file: File } | null>(null);
  const [chosen, setChosen] = useState<string | null>(asked?.answer ?? asked?.ai ?? asked?.code ?? null);
  const kontroll = job ? photoPath(module.id, job.id) : modulePath(module.id);
  if (!job || !asked) {
    return (
      <section className="cad-sida">
        <Crumbs module={module} here={tr("Att kolla")} navigate={navigate} />
        <h1>{tr("Inget parti att kontrollera")}</h1>
        <p>
          <a href={kontroll} onClick={linkClick(navigate, kontroll)}>
            {tr("Till Foto och kontroll")}
          </a>
        </p>
      </section>
    );
  }
  const number = all.indexOf(asked) + 1;
  const switches = job.summary?.switches ?? 0;
  const gableTracks = (job.summary?.tracks_a ?? 0) + (job.summary?.tracks_b ?? 0);
  const layer = job.measure;
  const span = Math.max(260, (asked?.span ?? 0) / 2);
  const fromB = module.shape.kind !== "curve" ? module.shape.length - asked.at[0] : 0;
  const choice = asked.choices.find((c) => c.id === chosen);
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <Crumbs module={module} here={tr("Att kolla")} navigate={navigate} />
      <div className="cad-rubrikrad">
        <h1 id="rubrik">{tr("Ett parti att kontrollera")}</h1>
        <span className="cad-tagg gul">
          ⚠ {number} {tr("av")} {all.length}
        </span>
        <span className="cad-dampad">
          {tr("Övriga")} {count(switches, tr("växel"), tr("växlar"))} {tr("och")} {count(gableTracks, tr("gavelspår"), tr("gavelspår"))} {tr("är klara")}
        </span>
      </div>
      {props.error ? (
        <p className="cad-fel" role="alert">
          {props.error}
        </p>
      ) : null}
      <div className="cad-osakert">
        <div>
          <div className="cad-kort cad-fotokort">
            {layer ? (
              <svg
                className="cad-fotobild"
                viewBox={`${f(asked.at[0] - span)} ${f(asked.at[1] - span * 0.5)} ${f(span * 2)} ${f(span)}`}
                role="img"
                aria-label={tr("Partiet förstorat ur fotot")}
              >
                <PhotoImage layer={layer} />
                <ellipse className="cad-osakert-ring" cx={asked.at[0]} cy={asked.at[1]} rx={span * 0.32} ry={span * 0.22} strokeWidth={2.5} strokeDasharray="10 7" />
                {(asked.marks ?? []).map((m) => (
                  <g key={`mark-${m.label}`} className="cad-osakert-mark" data-mark={m.label}>
                    <circle cx={m.at[0]} cy={m.at[1]} r={span * 0.025} strokeWidth={2} />
                    <text x={m.at[0] + span * 0.035} y={m.at[1] - span * 0.035} fontSize={span * 0.06}>
                      {m.label}
                    </text>
                  </g>
                ))}
              </svg>
            ) : null}
          </div>
          <p className="cad-dampad">
            {tr("Förstorat ur fotot,")} {mmText(Math.min(asked.at[0], fromB))} {tr("mm från gavel")} {asked.at[0] <= fromB ? "A" : "B"}.
            {job.quality ? tr(" Fotot gav {0} px per mm{1}", nr(job.quality.px_per_mm), job.quality.px_per_mm < 2 ? tr(", så här finns bara några få pixlar per räl.") : ".") : ""}
          </p>
        </div>
        <div className="cad-hoger">
          <div className="cad-kort">
            <h2 className="cad-overrubrik">{asked.source === "ai" ? tr("Vad AI:n ser") : tr("Vad koden ser")}</h2>
            <p>{asked.text}</p>
            {asked.closeup_ai ? <p className="cad-dampad">{tr("Med närbilden:")} {asked.closeup_ai}</p> : null}
          </div>
          <div className="cad-val" role="radiogroup" aria-label={asked.title}>
            {asked.choices.map((c) => (
              <label key={c.id} className={`cad-kort cad-valkort${chosen === c.id ? " valt" : ""}`}>
                <span className="cad-valrubrik">
                  <input type="radio" name="parti" value={c.id} checked={chosen === c.id} onChange={() => setChosen(c.id)} />
                  <b>{c.text}</b>
                  {c.id === asked.ai ? <span className="cad-tagg forslag">{tr("AI:n")}</span> : null}
                  {c.id === asked.code && asked.code !== asked.ai ? <span className="cad-tagg">{tr("koden")}</span> : null}
                </span>
                {c.sketch ? <Sketch kind={c.sketch} /> : null}
                <span className="cad-dampad">{c.hint ?? (c.sketch ? SKETCH_HINT[c.sketch] : "")}</span>
              </label>
            ))}
          </div>
          <label className="cad-kort cad-narbild">
            <span className="cad-narbild-ikon" aria-hidden="true">
              ◉
            </span>
            <span>
              <b>{tr("Ta en närbild av partiet")}</b>
              <br />
              <span className="cad-dampad">{tr("Håll mobilen 30 cm ovanför. AI:n tittar igen med närbilden.")}</span>
            </span>
            <span className="cad-fyll" />
            <span className="cad-pill">{consent?.own_ai ? tr("gratis") : `◎ ${consent?.price ?? 12} tokens`}</span>
            <input
              className="cad-dold"
              type="file"
              name="narbild"
              accept="image/jpeg,image/png"
              disabled={busy || !consent?.available}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) setCloseup({ job: job.id, key: asked.key, file });
                event.currentTarget.value = "";
              }}
            />
          </label>
          {closeup && closeup.job === job.id && closeup.key === asked.key ? (
            <CloseupApproval file={closeup.file} consent={consent} busy={busy} onCancel={() => setCloseup(null)}
              onSend={() => { onCloseup?.(asked.key, closeup.file); setCloseup(null); }} />
          ) : null}
          <div className="cad-sparrad">
            <span className="cad-dampad">{tr("Resten av spårplanen påverkas inte av valet.")}</span>
            <span className="cad-fyll" />
            <a className="tm-knapp" href={kontroll} onClick={linkClick(navigate, kontroll)}>
              {tr("Fråga mig senare")}
            </a>
            <button type="button" className="tm-knapp primar" disabled={busy || !chosen} onClick={() => chosen && onAnswer?.(asked.key, chosen)}>
              {tr("✓ Spara")}{choice ? `: ${choice.text.toLowerCase()}` : ""}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Foto och kontroll, Längden ur fotot or Osäkert parti, by the address. */
export function PhotoPage(props: PhotoPageProps): ReactNode {
  const { job, module, navigate } = props;
  if (job && !samePhoto(module, job)) {
    const current = modulePath(module.id, "foto");
    return <section className="cad-sida">
      <h1>{tr("Foto och kontroll")}</h1>
      <p role="status">{tr("Fotot hör inte till den här versionen av modulen.")}</p>
      <a className="tm-knapp" href={current} onClick={linkClick(navigate, current)}>{tr("Visa modulens foto")}</a>
    </section>;
  }
  if (props.view === "langd") return <Langd {...props} />;
  if (props.view === "osakert") return <Osakert key={props.question ?? ""} {...props} />;
  return <Kontroll {...props} />;
}

// --- Modulens sida: the Foto tab -----------------------------------------------------------------

export type PhotoTabProps = {
  module: Module;
  consent: PhotoConsent | null;
  storage?: StorageUse | null;
  busy?: boolean;
  error?: string | null;
  navigate?: Navigate;
  now?: Date;
  onUpload?: (start: PhotoStart, files: File[]) => void;
  onPhotoSettings?: (change: { keep_original?: boolean; training?: boolean }) => void;
  onRecompute?: (job: string) => void;
};

const DAY = 24 * 60 * 60 * 1000;

/** The Foto tab (CAD-05): the measuring image the version came from, how long the original is
 * kept, Spara original, the training opt-in, and Räkna om med nya versionen. */
export function PhotoTab({ module, consent, storage, busy, error, navigate, now = new Date(), onUpload, onPhotoSettings, onRecompute }: PhotoTabProps) {
  const photo = module.photo;
  const old = module.version !== module.latest;
  const days = photo?.original_until ? Math.max(0, Math.ceil((new Date(photo.original_until).getTime() - now.getTime()) / DAY)) : null;
  return (
    <div className="cad-fotoflik">
      {photo ? (
        <div className="cad-fotolayout">
          <div className="cad-kort cad-fotokort">
            <div className="cad-kortrubrik">
              <h2>{tr("Mätbilden")}</h2>
              <span className="cad-dampad">
                {tr("uträtad till millimeter ·")} {dayText(photo.taken_at)} {tr("· bildkedjan")} {photo.chain}
              </span>
            </div>
            <MeasurementImage name={module.name} layer={{ job: photo.job, url: photo.display_url, grid: photo.grid }} />
            <p className="cad-knapprad">
              <a className="tm-knapp" href={photoPath(module.id, photo.job)} onClick={linkClick(navigate, photoPath(module.id, photo.job))}>
                {tr("Foto och kontroll")}
              </a>
              <a className="tm-knapp" href={photo.measure_url} download>
                {tr("Hämta mätbilden")}
              </a>
            </p>
          </div>
          <div className="cad-sidokolumn">
            <div className="cad-kort">
              <h2 className="cad-overrubrik">{tr("Originalet")}</h2>
              <p>
                {photo.original_kept
                  ? tr("Originalet sparas och räknas i ditt utrymme.")
                  : days != null
                    ? tr("Originalet sparas till modulen godkänns, högst {0} till ({1}).", count(days, tr("dag"), tr("dagar")), dayText(photo.original_until ?? ""))
                    : tr("Originalet är borttaget. Mätbilden finns kvar.")}
              </p>
              <label className="cad-kryss">
                <input
                  type="checkbox"
                  name="spara-original"
                  checked={module.keep_original ?? false}
                  disabled={!module.may_edit || busy || (!photo.original_kept && days == null)}
                  onChange={(event) => onPhotoSettings?.({ keep_original: event.currentTarget.checked })}
                />
                {tr("Spara original")}
              </label>
              {storage ? (
                <p className="cad-dampad">
                  {tr("Ditt utrymme för modulfoton:")} {nr(storage.used / MB)} {tr("av")} {nr(storage.limit / MB, 0)} {tr("MB, skilt från Catalogs.")}
                  {storage.waiting ? tr(" {0} MB original väntar på godkännande och räknas inte.", nr(storage.waiting / MB)) : ""}
                </p>
              ) : null}
            </div>
            <div className="cad-kort">
              <h2 className="cad-overrubrik">{tr("Träna TrainMeets spårmodell")}</h2>
              <label className="cad-kryss">
                <input
                  type="checkbox"
                  name="traning"
                  checked={Boolean(module.training_at)}
                  disabled={!module.may_edit || busy}
                  onChange={(event) => onPhotoSettings?.({ training: event.currentTarget.checked })}
                />
                {tr("Ja, TrainMeet får använda mätbilden och spårplanen för att träna sin spårmodell.")}
              </label>
              <p className="cad-dampad">
                {module.training_at ? tr("Du sa ja {0}. ", dayText(module.training_at)) : ""}{tr("Bara mätbilden och geometrin, aldrig originalet. Inget tränas än. Du kan ändra dig när som helst.")}
              </p>
            </div>
            <div className="cad-kort">
              <h2 className="cad-overrubrik">{tr("Bildkedjan")}</h2>
              <p>
                {tr("Läst med version")} {photo.chain}.{" "}
                {photo.newer_chain ? tr("En nyare version finns. Samma foto ger samma resultat tills du räknar om.") : tr("Det är den senaste versionen.")}
              </p>
              <button type="button" className="tm-knapp" disabled={!photo.newer_chain || !module.may_edit || old || busy} onClick={() => onRecompute?.(photo.job)}>
                {tr("Räkna om med nya versionen")}
              </button>
              <p className="cad-dampad">{tr("Spåren behåller sina nummer. Det kostar inget att räkna om.")}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="cad-kort">
          <h2>{tr("Modulen är inte fotad än")}</h2>
          <p>{tr("Fota modulen ovanifrån så ritar koden spåren och jämför dina mått med fotot.")}</p>
        </div>
      )}
      {module.may_edit && !old ? (
        <PhotoUpload module={module} scale={module.scale} consent={consent} storage={storage} busy={busy} error={error} navigate={navigate} onUpload={onUpload} />
      ) : null}
    </div>
  );
}
