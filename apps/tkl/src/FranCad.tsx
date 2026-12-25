import { tr } from "./i18n";
// Studio › Rita › Från CAD (#89 del d2, STUDIO-01, STUDIO-03, CAD-15, CAD-20): the person's
// assemblies and approved modules in TrainMeet CAD, the one the station comes from, and Gör
// förslaget: Rita's draft from the track graph, everything new or moved yellow until the owner
// confirms it, with the difference against what the station had. CAD never makes a station; the
// owner confirms here, and TKL then tells CAD which station uses it. The modules' measuring
// images for Foto come with the proposal (#89 del d4); how many the station keeps is said here.
import { useCallback, useEffect, useState } from "react";
import { api, Problem, type CadDiff, type CadSource, type FromCad } from "./api";

const KIND: Record<string, string> = { get assembly() { return tr("Anläggning"); }, get module() { return tr("Modul"); } };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type FromCadProps = {
  fromCad: FromCad | null;
  busy: boolean;
  message: string;
  problems: string[];
  onPropose: (source: CadSource) => void;
  onClose: () => void;
};

/** The panel as it looks: grey with the reason, or the list with the link and the button. */
export function FromCadView({ fromCad, busy, message, problems, onPropose, onClose }: FromCadProps) {
  const link = fromCad?.link ?? null;
  const pending = fromCad?.pending ?? null;
  return (
    <section className="ruta ladda-upp fran-cad" aria-label={tr("Från CAD")}>
      <div className="rad">
        <h2>{tr("Från CAD")}</h2>
        <span className="tm-fyll" />
        <button type="button" className="lank" disabled={busy} onClick={onClose}>
          {tr("Tillbaka till Rita")}
        </button>
      </div>
      <p className="liten">
        {tr("Välj en anläggning eller en godkänd modul ur TrainMeet CAD. Studio gör förslaget ur spårgrafen; signaler, spårledningar och vägar lägger du till här. Allt är gult tills du bekräftar det. CAD skapar aldrig en station.")}
      </p>
      {!fromCad ? <p className="liten">{tr("Hämtar dina anläggningar …")}</p> : null}
      {fromCad && !fromCad.available ? <p className="liten ladda-gra">{fromCad.reason}</p> : null}
      {link ? (
        <p className="fran-cad-lank">
          {tr("Stationen kommer från")} <strong>{link.name}</strong>, version {link.revision}. {link.registered ? tr("CAD visar stationen under Används i.") : tr("CAD vet inte om det än; Studio säger till nästa gång CAD svarar.")}
        </p>
      ) : null}
      {link && ((link.images ?? []).length || (link.missing ?? []).length) ? (
        <p className="liten" title={(link.missing ?? []).join("\n") || undefined}>
          {tr("Mätbilder för Foto:")} {(link.images ?? []).length} {tr("av")} {(link.images ?? []).length + (link.missing ?? []).length} {tr("moduler, kvar med stationen. Slå på Mätbilden under i Foto i Ställverket.")}
        </p>
      ) : null}
      {pending ? (
        <p className="fran-cad-lank gul-rad">
          {tr("Utkastet i Rita kommer från")} <strong>{pending.name}</strong>, version {pending.revision}{tr(". Bekräfta och använd ritningen för att koppla stationen.")}
        </p>
      ) : null}
      {message ? (
        <div className="fel" role="alert">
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
      {fromCad?.available ? (
        fromCad.sources?.length ? (
          <ul className="fran-cad-lista">
            {(fromCad.sources ?? []).map((source) => {
              const linked = source.id === link?.id || source.id === pending?.id;
              return (
                <li key={`${source.kind}-${source.id}`} data-kalla={source.id} className={source.ready ? "" : "ej-klar"}>
                  <div>
                    <strong>{source.name}</strong>{" "}
                    <span className="liten">
                      {KIND[source.kind] ?? source.kind} · {source.scale} · version {source.revision} · {count((source.modules ?? []).length, tr("modul"), tr("moduler"))}
                      {source.owner ? ` · ${source.owner}` : ""}
                    </span>
                    {(source.stations ?? []).length ? <div className="liten">{tr("Används i:")} {(source.stations ?? []).map((s) => s.name).join(", ")}</div> : null}
                    {!source.ready ? (
                      <ul className="liten fran-cad-problem">
                        {(source.problems ?? []).map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <button type="button" className={linked ? "" : "primar"} disabled={busy || !source.ready} onClick={() => onPropose(source)}>
                    {linked ? tr("Läs in igen") : tr("Gör förslaget i Rita")}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="liten">{tr("Du har inga anläggningar eller godkända moduler i TrainMeet CAD än. Sätt ihop dem under Anläggningar i CAD.")}</p>
        )
      ) : null}
    </section>
  );
}

/** Skillnaden: what an import from CAD changed, by CAD's ids, and what of the owner's stayed. */
export function DiffView({ diff, onClose }: { diff: CadDiff; onClose?: () => void }) {
  const added = diff.added ?? [];
  const removed = diff.removed ?? [];
  const moved = diff.moved ?? [];
  const kept = diff.kept ?? [];
  const lost = diff.lost ?? [];
  return (
    <section className="ruta fran-cad-skillnad" aria-label={tr("Skillnaden mot CAD")}>
      <div className="rad">
        <h2>{diff.first ? tr("Förslaget ur TrainMeet CAD") : tr("Skillnaden mot förra gången")}</h2>
        <span className="tm-fyll" />
        {onClose ? (
          <button type="button" className="lank" onClick={onClose}>
            {tr("Stäng")}
          </button>
        ) : null}
      </div>
      {diff.first ? (
        <p className="liten">
          {count(added.length, tr("spårbit"), tr("spårbitar"))} {tr("ur CAD")}{diff.replaced ? tr(", i stället för stationens egen ritning när du använder den") : ""}.
        </p>
      ) : (
        <p>
          <span className="chip" data-skillnad="nytt">
            {tr("Nytt")} {added.length}
          </span>{" "}
          <span className="chip" data-skillnad="borta">
            {tr("Borta")} {removed.length}
          </span>{" "}
          <span className="chip" data-skillnad="flyttat">
            {tr("Flyttat")} {moved.length}
          </span>
        </p>
      )}
      {!diff.first ? (
        <>
          {[
            [tr("Nytt, gult"), added],
            [tr("Borta"), removed],
            [tr("Flyttat, gult igen"), moved],
          ].map(([title, list]) =>
            (list as typeof added).length ? (
              <div key={title as string}>
                <h3>{title as string}</h3>
                <ul className="liten">
                  {(list as typeof added).map((p) => (
                    <li key={p.id}>{p.text}</li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {kept.length ? <p className="ok">{tr("Kvar av det du har lagt till:")} {kept.join(", ")}.</p> : null}
          {lost.length ? (
            <div className="liten">
              <p>{tr("Granska det som tappat sin koppling i Rita.")}</p>
              <ul>
                {lost.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {!diff.panel ? <p className="liten">{tr("Motorn lägger ut panelen på nytt; rita om den om du vill.")}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/** The panel with TKL behind it: the list from CAD, and the proposal handed to Rita. */
export function FranCad({ onProposal, onClose }: {
  onProposal: (source: CadSource) => Promise<void>;
  onClose: () => void;
}) {
  const [fromCad, setFromCad] = useState<FromCad | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [problems, setProblems] = useState<string[]>([]);

  const act = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    setProblems([]);
    try {
      await work();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr("Det gick inte."));
      setProblems(error instanceof Problem ? error.problems : []);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void act(async () => setFromCad(await api.fromCad()));
  }, [act]);

  return (
    <FromCadView
      fromCad={fromCad}
      busy={busy}
      message={message}
      problems={problems}
      onPropose={(source) => void act(() => onProposal(source))}
      onClose={onClose}
    />
  );
}
