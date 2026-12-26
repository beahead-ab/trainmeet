// Studio › Dela stationen, Lokal frigivning (TKL44, TKL103, STV-51): the chosen release beside
// the panel, its name and note, and what happens while it is on: the switches that go to the
// buttons on the modules, the switches locked away from the area and the signals that show
// shunting. TKL suggests all three from the area. The panel and the area picker are the parts'
// own (DelaStationen.tsx).
import { missingFrom, onLever, takeSuggestion, type Release, type ReleaseFound } from "./frigivning";
import type { Marked } from "./dela";
import { t } from "./i18n";

type Edit = (change: (release: Release) => Release) => void;

export function FrigivningForm({ release, area, onRelease, onRemove }: { release: Release; area: number; onRelease: (release: Release) => void; onRemove: () => void }) {
  return (
    <section className="ruta dela-del" aria-label={t("Lokal frigivning")}>
      <label>
        {t("Namn")}
        <input aria-label={t("Den lokala frigivningens namn")} value={release.name} onChange={(e) => onRelease({ ...release, name: e.target.value })} />
      </label>
      <p className="dela-storlek"><strong>{t("Område")}</strong> {t("· {v} · {n} lokala växlar", { v: area === 1 ? t("1 spårbit") : t("{area} spårbitar", { area }), n: (release.switches ?? []).length })}</p>
      <p className="liten">{t("Tågklareraren slår på den under Panelens knappar. Då går inga vägar genom området, och de som växlar lägger växlarna på modulerna.")}</p>
      <label>
        {t("Anteckning")}
        <textarea aria-label={t("Anteckning om den lokala frigivningen")} rows={3} value={release.note ?? ""} onChange={(e) => onRelease({ ...release, note: e.target.value || null })} />
      </label>
      <button type="button" className="lank" onClick={onRemove}>
        {t("Ta bort den lokala frigivningen")}
      </button>
    </section>
  );
}

const shown = (names: string[] | null | undefined, none: string) => (names?.length ? <span className="tm-mono">{names.join(", ")}</span> : <span className="liten">{none}</span>);

export function FrigivningListor({ release, found, marked, onEdit, onMark }: { release: Release; found: ReleaseFound | null; marked: Marked; onEdit: Edit; onMark: (item: Marked) => void }) {
  const missing = missingFrom(release, found);
  const locked = Object.entries(release.locked ?? {});
  return (
    <>
      {missing.any ? (
        <section className="ruta dela-forslag" aria-label={t("Förslag")}>
          <h2>{t("TKL föreslår ur området")}</h2>
          <ul>
            {missing.switches.length ? <li>{t("lokala växlar:")} <span className="tm-mono">{missing.switches.join(", ")}</span></li> : null}
            {Object.keys(missing.locked).length ? <li>{t("låsta växlar:")} <span className="tm-mono">{Object.entries(missing.locked).map(([key, side]) => `${key} ${side === "-" ? "−" : side}`).join(", ")}</span></li> : null}
            {missing.signals.length ? <li>{t("signaler:")} <span className="tm-mono">{missing.signals.join(", ")}</span></li> : null}
          </ul>
          <button type="button" onClick={() => onEdit((r) => takeSuggestion(r, found))}>{t("Ta med förslaget")}</button>
        </section>
      ) : null}
      <section className="ruta" aria-label={t("Lokala växlar")}>
        <h2>{t("Lokala växlar")}</h2>
        <p>{shown(release.switches, t("Inga. Välj dem på panelen med Lokala växlar."))}</p>
      </section>
      <section className="ruta" aria-label={t("Skyddsväxlar")}>
        <h2>{t("Skyddsväxlar")}</h2>
        {locked.length ? (
          <table className="dela-grans">
            <thead>
              <tr>
                <th>{t("Växel")}</th>
                <th>{t("Låst i")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {locked.map(([key, side]) => {
                const numbers = onLever(key, found);
                const mark = { kind: "switch" as const, id: numbers[0] ?? key };
                return (
                  <tr key={key} data-lock={key} className={marked?.kind === "switch" && (marked.id === key || numbers.includes(marked.id)) ? "dela-markerad" : undefined} onFocus={() => onMark(mark)}>
                    <td data-rubrik={t("Växel")} className="tm-mono">
                      <button type="button" className="dela-hitta" aria-label={t("Visa växel {switch} på panelen", { switch: key })} onClick={() => onMark(mark)}>{key}</button>
                    </td>
                    <td data-rubrik={t("Låst i")}>
                      <select aria-label={t("Läge för {switch} medan området är frigivet", { switch: key })} value={side} onChange={(e) => onEdit((r) => ({ ...r, locked: { ...r.locked, [key]: e.target.value as "+" | "-" } }))}>
                        <option value="+">{t("+ rakt")}</option>
                        <option value="-">{t("− avvikande")}</option>
                      </select>
                    </td>
                    <td>
                      <button type="button" className="lank" aria-label={t("Ta bort skyddsväxel {switch}", { switch: key })}
                        onClick={() => onEdit((r) => ({ ...r, locked: Object.fromEntries(Object.entries(r.locked ?? {}).filter(([k]) => k !== key)) }))}>
                        {t("Ta bort")}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="liten">{t("Inga växlar låses medan området är frigivet.")}</p>
        )}
      </section>
      <section className="ruta" aria-label={t("Signaler som visar växling")}>
        <h2>{t("Signaler som visar växling")}</h2>
        <p>{shown(release.signals, t("Inga. Välj dem på panelen med Signaler."))}</p>
      </section>
    </>
  );
}
