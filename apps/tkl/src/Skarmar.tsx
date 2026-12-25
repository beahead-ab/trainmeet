import { tr } from "./i18n";
// Inställningar › Skärmar och ljud, TKLAPP 09. The preview draws the actual
// plan, without live signalling. The clock comes from the approved place.
import { useEffect, useState } from "react";
import { api, type Panel, type View } from "./api";
import { hasRealForm } from "./foto";
import { SOUND_NAMES, type Sounds } from "./ljud";
import { PROPORTION, SCREEN_NUMBERS, SKIN_NAMES, SKIN_ORDER, skinOf, type Screen, type ScreenView, type SkinId } from "./skal";
import { points, viewBox } from "./sparplan";
import type { Screens } from "./useScreens";

const viewsOptions = (): [ScreenView, string][] => [
  ["all", tr("Ställverket")], ["panel", tr("Spårplanen")], ["row", tr("Tåg · Klarering · Händelser")], ["clock", tr("Klocka")],
];

function Preview({ panel, screen, clock }: { panel: Panel | null; screen: Screen; clock?: string }) {
  if (screen.view === "clock") return <strong className="skarm-tid tm-mono">{clock ?? "– – : – –"}</strong>;
  const drawing = panel && screen.view !== "row";
  const photo = screen.skin === "foto";
  const soft = photo && !!panel && hasRealForm(panel);
  const box = drawing ? viewBox(panel, soft ? "soft" : "schematic", null) : null;
  const skin = skinOf(screen.skin);
  return (
    <>
      {box && panel ? (
        <div className="skarm-plan" style={{ height: screen.view === "panel" ? "100%" : screen.proportion + "%" }}>
          {photo && !soft ? <span>{tr("Foto saknar geometri")}</span> : (
            <svg viewBox={[box.x, box.y, box.width, box.height].join(" ")} fill="none" stroke={skin.tracks.free}>
              {panel.lines.map(line => (
                <polyline key={line.piece} vectorEffect="non-scaling-stroke" strokeWidth="1.6"
                  points={soft ? points(line.real ?? []) : points(line.cells, panel.cell)} />
              ))}
            </svg>
          )}
        </div>
      ) : null}
      {screen.view !== "panel" ? <div className="skarm-rad"><span /><span /><span /></div> : null}
    </>
  );
}

type DisplayProps = {
  screens: Screens;
  panel: Panel | null;
  clock?: string;
};

function Card({ screens, number, width, height, panel, clock }: DisplayProps & {
  number: number; width: number; height: number;
}) {
  const { screen, sounds } = screens.get(number);
  const current = number === screens.current;
  const kind = !panel && screen.view !== "clock" ? "row" : screen.view;
  const plan = kind === "panel" || kind === "all";
  const photoReady = !!panel && hasRealForm(panel);
  const change = (patch: Partial<Screen>) => screens.change(number, { screen: patch });
  return (
    <section className="skarmkort" aria-labelledby={"skarm-" + number}>
      <div className="skarm-miniatyr" aria-hidden="true">
        <span className="skarm-matt tm-mono">{width} × {height}</span>
        <span className="skarm-siffra tm-mono">{number}</span>
        <Preview screen={{ ...screen, view: kind }} panel={panel} clock={clock} />
      </div>
      <h2 id={"skarm-" + number}>{tr("Skärm")} {number} {current ? <span>{tr("· det här fönstret")}</span> : null}</h2>
      <label>{tr("Visar")}
        <select value={kind} onChange={event => change({ view: event.target.value as ScreenView })}>
          {viewsOptions().map(([id, label]) => (
            <option key={id} value={id} disabled={!panel && (id === "panel" || id === "all")}>{label}</option>
          ))}
        </select>
      </label>
      <div className="skarm-par">
        <label>{tr("Skal")}
          <select value={plan ? screen.skin : ""} disabled={!plan}
            onChange={event => change({ skin: event.target.value as SkinId })}>
            {!plan ? <option value="">{tr("Ingen spårplan")}</option> : null}
            {SKIN_ORDER.map(id => (
              <option key={id} value={id} disabled={id === "foto" && !photoReady}>
                {id === "foto" && !photoReady ? tr("Foto · kräver geometri från CAD") : SKIN_NAMES[id]}
              </option>
            ))}
          </select>
        </label>
        <label>{tr("Proportion")}
          {kind === "all" ? (
            <span className="skarm-reglage">
              <input type="range" min={PROPORTION.min} max={PROPORTION.max} step={2} value={screen.proportion}
                aria-label={tr("Proportion")} aria-valuetext={screen.proportion + tr(" procent")}
                onChange={event => change({ proportion: Number(event.target.value) })} />
              <span className="tm-mono">{screen.proportion} %</span>
            </span>
          ) : <span className="skarm-reglage">–</span>}
        </label>
      </div>
      <p className="skarm-hjalp">{kind === "clock"
        ? clock ? tr("Tiden kommer från Hubben.") : tr("Klockan väntar på tid från Hubben.")
        : plan && screen.skin === "foto" && !photoReady ? tr("Foto kräver geometri från CAD.")
        : kind === "all" ? tr("Bara spårplanens höjd ändras.") : ""}</p>
      <h3>{tr("Ljud på skärm")} {number}</h3>
      {(Object.keys(SOUND_NAMES) as (keyof Sounds)[]).map(sound => (
        <label key={sound} className="skarm-ljud">
          {SOUND_NAMES[sound]}
          <span aria-hidden="true">{(sounds[sound] ? tr("På") : tr("Av")).toLowerCase()}</span>
          <input type="checkbox" checked={sounds[sound]}
            onChange={event => screens.change(number, { sounds: { [sound]: event.target.checked } })} />
        </label>
      ))}
    </section>
  );
}

