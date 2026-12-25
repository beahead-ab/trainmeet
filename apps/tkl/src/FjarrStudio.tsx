import { tr } from "./i18n";
// Studio › Inställningar › Fjärrstyrning (#36 del b, TKL46, FR10, FR16, FR24, FR29, FR40): the
// owner chooses which of the station's train routes may be requested from afar, by line end, in
// from it and out to it, with the quick choices alla, inga, alla utom ett spår and bara vissa
// spår. Shunting routes are never in the list. The station automats: A3, A2 and A1 for the whole
// station, AN and AU for one entry signal each, and the local release automats, with the default
// one the station switches on after 90 seconds without contact. Who may receive the station:
// neighbours, remote interlockings, or both. The choice is kept with the station's model and goes
// with the next version of the outside, which then has the catalogue and the overview; a station
// at level 0 has none (FR16).
import "./fjarrstation.css";
import { useEffect, useState } from "react";
import { api, Problem, type AutomatKind, type AutomatSpec, type Fjarr, type FjarrStudio as Studio, type ReceiverKind } from "./api";
import { codeFor, grouped, KIND_NAMES, quick, quickOf, routeName, stillThere, tracksOf, type Quick } from "./fjarrstation";

const receiversOptions = (): [ReceiverKind, string][] => [
  ["neighbours", tr("Grannar längs linjen")],
  ["remote", tr("Fjärrställverk")],
];
/** The kept choice as it can be kept again: without the routes a new drawing took away. */
const draftOf = (found: Studio): Fjarr => ({ ...found.settings, routes: stillThere(found.candidates ?? [], found.settings.routes ?? []) });
const NEW_KINDS: AutomatKind[] = ["a3", "a2", "a1", "an", "au"];

