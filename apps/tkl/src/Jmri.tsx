// JMRI is a drawing only (TKL41). The file stays in this window between
// the read and the owner's explicit choice. It is never sent to CAD.
import { useRef, useState } from "react";
import { api, type JmriPanel } from "./api";
import { t } from "./i18n";

const byName = new Intl.Collator("sv", { numeric: true });
const list = (items: string[]) => [...items].sort(byName.compare).join(", ");

export function PanelSummary({ panel }: { panel: JmriPanel }) {
  if (panel.problem) return <p role="alert" className="fel">{panel.problem}</p>;
  return (
    <div className="jmri-resultat">
      <dl>
        <div><dt>{t("Spårbitar")}</dt><dd>{panel.pieces}</dd></div>
        <div><dt>{t("Växlar och korsningar")}</dt><dd>{panel.switches}</dd></div>
        <div><dt>{t("Signaler")}</dt><dd>{panel.signals}</dd></div>
      </dl>
      {panel.tracks.length ? <p><strong>{t("Stationsspår")}</strong> {list(panel.tracks)}</p> : null}
      {panel.exits.length ? <p><strong>{t("Utfarter")}</strong> {list(panel.exits)}</p> : null}
      {panel.manual?.length ? <p>{t("Granska {v} {list}. Förslaget är att lägga om {v2} för hand.", { v: panel.manual.length === 1 ? t("den interna växeln") : t("de interna växlarna"), list: list(panel.manual), v2: panel.manual.length === 1 ? t("den") : t("dem") })}</p> : null}
      {panel.notes?.map((text, i) => <p key={i}>{text}</p>)}
    </div>
  );
}

type Read = { file: File; panels: JmriPanel[] };
type Props = {
  draft: boolean;
  onClose: () => void;
  onProposal: (file: File, panel: string, group: boolean) => Promise<void>;
};

export function Jmri({ draft, onClose, onProposal }: Props) {
  const [read, setRead] = useState<Read>();
  const [filename, setFilename] = useState("");
  const [index, setIndex] = useState(0);
  const [group, setGroup] = useState(false);
  const [message, setMessage] = useState("");
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const ticket = useRef(0);
  const panel = read?.panels[index];
  const levers = Object.entries(panel?.levers ?? {});

  const choose = async (file?: File) => {
    const current = ++ticket.current;
    setFilename(file?.name ?? "");
    setMessage("");
    setReading(!!file);
    setRead(undefined);
    setIndex(0);
    setGroup(false);
    if (!file) return;
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error(t("Välj en JMRI-fil på högst 16 MB."));
      const { panels } = await api.jmriPanels(file);
      if (current === ticket.current) setRead({ file, panels });
    } catch (error) {
      if (current === ticket.current) setMessage(error instanceof Error ? error.message : t("Filen gick inte att läsa."));
    } finally {
      if (current === ticket.current) setReading(false);
    }
  };

  const make = async () => {
    if (!read || !panel || panel.problem || saving) return;
    setSaving(true);
    setMessage("");
    try {
      await onProposal(read.file, panel.key, group);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("TKL kunde inte göra ett förslag."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="jmri ruta" aria-label={t("JMRI-underlag")}>
      <div className="rad">
        <h2>{t("Spårplan från JMRI")}</h2>
        <span className="tm-fyll" />
        <button type="button" className="lank" onClick={onClose} disabled={saving}>{t("Tillbaka till Rita")}</button>
      </div>
      <p>{t("Välj en XML-fil från Layout Editor eller en zip med en sådan fil. TKL läser spårplanen här och sparar inte filen. Högst 16 MB även uppackad.")}</p>
      <p className="liten">{t("Styrlogik, skript och adresser följer inte med. Kontrollera spår, signaler och växlar i Rita. Koppla in gör du separat.")}</p>
      <div className="jmri-val">
        <label>{t("JMRI-fil")}
          <span className="jmri-fil">
            <input aria-label={t("JMRI-fil")} type="file" accept=".xml,.zip" disabled={saving}
              onChange={event => void choose(event.currentTarget.files?.[0])} />
            <span aria-hidden="true">{filename ? t("Byt fil") : t("Välj fil")}</span>
            <span aria-hidden="true">{filename || t("Ingen fil vald")}</span>
          </span>
        </label>
        {read ? (
          <label>Panel
            <select disabled={saving} value={index} onChange={event => {
              setIndex(Number(event.currentTarget.value));
              setGroup(false);
              setMessage("");
            }}>
              {read.panels.map((p, i) => <option key={p.key} value={i}>{i + 1} · {p.name}</option>)}
            </select>
          </label>
        ) : null}
      </div>
      {message ? <p role="alert" className="fel">{message}</p> : null}
      {reading || saving ? <p role="status">{reading ? t("Läser panelerna …") : t("Lägger ut spåren …")}</p> : null}
      <div aria-live="polite">
        {panel ? <PanelSummary panel={panel} /> : null}
      </div>
      {panel && !panel.problem ? (
        <>
          {levers.length ? (
            <div className="jmri-spakar">
              <strong>{t("Förslag utifrån växelnamnen")}</strong>
              {levers.map(([id, parts]) => <p key={id}>{t("Spak {id} · {v}", { id, v: parts.join(", ") })}</p>)}
              <label>
                <input type="checkbox" checked={group} onChange={event => setGroup(event.currentTarget.checked)} disabled={saving} />
                {t("Lägg ihop växlarna på varje föreslagen spak. Alla följs åt i samma läge.")}
              </label>
            </div>
          ) : null}
          <p>{t("{v} Stationen i Ställverket ändras först när du har granskat och använt ritningen.", { v: draft ? t("Förslaget ersätter det sparade utkastet.") : t("Förslaget sparas som ett utkast.") })}</p>
          <button type="button" className="primar" disabled={saving} onClick={() => void make()}>
            {draft ? t("Ersätt utkastet med förslaget") : t("Gör förslaget i Rita")}
          </button>
        </>
      ) : null}
    </section>
  );
}