export function Skarmar({ screens, level, clock }: Omit<DisplayProps, "panel"> & { level: number }) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState(level > 0 ? tr("Hämtar spårplanen …") : "");
  useEffect(() => {
    if (level < 1) return;
    let active = true;
    void api.stationModel().then(plan => {
      if (!active) return;
      setPanel(plan?.panel ?? null);
      setMessage(plan?.panel ? "" : tr("TKL har ingen spårplan att visa."));
    }).catch(() => { if (active) setMessage(tr("Kunde inte hämta spårplanen. Öppna Skärmar och ljud igen.")); });
    return () => { active = false; };
  }, [level]);
  const next = SCREEN_NUMBERS.find(n => !screens.visible.some(w => w.n === n));
  return (
    <div className="skarmval">
      <div className="anslut-rubrik">
        <div>
          <p className="overrad">{tr("Inställningar · Den här webbläsaren")}</p>
          <h1>{tr("Skärmar och ljud")}</h1>
          <p>{tr("Varje skärm är ett numrerat TKL-fönster. Måtten är fönstrets bredd och höjd i pixlar.")}</p>
        </div>
        <div className="skarm-knappar">
          <button type="button" onClick={screens.identify}>{tr("Identifiera skärmar")}</button>
          <button type="button" disabled={!screens.shared} onClick={screens.search}>{tr("Sök skärmar igen")}</button>
        </div>
      </div>
      {!screens.shared ? <p role="status">{tr("Webbläsaren kan bara visa det här fönstret. Gör övriga val i respektive fönster.")}</p> : null}
      {message ? <p role="status">{message}</p> : null}
      <div className="skarmkort-lista">
        {screens.visible.map(({ n, width, height }) => (
          <Card key={n} number={n} width={width} height={height} screens={screens} panel={panel} clock={clock} />
        ))}
      </div>
      <div className="skarm-vyer">
        <strong className="overrad">{tr("Vyerna")}</strong>
        <span>{tr("Ställverket")}</span><span>{tr("Tåg · Klarering · Händelser")}</span><span>{tr("Klocka")}</span>
        <p>{tr("Banöversikt, Tågdiagram och Översikt tilldelar du i Hubben under Klienter.")}</p>
      </div>
      <div className="skarm-fot">
        <div>
          <p>{tr("Valen sparas direkt i webbläsaren. Ljudet gäller per station och skärmnummer.")}</p>
          {level < 1 ? <p>{tr("På nivå 0 kan du visa Tåg · Klarering · Händelser eller Klocka.")}</p> : null}
          {screens.message ? <p role="alert">{screens.message}</p> : null}
        </div>
        {next ? <a href={"/?skarm=" + next} target="_blank" rel="noopener">{tr("Öppna skärm")} {next}</a> : null}
      </div>
    </div>
  );
}

export function ScreenClock({ screen, clock, view, name, unavailable, onSettings }: {
  screen: number; clock?: string; view: View | null; name?: string; unavailable: string | null; onSettings: () => void;
}) {
  const time = !unavailable && view && !view.stale && clock ? view.snapshot?.clock : null;
  const running = !!time?.running;
  return (
    <section className="skarmklocka" aria-label={tr("Klocka")}>
      <header>
        <strong>{view?.snapshot?.place.name ?? name}</strong>
        {time ? <span>{tr("Dag")} {time.game_day} · ×{time.speed}</span> : null}
      </header>
      {time ? <time className="tm-mono">{clock}</time> : null}
      <p role="status" data-running={running}>
        {time ? (running ? tr("Klockan går") : tr("Klockan står still"))
          : unavailable ?? (view?.stale ? view.message || tr("Ingen kontakt med Hubben.") : tr("Väntar på tid från Hubben."))}
      </p>
      <button type="button" onClick={onSettings}>{tr("Skärm")} {screen} {tr("· Skärmar och ljud")}</button>
    </section>
  );
}
