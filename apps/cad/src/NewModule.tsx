// Ny modul: four ways in (CAD-01): Fota med mobilen with a QR code (#90), Ladda upp ett foto, Från
// en skiss and Bara mått; and a file: TrainMeet, DXF and AnyRail (#91, TKL16).
import { linkClick, type Navigate } from "@trainmeet/design";
import { useEffect, useRef, useState } from "react";
import { api, SCALES, type Scale } from "./api";
import { PhotoDrop } from "./Foto";
import { Icon } from "./Icon";
import { MobileHandoffPanel } from "./Mobilkod";
import { ANYRAIL_PATH, formPath, modulePath, PATHS, SKETCH_PATH, UPLOAD_PATH } from "./routes";
import { t } from "./i18n";

type NewModuleProps = {
  tokens?: number | null;
  navigate?: Navigate;
  scale?: Scale;
  onBalanceChange?: () => void;
  /** The photos dropped on Ladda upp ett foto, on to its page. */
  onPhotos?: (files: File[]) => void;
};

export function NewModulePage({ tokens, navigate, scale = "H0", onBalanceChange, onPhotos }: NewModuleProps) {
  // Photos dropped earlier and left are not taken along the next time.
  useEffect(() => onPhotos?.([]), [onPhotos]);
  return (
    <section className="cad-sida" aria-labelledby="rubrik">
      <nav className="cad-brodsmulor" aria-label={t("Var du är")}>
        <a href={PATHS.library} onClick={linkClick(navigate, PATHS.library)}>
          {t("Moduler")}
        </a>{" "}
        › <span aria-current="page">{t("Ny modul")}</span>
      </nav>
      <div className="cad-rubrikrad">
        <div>
          <h1 id="rubrik">{t("Ny modul")}</h1>
          <p className="cad-ingress">
            {t("Välj hur modulen kommer in. Allt hamnar i samma modulkort och kan kompletteras senare, till exempel med ett foto efter måtten.")}
          </p>
        </div>
        <span className="cad-fyll" />
        {tokens != null ? <span className="cad-pill">{t("◎ {tokens} tokens kvar", { tokens })}</span> : null}
      </div>
      <div className="cad-vagar">
        <article className="cad-kort cad-vag-aktiv" id="fota-med-mobilen">
          <h2 className="cad-vagrubrik">
            <span className="cad-vagikon">
              <Icon name="kamera" />
            </span>
            {t("Fota med mobilen")}
          </h2>
          <p>{t("Mät längd, bredd och gavlar vid modulen och ta en bild rakt ovanifrån. AI:n ritar spåren och jämför med dina mått.")}</p>
          <p className="cad-taggar">
            <span className="cad-tagg bla">{t("Rekommenderas")}</span> <span className="cad-tagg">12 tokens</span>{" "}
            <span className="cad-tagg">{t("ca 10 min vid modulen")}</span>
          </p>
          <p className="cad-dampad">{t("Skanna QR-koden med mobilen. Mobilen hjälper dig att fota rakt, skarpt och i jämnt ljus, och tar bilden själv.")}</p>
          <MobileHandoffPanel navigate={navigate} onBalanceChange={onBalanceChange} />
        </article>
        <article className="cad-kort" id="ladda-upp-foto">
          <h2 className="cad-vagrubrik">
            <span className="cad-vagikon">
              <Icon name="upp" />
            </span>
            {t("Ladda upp ett foto")}
          </h2>
          <p>{t("Har du redan en bild rakt ovanifrån? Dra in den, eller 2–4 bilder av en lång modul, och fyll i bredden. Längden kan räknas fram ur fotot.")}</p>
          <p className="cad-taggar">
            <span className="cad-tagg">{t("12 tokens per mätbild")}</span> <span className="cad-tagg gron">{t("Utan AI gratis")}</span> <span className="cad-tagg">JPG, PNG</span>
          </p>
          <PhotoDrop
            label={t("Välj foto att ladda upp")}
            onFiles={(files) => {
              onPhotos?.(files);
              navigate?.(UPLOAD_PATH);
            }}
          />
          <p>
            <a href={UPLOAD_PATH} onClick={linkClick(navigate, UPLOAD_PATH)}>
              {t("Fyll i måtten först")}
            </a>
          </p>
        </article>
        <article className="cad-kort" id="fran-skiss">
          <h2 className="cad-vagrubrik">
            <span className="cad-vagikon">
              <Icon name="skiss" />
            </span>
            {t("Från en skiss")}
          </h2>
          <p>{t("En handritad spårplan med modulramarna utritade. Skalan tas från modulens längd. Måtten blir ungefärliga tills du fotar.")}</p>
          <p className="cad-taggar">
            <span className="cad-tagg">{t("12 tokens per skiss")}</span> <span className="cad-tagg gron">{t("Utan AI gratis")}</span>{" "}
            <span className="cad-tagg gul">± 20 mm</span>
          </p>
          <div className="cad-knapprad">
            <a className="tm-knapp" href={SKETCH_PATH} onClick={linkClick(navigate, SKETCH_PATH)}>
              {t("Ladda upp skiss")}
            </a>
          </div>
        </article>
        <article className="cad-kort" id="bara-matt">
          <h2 className="cad-vagrubrik">
            <span className="cad-vagikon">
              <Icon name="matt" />
            </span>
            {t("Bara mått")}
          </h2>
          <p>
            {t("Längd, bredd och gavlar räcker för att modulen ska passa i en anläggning. Spåren mellan gavlarna ritas ur måtten när gavlarna är lika, annars när du fotar.")}
          </p>
          <p className="cad-taggar">
            <span className="cad-tagg gron">{t("Gratis")}</span>
          </p>
          <div className="cad-knapprad">
            <a className="tm-knapp" href={formPath("straight")} onClick={linkClick(navigate, formPath("straight"))}>
              {t("Rak modul")}
            </a>
            <a className="tm-knapp" href={formPath("curve")} onClick={linkClick(navigate, formPath("curve"))}>
              {t("Kurvmodul")}
            </a>
            <a className="tm-knapp" href={formPath("trapezoid")} onClick={linkClick(navigate, formPath("trapezoid"))}>
              {t("Trapets")}
            </a>
          </div>
        </article>
      </div>
      <ModuleFiles scale={scale} navigate={navigate} />
    </section>
  );
}