export function FjarrStudio({ initial }: { initial?: Studio }) {
  const [studio, setStudio] = useState<Studio | null>(initial ?? null);
  const [draft, setDraft] = useState<Fjarr | null>(initial ? draftOf(initial) : null);
  const [message, setMessage] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initial) return;
    api
      .fjarr()
      .then((found) => {
        setStudio(found);
        setDraft(draftOf(found));
      })
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : tr("TKL svarar inte.")));
  }, [initial]);

  if (!studio || !draft) return <p className="tom">{message || tr("Läser fjärrstyrningen …")}</p>;
  const candidates = studio.candidates ?? [];
  if (studio.level < 1) {
    return (
      <section className="ruta fjarr-studio">
        <h2>{tr("Fjärrstyrning")}</h2>
        <p>{studio.note}</p>
      </section>
    );
  }
  const chosen = new Set(draft.routes ?? []);
  const now = quickOf(candidates, draft.routes ?? []);
  const automats = draft.automats ?? [];
  const receivers = draft.receivers ?? [];
  const tracks = tracksOf(candidates);
  const gone = (studio.settings.routes ?? []).length - stillThere(candidates, studio.settings.routes ?? []).length;
  const changed = !studio.kept || JSON.stringify(draft) !== JSON.stringify(studio.settings);
  const setRoutes = (routes: string[]) => setDraft({ ...draft, routes });
  const toggle = (id: string) => setRoutes(chosen.has(id) ? [...chosen].filter((r) => r !== id) : [...(draft.routes ?? []), id]);
  const pick = (rule: Quick) => setRoutes(quick(candidates, rule));
  const setAutomat = (i: number, change: Partial<AutomatSpec>) => setDraft({ ...draft, automats: automats.map((a, j) => (j === i ? { ...a, ...change } : change.default ? { ...a, default: false } : a)) });
  const save = async () => {
    setBusy(true);
    setMessage("");
    setProblems([]);
    try {
      const kept = await api.saveFjarr(draft);
      setStudio(kept);
      setDraft(draftOf(kept));
      setMessage(tr("Sparat. Fjärrkatalogen följer med nästa version av utsidan, i Studio › Utsidan."));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr("Det gick inte att spara."));
      setProblems(error instanceof Problem ? error.problems : []);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fjarr-studio">
      <div className="fjarr-katalog">
        <section className="ruta">
          <div className="fjarr-katalog-huvud">
            <div>
              <h2>{tr("Fjärrkatalogen")}</h2>
              <p aria-live="polite">
                <b>{chosen.size}</b> {tr("av")} {candidates.length} {tr("tågvägar går att fjärrstyra")}
              </p>
            </div>
            <div className="fjarr-snabbval" role="group" aria-label={tr("Snabbval")}>
              <button type="button" aria-pressed={now?.kind === "all"} onClick={() => pick({ kind: "all" })}>
                {tr("Alla")}
              </button>
              <select aria-label={tr("Alla utom ett spår")} className={now?.kind === "except" ? "valt" : undefined} value={now?.kind === "except" ? now.track : ""} onChange={(e) => e.target.value && pick({ kind: "except", track: e.target.value })}>
                <option value="">{tr("Alla utom …")}</option>
                {tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {tr("Alla utom")} {t.label.charAt(0).toLowerCase() + t.label.slice(1)}
                  </option>
                ))}
              </select>
              <button type="button" aria-pressed={now?.kind === "none"} onClick={() => pick({ kind: "none" })}>
                {tr("Inga")}
              </button>
            </div>
          </div>
          {studio.note ? <p className="liten">{studio.note}</p> : null}
          {gone ? (
            <p className="notis">
              {gone} {gone === 1 ? tr("tågväg i katalogen finns inte i spårplanen längre. Den") : tr("tågvägar i katalogen finns inte i spårplanen längre. De")} {tr("tas bort när du sparar.")}
            </p>
          ) : null}
          {grouped(candidates).map((group) => (
            <div key={group.exit} className="fjarr-utfart">
              {(
                [
                  [tr("In från {0}", group.name), group.into],
                  [tr("Ut mot {0}", group.name), group.out],
                ] as const
              ).map(([title, list]) =>
                list.length ? (
                  <fieldset key={title}>
                    <legend>
                      <span>{title}</span>{" "}
                      <span className="tm-mono">
                        {list.filter((c) => chosen.has(c.id)).length} {tr("av")} {list.length}
                      </span>
                    </legend>
                    {list.map((c) => (
                      <label key={c.id} className="fjarr-vag">
                        <input type="checkbox" checked={chosen.has(c.id)} onChange={() => toggle(c.id)} />
                        <span className="fjarr-vag-namn">{routeName(c)}</span>
                        <span className="tm-mono liten">{[c.start, ...(c.via ?? []), c.end].join(" → ")}</span>
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <div key={title} />
                ),
              )}
            </div>
          ))}
          <p className="fjarr-vaxling">
            <b>{tr("Växlingsvägar")}</b> {tr("är alltid lokala. Behöver någon växla ger den som fjärrstyr ett lokalt område.")}
          </p>
        </section>
        <aside>
          <section className="ruta">
            <h2>{tr("Det katalogen gör")}</h2>
            <p>{tr("Den som fjärrstyr kan bara begära tågvägar ur katalogen. Hubben säger nej till andra utan att fråga stationen.")}</p>
          </section>
          <section className="ruta">
            <h2>{tr("Det katalogen inte gör")}</h2>
            <p>{tr("Den prövar ingenting. Stationens ställverk prövar varje tågväg som om den lagts här: fritt spår, växlarnas läge och fientliga vägar.")}</p>
          </section>
        </aside>
      </div>
      <section className="ruta">
        <h2>{tr("Stationsautomaterna")}</h2>
        <p className="liten">
          {tr("Automaterna sitter i stationens eget ställverk. A3 är automatdrift, A2 en enstaka förbigång och A1 ett enstaka möte; AN och AU automatdrift på ned- och uppspåret, för infartssignalen. Den förvalda kopplar stationen in själv efter 90 sekunder utan kontakt med den som fjärrstyr.")}
        </p>
        <div className="fjarr-tabell">
          <table>
            <thead>
              <tr>
                <th>{tr("Kod")}</th>
                <th>{tr("Slag")}</th>
                <th>{tr("Infartssignal")}</th>
                <th>{tr("Förvald")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {automats.map((a, i) => (
                <tr key={`${a.code}-${i}`}>
                  <td>
                    <input aria-label={tr("Automat {0}, kod", i + 1)} className="tm-mono kort-falt" value={a.code} maxLength={12} onChange={(e) => setAutomat(i, { code: e.target.value.trim() })} />
                  </td>
                  <td>{KIND_NAMES[a.kind]}</td>
                  <td>
                    {a.kind === "an" || a.kind === "au" ? (
                      <select aria-label={tr("Automat {0}, infartssignal", i + 1)} value={a.signals?.[0] ?? ""} onChange={(e) => setAutomat(i, { signals: e.target.value ? [e.target.value] : [] })}>
                        <option value="">–</option>
                        {(studio.entry_signals ?? []).map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    ) : a.kind === "local_release" ? (
                      <span className="liten">{a.function}</span>
                    ) : (
                      <span className="liten">{tr("alla")}</span>
                    )}
                  </td>
                  <td>{a.kind === "local_release" ? null : <input type="radio" name="forvald" aria-label={tr("{0} förvald", a.code)} checked={a.default ?? false} onChange={() => setAutomat(i, { default: true })} />}</td>
                  <td>
                    <button type="button" className="lank" onClick={() => setDraft({ ...draft, automats: automats.filter((_, j) => j !== i) })}>
                      {tr("Ta bort")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="knappar">
          {NEW_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              disabled={kind === "a3" && automats.some((a) => a.kind === "a3")}
              onClick={() => {
                const signals = kind === "an" || kind === "au" ? (studio.entry_signals ?? []).slice(0, 1) : [];
                setDraft({ ...draft, automats: [...automats, { code: codeFor(kind, signals, automats), kind, signals, default: false }] });
              }}
            >
              + {kind.toUpperCase()}
            </button>
          ))}
          <button type="button" className="lank" onClick={() => setDraft({ ...draft, automats: studio.suggested ?? [] })}>
            {tr("Föreslå")}
          </button>
        </div>
      </section>
      <section className="ruta">
        <h2>{tr("Vem som får ta emot stationen")}</h2>
        {receiversOptions().map(([kind, label]) => (
          <label key={kind} className="rad">
            <input
              type="checkbox"
              checked={!receivers.length || receivers.includes(kind)}
              onChange={(e) => {
                const all = receivers.length ? receivers : receiversOptions().map(([k]) => k);
                const next = e.target.checked ? [...all, kind] : all.filter((k) => k !== kind);
                setDraft({ ...draft, receivers: next.length === receiversOptions().length ? [] : [...new Set(next)] });
              }}
            />{" "}
            {label}
          </label>
        ))}
        <p className="liten">{tr("Vilka grannarna är avgörs på träffen, när utfarterna kopplas till sträckorna.")}</p>
      </section>
      {studio.outside?.overview ? (
        <p className="liten">
          {tr("Översikten för fjärrbilden:")} {studio.outside.overview.tracks?.length ?? 0} {tr("spårbitar,")} {studio.outside.overview.links?.length ?? 0} {tr("växlar som streck,")} {studio.outside.overview.signals?.length ?? 0} {tr("huvudsignaler.")}
        </p>
      ) : null}
      {problems.length || studio.problems?.length ? (
        <ul className="fel" role="alert">
          {(problems.length ? problems : (studio.problems ?? [])).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <div className="fot rad">
        <span className="liten">{studio.kept ? tr("Sparat med stationsmodellen.") : tr("Inget sparat än: det här är förslaget, utan fjärrkatalog.")}</span>
        <span className="tm-fyll" />
        <button type="button" className="primar" disabled={busy || !changed} onClick={() => void save()}>
          {tr("Spara")}
        </button>
      </div>
    </div>
  );
}
