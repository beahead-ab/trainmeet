import { language } from "@trainmeet/design";
import { tr } from "./i18n";
// TKL85, TKL86, STV-05. One read-only sample per skin. The station owns
// Manöver in Studio. Saving the appearance changes this browser alone.
import { memo, useEffect, useState } from "react";
import { api, type Interlocking, type Manover, type TrackPlan } from "./api";
import { Panelen } from "./Panelen";
import { Foto } from "./Foto";
import { hasRealForm } from "./foto";
import { drawing, filled, routeEnds } from "./stallverk";
import { text, type Say } from "./texter";
import { ownerChoices, SKIN_NAMES, skinOf, type MenuTheme, type SkinId } from "./skal";
import type { Screens } from "./useScreens";

const skinsOptions = (): [SkinId, string][] => [
  ["59", tr("SJ:s signalställverk modell 59.")],
  ["85", tr("Följer TDOK 2014:0693. Referensställverken öppnas i 85.")],
  ["95", tr("Följer TDOK 2021:0552.")],
  ["manover", tr("Ägarens panel med egna etiketter och val av vad som visas.")],
  ["foto", tr("Räls och landskap från stationens geometri i CAD.")],
];
const themesOptions = (): [MenuTheme, string][] => [["system", tr("Följ datorn")], ["light", tr("Ljust")], ["dark", tr("Mörkt")]];
const say: Say = (key, vars) => text(language(), key, vars);
type Sample = { plan: TrackPlan; state: Interlocking | null; owner: Manover | null };

// Keep the five drawings out of the one-second clock updates. Pass no
// handlers, and remove all controls in the thumbnail from keyboard focus.
const Miniature = memo(function Miniature({ sample, id }: { sample: Sample; id: SkinId }) {
  const panel = sample.plan.panel;
  if (!panel || !sample.state) return <span>{tr("Ingen förhandsbild")}</span>;
  if (id === "foto" && !hasRealForm(panel)) return <span>{tr("Ingen CAD-geometri")}</span>;
  if (id === "manover" && !sample.owner) return <span>{tr("Ingen ägarinställning")}</span>;
  const skin = skinOf(id, sample.owner?.symbols ?? "85");
  const state = filled(sample.state);
  const ends = routeEnds(sample.plan.route_list ?? []);
  const drawn = drawing(panel, state, new Set(), ends, skin.id === "95" ? "95" : "85");
  return id === "foto" ? <Foto panel={panel} state={state} drawn={drawn} skin={skin} say={say} zoom="whole" /> :
    <Panelen sample panel={panel} drawn={drawn} title={sample.plan.summary.name} skin={skin} say={say}
      owner={id === "manover" ? ownerChoices(sample.owner) : null} />;
});

type Changes = { before: string; skin?: SkinId; theme?: MenuTheme };
type Props = { screens: Screens; level: number; onPlan: () => void };