function ModuleFiles({ scale, navigate }: { scale: Scale; navigate?: Navigate }) {
  const [picked, setPicked] = useState<{ file: File; dxf: boolean } | null>(null);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState(scale);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const active = useRef(false);
  const json = useRef<HTMLInputElement>(null);
  const dxf = useRef<HTMLInputElement>(null);
  const review = useRef<HTMLDivElement>(null);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => { if (picked) review.current?.focus(); }, [picked]);

  function choose(input: HTMLInputElement, drawing: boolean) {
    const file = input.files?.[0];
    input.value = "";
    if (!file || sending.current) return;
    setError("");
    setPicked(null);
    if (!file.size || file.size > 4 * 1024 * 1024) {
      setError(t("Välj en fil med innehåll, högst 4 MB."));
      return;
    }
    setName(file.name.replace(/\.dxf$/i, "").slice(0, 80));
    setChosen(scale);
    setPicked({ file, dxf: drawing });
  }

  async function create() {
    if (!picked || sending.current || (picked.dxf && !name.trim())) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const made = await api.importFile(picked.file, picked.dxf ? { name: name.trim(), scale: chosen } : undefined);
      if (!active.current) return;
      const path = modulePath(made.id, "ritning");
      if (navigate) navigate(path);
      else window.location.assign(path);
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : t("Det gick inte att läsa filen."));
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <div className="cad-kort cad-filrad">
      <h2 className="cad-overrubrik">{t("Har du redan en fil?")}</h2>
      <div className="cad-knapprad">
        <input hidden type="file" ref={json} accept=".json" onChange={(e) => choose(e.currentTarget, false)} />
        <input hidden type="file" ref={dxf} accept=".dxf" onChange={(e) => choose(e.currentTarget, true)} />
        <button type="button" className="tm-knapp" disabled={busy} onClick={() => json.current?.click()}>{t("TrainMeet-modul från Exportera")}</button>
        <button type="button" className="tm-knapp" disabled={busy} onClick={() => dxf.current?.click()}>{t("DXF-ritning")}</button>
        <a className="tm-knapp" href={ANYRAIL_PATH} onClick={linkClick(navigate, ANYRAIL_PATH)}>AnyRail</a>
      </div>
      {picked ? (
        <div className="cad-formular" tabIndex={-1} ref={review} aria-busy={busy}>
          <strong><bdi>{picked.file.name}</bdi></strong>
          {picked.dxf && (
            <div className="cad-rad">
              <label className="cad-falt">{t("Modulnamn")}
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required disabled={busy} />
              </label>
              <label className="cad-falt">{t("Modellskala")}
                <select value={chosen} onChange={(e) => setChosen(e.target.value as Scale)} disabled={busy}>
                  {SCALES.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
            </div>
          )}
          <p>{t("Du får en ny modul i ditt eget bibliotek. Version 1 är ett privat utkast. Granska ritningen och gavlarna innan du godkänner. Importen är gratis.")}</p>
          {picked.dxf && <p className="cad-dampad">{t("CAD läser modulram och spårmitt i millimeter. Kontrollera växlarna. Modellskalan ändrar inte måtten.")}</p>}
          <div className="cad-knapprad">
            <button type="button" className="tm-knapp primar" onClick={create} disabled={busy || (picked.dxf && !name.trim())}>
              {busy ? t("Läser filen …") : t("Skapa privat utkast")}
            </button>
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => { setPicked(null); setError(""); }}>{t("Avbryt")}</button>
          </div>
        </div>
      ) : (
        <p className="cad-dampad">
          {t("Välj en TrainMeet-modul (.tm-modul.json) eller en DXF i millimeter med ram på MODUL och spårmitt på SPARMITT. Högst 4 MB. Med AnyRail kan du skapa flera moduler och en anläggning. Filen stannar i CAD.")}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
