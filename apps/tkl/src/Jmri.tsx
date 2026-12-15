// JMRI is a drawing only (TKL41). The file stays in this window between
// the read and the owner's explicit choice. It is never sent to CAD.
import { useRef, useState } from "react";
import { api, type JmriPanel } from "./api";

const byName = new Intl.Collator("sv", { numeric: true });
const list = (items: string[]) => [...items].sort(byName.compare).join(", ");

export function PanelSummary({ panel }: { panel: JmriPanel }) {
  if (panel.problem) return <p role="alert" className="fel">{panel.problem}</p>;
  return (
    <div className="jmri-resultat">
      <dl>
        <div><dt>Spårbitar</dt><dd>{panel.pieces}</dd></div>
        <div><dt>Växlar och korsningar</dt><dd>{panel.switches}</dd></div>
        <div><dt>Signaler</dt><dd>{panel.signals}</dd></div>
      </dl>
      {panel.tracks.length ? <p><strong>Stationsspår</strong> {list(panel.tracks)}</p> : null}
      {panel.exits.length ? <p><strong>Utfarter</strong> {list(panel.exits)}</p> : null}
      {panel.manual?.length ? <p>Granska {panel.manual.length === 1 ? "den interna växeln" : "de interna växlarna"} {list(panel.manual)}. Förslaget är att lägga om {panel.manual.length === 1 ? "den" : "dem"} för hand.</p> : null}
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
      if (file.size > 16 * 1024 * 1024) throw new Error("Välj en JMRI-fil på högst 16 MB.");
      const { panels } = await api.jmriPanels(file);
      if (current === ticket.current) setRead({ file, panels });
    } catch (error) {
      if (current === ticket.current) setMessage(error instanceof Error ? error.message : "Filen gick inte att läsa.");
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
      setMessage(error instanceof Error ? error.message : "TKL kunde inte göra ett förslag.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="jmri ruta" aria-label="JMRI-underlag">
      <div className="rad">
        <h2>Spårplan från JMRI</h2>
        <span className="tm-fyll" />
        <button type="button" className="lank" onClick={onClose} disabled={saving}>Tillbaka till Rita</button>
      </div>
      <p>Välj en XML-fil från Layout Editor eller en zip med en sådan fil. TKL läser spårplanen här och sparar inte filen. Högst 16 MB även uppackad.</p>
      <p className="liten">Styrlogik, skript och adresser följer inte med. Kontrollera spår, signaler och växlar i Rita. Koppla in gör du separat.</p>
      <div className="jmri-val">
        <label>JMRI-fil
          <span className="jmri-fil">
            <input aria-label="JMRI-fil" type="file" accept=".xml,.zip" disabled={saving}
              onChange={event => void choose(event.currentTarget.files?.[0])} />
            <span aria-hidden="true">{filename ? "Byt fil" : "Välj fil"}</span>
            <span aria-hidden="true">{filename || "Ingen fil vald"}</span>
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
      {reading || saving ? <p role="status">{reading ? "Läser panelerna …" : "Lägger ut spåren …"}</p> : null}
      <div aria-live="polite">
        {panel ? <PanelSummary panel={panel} /> : null}
      </div>
      {panel && !panel.problem ? (
        <>
          {levers.length ? (
            <div className="jmri-spakar">
              <strong>Förslag utifrån växelnamnen</strong>
              {levers.map(([id, parts]) => <p key={id}>Spak {id} · {parts.join(", ")}</p>)}
              <label>
                <input type="checkbox" checked={group} onChange={event => setGroup(event.currentTarget.checked)} disabled={saving} />
                Lägg ihop växlarna på varje föreslagen spak. Alla följs åt i samma läge.
              </label>
            </div>
          ) : null}
          <p>{draft ? "Förslaget ersätter det sparade utkastet." : "Förslaget sparas som ett utkast."} Stationen i Ställverket ändras först när du har granskat och använt ritningen.</p>
          <button type="button" className="primar" disabled={saving} onClick={() => void make()}>
            {draft ? "Ersätt utkastet med förslaget" : "Gör förslaget i Rita"}
          </button>
        </>
      ) : null}
    </section>
  );
}