export function Utseende({ screens, level, onPlan }: Props) {
  const [sample, setSample] = useState<Sample | null>(null);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(level > 0);
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<Changes | null>(null);
  const [all, setAll] = useState(false);
  const [result, setResult] = useState("");

  useEffect(() => {
    if (level < 1) return;
    let active = true;
    const request = new AbortController();
    const timer = window.setTimeout(() => request.abort(), 15_000);
    const signal = request.signal;
    setLoading(true);
    setMessage("");
    Promise.all([api.stationModel(signal), api.interlocking(signal).catch(() => null), api.manover(signal).catch(() => null)])
      .then(([plan, state, owner]) => {
        if (!active) return;
        if (!plan?.panel) {
          setSample(null);
          setMessage(tr("Ingen spårplan att visa. Kontrollera stationen i Studio."));
        } else {
          setSample({ plan, state, owner });
          if (!state || !owner) setMessage(tr("Alla förhandsbilder kunde inte hämtas."));
        }
      })
      .catch(() => {
        if (!active) return;
        setSample(null);
        setMessage(tr("Kunde inte hämta stationens spårplan."));
      })
      .finally(() => {
        window.clearTimeout(timer);
        request.abort();
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      window.clearTimeout(timer);
      request.abort();
    };
  }, [level, retry]);

  const current = screens.current;
  const here = screens.get(current).screen;
  const plans = screens.visible.map(w => w.n).filter(n => {
    const view = screens.get(n).screen.view;
    return view === "panel" || view === "all";
  });
  const targets = all ? plans : [current];
  const selected = screens.get(targets[0] ?? current).screen.skin;
  const existing = targets.length && targets.every(n => screens.get(n).screen.skin === selected) ? selected : undefined;
  const skin = draft?.skin ?? existing;
  const theme = draft?.theme ?? here.theme ?? "system";
  const canPhoto = !!sample?.plan.panel && hasRealForm(sample.plan.panel);
  const snapshot = (numbers: number[]) => JSON.stringify([here.theme ?? "system", numbers.map(n => {
    const s = screens.get(n).screen;
    return [n, s.skin, s.view];
  })]);
  const before = snapshot(targets);
  const changed = draft && draft.before !== before;
  const pending = draft && (draft.skin && draft.skin !== existing || theme !== (here.theme ?? "system"));
  const unavailable = draft?.skin && (!sample || (draft.skin === "foto" && !canPhoto));
  function choose(choice: { skin?: SkinId; theme?: MenuTheme }) {
    setDraft({ before, ...draft, ...choice });
    setResult("");
  }
  function scope(next: boolean) {
    if (changed || next === all) return;
    setAll(next);
    if (draft) setDraft({ ...draft, before: snapshot(next ? plans : [current]) });
    setResult("");
  }
  function reset() {
    setDraft(null);
    setResult("");
    if (!plans.length) setAll(false);
  }
  function save() {
    if (!draft || changed || !pending || unavailable || loading) return;
    const failed: number[] = [];
    const setSkin = draft.skin && draft.skin !== existing;
    const setTheme = theme !== (here.theme ?? "system");
    const numbers = new Set(setSkin ? targets : []);
    if (setTheme) numbers.add(current);
    for (const n of numbers) {
      const ok = screens.change(n, { screen: {
        ...(setSkin && targets.includes(n) ? { skin: draft.skin } : {}),
        ...(setTheme && n === current ? { theme } : {}),
      } });
      if (!ok) failed.push(n);
    }
    setDraft(null);
    setResult(failed.length ? tr("Kunde inte spara för skärm ") + failed.join(", ") + "." :
      tr("Sparat för skärm ") + [...numbers].sort().join(", ") + ".");
  }

  return (
    <div className="utseende">
      <header>
        <p className="overrad">{tr("Inställningar · Den här webbläsaren")}</p>
        <h1>{tr("Utseende")}</h1>
        <p>{tr("Samma spår och samma logik i alla skal. Ett skalbyte skickar aldrig några order.")}</p>
      </header>
      <section className="ruta skalruta" aria-labelledby="skaltitel">
        <div className="utseende-rubrik">
          <h2 id="skaltitel">{tr("Skal")}</h2>
          {sample ? (
            <div className="utseende-val" role="group" aria-label={tr("Skärmar för skalet")}>
              <button type="button" aria-pressed={!all} disabled={!!changed} onClick={() => scope(false)}>
                {tr("Skärm")} {current}{plans.includes(current) ? here.view === "all" ? tr(" · Ställverket") : tr(" · Spårplanen") : ""}
              </button>
              <button type="button" aria-pressed={all} disabled={!!changed || !plans.length} onClick={() => scope(true)}>
                {tr("Alla skärmar med spårplan (")}{plans.length})
              </button>
            </div>
          ) : null}
        </div>
        {level < 1 ? <p>{tr("Den här stationen har ingen spårplan. Du kan välja färgtema för menyerna och klareringen.")}</p> : null}
        {loading ? <p role="status">{tr("Hämtar spårplanen …")}</p> : null}
        {message ? <p role="status">{message} <button type="button" onClick={() => setRetry(n => n + 1)}>{tr("Läs om")}</button></p> : null}
        {sample ? (
          <>
            <p>{sample.plan.summary.name} {tr("· Bilderna visar ett utsnitt från när du öppnade sidan. Se aktuellt läge i Ställverket.")}</p>
            {all ? <p>{tr("Skal för öppna skärmar med spårplan på den här stationen. Skärm")} {plans.join(", ")}.</p> :
              !plans.includes(current) ? <p>{tr("Du ser skalet nästa gång den här skärmen visar spårplanen.")}</p> : null}
            <div className="skalprov" role="radiogroup" aria-labelledby="skaltitel">
              {skinsOptions().map(([id, description]) => (
                <div className="skalprov-kort" key={id} data-selected={skin === id}>
                  <div className="skalprov-bild" aria-hidden="true" inert>
                    <Miniature id={id} sample={sample} />
                  </div>
                  <label>
                    <span className="skalprov-val">
                      <input type="radio" name="utseende-skal" value={id} checked={skin === id}
                        disabled={!!changed || (id === "foto" && !canPhoto)} aria-label={SKIN_NAMES[id]}
                        aria-describedby={"skalinfo-" + id} onChange={() => choose({ skin: id })} />
                      <b>{SKIN_NAMES[id]}</b>
                      {skin === id ? <strong aria-hidden="true">{tr("Valt")}</strong> : null}
                    </span>
                    <span className="skalprov-text" id={"skalinfo-" + id}>{description}
                      {id === "foto" && !canPhoto ? <span>{tr("Foto kräver geometri från CAD.")}</span> : null}
                      {id === "manover" && sample.owner ? <span>{tr("Symboler och färger från")} {sample.owner.symbols}.</span> : null}
                    </span>
                  </label>
                  {id === "manover" ? <button type="button" className="lank" disabled={!!pending} onClick={onPlan}>{tr("Öppna Spårplan i Studio")}</button> : null}
                </div>
              ))}
            </div>
          </>
        ) : null}
      </section>
      <section className="ruta fargetema">
        <div>
          <h2 id="tematitel">{tr("Färgtema för menyerna")}</h2>
          <p>{tr("Gäller Studio, Inställningar och nederraden på skärm")} {current}{tr(". Skalen har egna färger.")}</p>
        </div>
        <div className="utseende-val" role="group" aria-labelledby="tematitel">
          {themesOptions().map(([id, name]) => (
            <button type="button" key={id} aria-pressed={theme === id} disabled={!!changed} onClick={() => choose({ theme: id })}>{name}</button>
          ))}
        </div>
      </section>
      <footer>
        <div>
          {changed ? <p role="alert">{tr("Skärmvalen har ändrats i ett annat fönster. Välj Avbryt och granska de nya valen.")}</p> :
            unavailable ? <p role="alert">{tr("Det valda skalet kan inte visas. Välj Avbryt och granska spårplanen.")}</p> :
            <p role="status">{result || (pending ? tr("Ändringarna är inte sparade.") : tr("Utseendet sparas i webbläsaren per skärm."))}</p>}
          {screens.message ? <p role="alert">{screens.message}</p> : null}
        </div>
        <button type="button" onClick={reset}>{tr("Avbryt")}</button>
        <button type="button" className="primar" disabled={!pending || !!changed || !!unavailable || loading} onClick={save}>{tr("Spara")}</button>
      </footer>
    </div>
  );
}
