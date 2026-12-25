// Fjärrbilden (#36 del c): the picture in the skin 95 on black, and the row under it where an
// offer is taken or declined, a chosen route is sent with Lägg tågvägen or dropped with Avbryt,
// the routes TKL asked for are taken away with Ta bort, and every station says its operating form
// and who controls it. What is drawn comes from fjarr.ts in logical terms; the colours, widths,
// signals and train numbers are 95's entry in skal.ts (FR47). Clicks go to the page, which asks
// Hubben: the picture decides nothing (FR12, FR13).
//
// The parts of a station TKL controls (#36 del d, FR50, FR51): Väntar på dig has each part's
// request with Godkänn and Neka, and Klara att skicka each station's list, moved with ▲ ▼ and
// marked Skickat, as the clearer's box in Ställverket.
import type { KeyboardEvent, ReactNode } from "react";
import { clockText, COLOURS, localAsks, myRoutes, NUMBER_SIZE, partAsks, partRings, pieceColour, pieceWidth, readyLists, readyStep, readyText, reasonText, routeLabel, routeOf, routesFrom, SKIN, timeLeft, type Choice, type Drawn, type DrawnSignal, type DrawnStation, type Hit, type Sent, sentState } from "./fjarr";
import type { Fjarr } from "./fjarrapi";
import type { Shape } from "./skal";
import { t } from "./i18n";

const r2 = (n: number) => Math.round(n * 100) / 100;

function placed(shapes: Shape[], x: number, y: number, towards: 1 | -1, key: string): ReactNode[] {
  return shapes.map((shape, i) => {
    const points = shape.points.map(([a, h]) => `${r2(x + towards * a)},${r2(y - h)}`).join(" ");
    const style = { fill: shape.fill ?? "none", stroke: shape.stroke ?? "none", strokeWidth: shape.width };
    return shape.closed ? <polygon key={`${key}${i}`} points={points} style={style} /> : <polyline key={`${key}${i}`} points={points} style={style} />;
  });
}

const press = (work: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    work();
  }
};

function Signal({ station, signal, onHit }: { station: DrawnStation; signal: DrawnSignal; onHit: (hit: Hit) => void }) {
  const look = SKIN.signal({ type: "hsi", aspect: signal.aspect, end: signal.end, blocked: false });
  const above = signal.towards === 1 ? -1 : 1;
  const hit = signal.start || signal.target;
  const work = () => onHit({ kind: "signal", place: station.place, name: signal.name });
  return (
    <g data-signal={signal.name} data-aspect={signal.aspect} data-end={signal.end ? "ja" : undefined} data-arrow={signal.arrow ?? undefined}>
      {look.gap ? <line x1={signal.x + signal.towards * look.gap[0]} x2={signal.x + signal.towards * look.gap[1]} y1={signal.y} y2={signal.y} stroke={SKIN.ground} strokeWidth={SKIN.stateWidth + 0.14} /> : null}
      {placed(look.shapes, signal.x, signal.y, signal.towards, `s${signal.name}`)}
      <text x={signal.x} y={signal.y + above * 0.55 + (above > 0 ? 0.36 : 0)} fill={SKIN.signalId} fontSize={0.56} textAnchor="middle" fontFamily={SKIN.font}>
        {signal.name}
      </text>
      {signal.arrow ? (
        <polygon
          className={`fj-pil ${signal.arrow}`}
          points={[
            [signal.x - signal.towards * 0.28, signal.y + above * 1.12 - 0.22],
            [signal.x - signal.towards * 0.28, signal.y + above * 1.12 + 0.22],
            [signal.x + signal.towards * 0.3, signal.y + above * 1.12],
          ]
            .map(([a, b]) => `${r2(a ?? 0)},${r2(b ?? 0)}`)
            .join(" ")}
          fill={signal.arrow === "automat" ? COLOURS.arrowAutomat : COLOURS.arrowRemote}
        />
      ) : null}
      {signal.chosen ? <circle cx={signal.x} cy={signal.y} r={0.62} fill="none" stroke={SKIN.rings.train} strokeWidth={0.12} /> : null}
      {signal.target ? <circle cx={signal.x} cy={signal.y} r={0.62} fill="none" stroke={SKIN.rings.goal} strokeWidth={0.1} strokeDasharray="0.18 0.12" /> : null}
      {hit ? (
        <circle
          className="fj-klick"
          cx={signal.x}
          cy={signal.y}
          r={0.75}
          fill="transparent"
          role="button"
          tabIndex={0}
          aria-label={signal.target ? t("Mål {name} vid {name2}", { name: signal.name, name2: station.name }) : t("Start {name} vid {name2}", { name: signal.name, name2: station.name })}
          onClick={work}
          onKeyDown={press(work)}
        />
      ) : null}
    </g>
  );
}

/** FR48. Only shorten the visible stroke. Its hit area, numbers and colours stay where they were.
 * Apply skin 95's gap along a diagonal too, including a short stroke with a switch at each end. */
function stroke(gaps: DrawnStation["gaps"], id: string, x1: number, y1: number, x2: number, y2: number) {
  const end = gaps?.[id];
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (!end || !length) return { x1, x2, y1, y2 };
  const fraction = Math.min(SKIN.gap / length, 0.45);
  const a = end === "left" || end === "both" ? fraction : 0;
  const b = end === "right" || end === "both" ? fraction : 0;
  return {
    x1: x1 + (x2 - x1) * a, x2: x2 - (x2 - x1) * b,
    y1: y1 + (y2 - y1) * a, y2: y2 - (y2 - y1) * b,
    "data-gap": a || b ? end : undefined,
  };
}

function Station({ station, onHit, onCode, stale }: { station: DrawnStation; stale: boolean; onHit: (hit: Hit) => void; onCode?: (place: string, code: string, on: boolean, local: boolean) => void }) {
  const top = station.y - 1.5;
  const gaps = stale ? undefined : station.gaps;
  const canSwitch = station.mine && !!onCode;
  return (
    <g className="fj-station" data-place={station.place} data-mode={station.mode} data-mine={station.mine ? "ja" : undefined}>
      <text x={station.x} y={top} fontFamily={SKIN.font} fontSize={0.9}>
        <tspan fill={SKIN.label} fontFamily="var(--tm-mono)" fontSize={0.7}>
          {station.code}
        </tspan>
        <tspan className="fj-namn" dx={0.45} fill={station.nameColour} fontWeight={700} data-colour={station.nameColour}>
          {station.name.toUpperCase()}
        </tspan>
        {station.codes.map((c) => {
          const work = () => onCode?.(station.place, c.code, c.on, c.local);
          const label = c.local
            ? c.on
              ? t("Ta tillbaka {code} vid {name}", { code: c.code, name: station.name })
              : t("Ge {code} vid {name}", { code: c.code, name: station.name })
            : t("{v} {code} vid {name}", { v: c.on ? t("Koppla ur") : t("Koppla in"), code: c.code, name: station.name });
          return (
            <tspan
              key={c.code}
              className={canSwitch ? "fj-klick" : undefined}
              dx={0.5}
              fontSize={0.7}
              fontWeight={700}
              fill={c.on ? (c.local ? COLOURS.localOn : COLOURS.codeOn) : COLOURS.codeOff}
              data-code={c.code}
              data-on={c.on ? "ja" : "nej"}
              role={canSwitch ? "button" : undefined}
              tabIndex={canSwitch ? 0 : undefined}
              aria-label={canSwitch ? label : undefined}
              onClick={canSwitch ? work : undefined}
              onKeyDown={canSwitch ? press(work) : undefined}
            >
              {c.code}
            </tspan>
          );
        })}
        {station.mode !== "remote" || !station.mine ? (
          <tspan dx={0.6} fontSize={0.62} fill={station.nameColour}>
            {station.modeText}
          </tspan>
        ) : null}
      </text>
      {station.plain ? <line x1={station.x} x2={station.x + station.width} y1={station.y} y2={station.y} stroke={SKIN.tracks.free} strokeWidth={SKIN.width} /> : null}
      {station.tracks
        .filter((t) => t.platform)
        .map((t) => (
          <rect key={`p${t.id}`} x={t.x1 + 0.3} y={t.y + 0.25} width={t.x2 - t.x1 - 0.6} height={0.22} fill={SKIN.platform} />
        ))}
      {station.links.map((l) => (
        <line
          key={l.id}
          className={l.state === "chosen" ? "fj-blink" : undefined}
          data-piece={l.id}
          data-state={l.state}
          {...stroke(gaps, l.id, l.x1, l.y1, l.x2, l.y2)}
          stroke={pieceColour(l.state)}
          strokeWidth={pieceWidth(l.state)}
        />
      ))}
      {station.tracks.map((track) => {
        const work = () => onHit({ kind: "track", place: station.place, piece: track.id, track: track.track });
        return (
          <g key={track.id}>
            <line className={track.state === "chosen" ? "fj-blink" : undefined} data-piece={track.id} data-track={track.track ?? undefined} data-state={track.state} {...stroke(gaps, track.id, track.x1, track.y, track.x2, track.y)} stroke={pieceColour(track.state)} strokeWidth={pieceWidth(track.state)} />
            {track.label ? (
              <text x={track.labelX} y={track.y - 0.32} fill={SKIN.trackName} fontSize={0.62} textAnchor="middle" fontFamily={SKIN.font}>
                {track.label}
              </text>
            ) : null}
            {track.target ? <line x1={track.x1} x2={track.x2} y1={track.y} y2={track.y} stroke={SKIN.rings.goal} strokeWidth={0.08} strokeDasharray="0.3 0.2" /> : null}
            {track.target || track.mine ? <rect className="fj-klick" x={track.x1} y={track.y - 0.45} width={track.x2 - track.x1} height={0.9} fill="transparent" role="button" tabIndex={0} aria-label={track.target ? t("Mål spår {v} vid {name}", { v: track.label ?? track.id, name: station.name }) : t("Lagd väg vid {name}", { name: station.name })} onClick={work} onKeyDown={press(work)} /> : null}
          </g>
        );
      })}
      {station.signals.map((s) => (
        <Signal key={s.name} station={station} signal={s} onHit={onHit} />
      ))}
      {station.exits
        .filter((e) => e.start)
        .map((e) => {
          const work = () => onHit({ kind: "exit", place: station.place, exit: e.exit });
          return <circle key={`e${e.exit}`} className="fj-klick" cx={e.x} cy={e.y} r={0.7} fill="transparent" stroke={SKIN.rings.goal} strokeWidth={0.05} role="button" tabIndex={0} aria-label={t("Start {exit} vid {name}", { exit: e.exit, name: station.name })} onClick={work} onKeyDown={press(work)} />;
        })}
      {station.numbers.map((n) => (
        <text
          key={`${n.text}:${n.x}:${n.y}`}
          data-number={n.text}
          data-expected={n.expected ? "ja" : "nej"}
          x={n.x}
          y={n.y}
          textAnchor="end"
          fill={n.expected ? (SKIN.numbers.green ?? SKIN.numbers.red) : SKIN.numbers.red}
          fontFamily={SKIN.numbers.font}
          fontWeight={SKIN.numbers.weight}
          fontSize={n.size}
          stroke={SKIN.numbers.edge ?? undefined}
          strokeWidth={0.02}
        >
          {SKIN.numberText(n.text)}
        </text>
      ))}
    </g>
  );
}

/** The picture itself, in cells: a station's grid cell is one unit. */
export function FjarrbildView({ drawn, onHit, onCode, stale = false }: { drawn: Drawn; onHit: (hit: Hit) => void; onCode?: (place: string, code: string, on: boolean, local: boolean) => void; stale?: boolean }) {
  const extra = drawn.stations.flatMap((s) => s.below.map((number) => ({ ...number, name: s.name, place: s.place })));
  const picture = (
    <svg className={`fjarrbild${stale ? " gammal-bild" : ""}`} viewBox={`${r2(drawn.x0)} 0 ${r2(drawn.width)} ${r2(drawn.height)}`} role="group" aria-label={t("Fjärrbilden")} preserveAspectRatio="xMidYMin meet">
      <rect x={drawn.x0} y={0} width={drawn.width} height={drawn.height} fill={SKIN.ground} />
      {drawn.lines.map((line) => (
        <g key={line.id} data-line={line.id} data-occupied={line.occupied ? "ja" : "nej"}>
          <polyline points={line.points.map(([x, y]) => `${r2(x)},${r2(y)}`).join(" ")} fill="none" stroke={line.occupied ? SKIN.tracks.occupied : SKIN.tracks.free} strokeWidth={line.occupied ? SKIN.stateWidth : SKIN.width} />
          {line.arrow ? (
            <polygon
              points={(line.arrow.down
                ? [
                    [line.arrow.x - 0.42, line.arrow.y - line.arrow.towards * 0.2],
                    [line.arrow.x - 0.12, line.arrow.y - line.arrow.towards * 0.2],
                    [line.arrow.x - 0.27, line.arrow.y + line.arrow.towards * 0.2],
                  ]
                : [
                    [line.arrow.x - line.arrow.towards * 0.2, line.arrow.y - 0.42],
                    [line.arrow.x - line.arrow.towards * 0.2, line.arrow.y - 0.12],
                    [line.arrow.x + line.arrow.towards * 0.2, line.arrow.y - 0.27],
                  ]
              )
                .map(([a, b]) => `${r2(a ?? 0)},${r2(b ?? 0)}`)
                .join(" ")}
              fill={line.occupied ? SKIN.tracks.occupied : SKIN.tracks.free}
            />
          ) : null}
          {line.number ? (
            <text data-number={line.number.text} x={line.number.x} y={line.number.y} textAnchor="middle" fill={SKIN.numbers.red} fontFamily={SKIN.numbers.font} fontWeight={SKIN.numbers.weight} fontSize={NUMBER_SIZE}>
              {line.number.text}
            </text>
          ) : null}
          {line.label ? (
            <text x={line.label.x} y={line.label.y} textAnchor={line.label.anchor} fill={SKIN.label} fontSize={0.56} fontFamily={SKIN.font} className="fj-hanvisning">
              {line.label.text}
            </text>
          ) : null}
        </g>
      ))}
      {drawn.stations.map((s) => (
        <Station key={s.place} station={s} stale={stale} onHit={onHit} onCode={onCode} />
      ))}
    </svg>
  );
  if (!extra.length) return picture;
  return (
    <>
      {picture}
      <ul className={`fj-fler-tag${stale ? " gammal-bild" : ""}`} aria-label={t("Tågnummer")}>
        {extra.map((n, i) => (
          <li key={`${n.place}:${n.track}:${n.text}:${i}`}>
            {n.name} · {t("spår {track}", { track: n.track })} · {n.expected ? t("På väg hit") : t("På spåret")}{" "}
            <b className="tm-mono" style={{ color: n.expected ? SKIN.numbers.green ?? SKIN.numbers.red : SKIN.numbers.red }}>{n.text}</b>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The codes of the stations TKL controls, as buttons under the picture (FR25, FR43). The
 * same codes stand in the picture; a tspan is a small target, so the buttons are the sure click. */
export function Automatknappar({ drawn, busy, onCode }: { drawn: Drawn; busy: boolean; onCode: (place: string, code: string, on: boolean, local: boolean) => void }) {
  const stations = drawn.stations.filter((s) => s.mine && s.codes.length);
  if (!stations.length) return null;
  return (
    <div className="fj-automater" aria-label={t("Stationsautomaterna")}>
      {stations.map((s) => (
        <span key={s.place} className="fj-automatrad" data-place={s.place}>
          <b>{s.name}</b>
          {s.codes.map((c) => {
            const label = c.local ? (c.on ? t("Ta tillbaka {code} vid {name}", { code: c.code, name: s.name }) : t("Ge {code} vid {name}", { code: c.code, name: s.name })) : t("{v} {code} vid {name}", { v: c.on ? t("Koppla ur") : t("Koppla in"), code: c.code, name: s.name });
            return (
              <button key={c.code} type="button" className={`kod${c.on ? " pa" : ""}`} data-code={c.code} data-on={c.on ? "ja" : "nej"} disabled={busy} aria-label={label} onClick={() => onCode(s.place, c.code, c.on, c.local)}>
                {c.code}
              </button>
            );
          })}
        </span>
      ))}
    </div>
  );
}

/** The key under the picture, as the concept has it. */
export function Teckenforklaring() {
  const swatch = (colour: string, width = 0.3) => (
    <svg viewBox="0 0 2 1" className="fj-prov" aria-hidden="true">
      <line x1={0} x2={2} y1={0.5} y2={0.5} stroke={colour} strokeWidth={width} />
    </svg>
  );
  return (
    <ul className="fj-tecken" aria-label={t("Teckenförklaring")}>
      <li>{swatch(SKIN.tracks.free, 0.18)} {t("Ledigt")}</li>
      <li>{swatch(SKIN.tracks.train)} {t("Låst tågväg")}</li>
      <li>{swatch(SKIN.tracks.occupied)} {t("Belagt")}</li>
      <li>
        <b style={{ color: COLOURS.remote }}>ABC</b> {t("Fjärrstyrd")}
      </li>
      <li>
        <b style={{ color: COLOURS.manned }}>ABC</b> {t("Bemannad")}
      </li>
      <li>
        <b style={{ color: COLOURS.offered }}>ABC</b> {t("Erbjuden")}
      </li>
      <li>
        <b style={{ color: COLOURS.noContact }}>ABC</b> {t("Kontakt saknas")}
      </li>
      <li>
        <b style={{ color: COLOURS.codeOn }}>A3</b> {t("Automat inkopplad")}
      </li>
      <li>
        <span style={{ color: COLOURS.arrowRemote }}>▶</span> {t("Fjärren lägger vägarna")}
      </li>
      <li>
        <span style={{ color: COLOURS.arrowAutomat }}>▶</span> {t("Automaten lägger")}
      </li>
    </ul>
  );
}

export type Notice = { id: string; text: string; at: number; again?: { place: string; route: string } };

type PanelProps = {
  fjarr: Fjarr | null;
  choice: Choice | null;
  sent: Sent[];
  notices: Notice[];
  heardAt: number;
  now: number;
  busy: boolean;
  onLay: () => void;
  onDrop: () => void;
  onChoose: (choice: Choice) => void;
  onAgain: (place: string, route: string) => void;
  onRemove: (place: string, requestId: string) => void;
  onOffer: (place: string, accept: boolean) => void;
  /** The parts' requests answered here, by place and request, until the station has done it. */
  answered?: Set<string>;
  onPart?: (place: string, part: string, requestId: string, approve: boolean) => void;
  /** Rings answered here, by place and part, until the station has done it. */
  answeredRings?: Set<string>;
  onRing?: (place: string, part: string) => void;
  /** Local areas asked for, given or refused (FR20). */
  onLocal?: (place: string, code: string, give: boolean) => void;
};

/** Väntar på dig: the offers with the time left (FR8), the parts' requests at the stations TKL
 * controls with Godkänn and Neka (FR50), the chosen route with Lägg tågvägen and Avbryt (FR13),
 * the routes waiting for the station's answer, and the noes for a while. */
export function Vantar({ fjarr, choice, sent, notices, heardAt, now, busy, onLay, onDrop, onChoose, onAgain, onOffer, answered, onPart, answeredRings, onRing, onLocal }: PanelProps) {
  const parts = partAsks(fjarr);
  const ringing = partRings(fjarr);
  const locals = localAsks(fjarr);
  const names = new Map((fjarr?.overview?.places ?? []).map((p) => [p.place.place, p.place.name]));
  const name = (place: string) => names.get(place) ?? place;
  const chosen = choice?.route ? routeOf(fjarr, choice.place, choice.route) : null;
  const here = choice ? (fjarr?.overview?.places ?? []).find((p) => p.place.place === choice.place) : undefined;
  const targets = here && choice && !choice.route ? routesFrom(here, choice.start) : [];
  const waiting = sent.filter((s) => {
    const state = sentState(fjarr, s)?.state;
    return !state || state === "requested";
  });
  const empty = !(fjarr?.offers ?? []).length && !parts.length && !ringing.length && !locals.length && !choice && !waiting.length && !notices.length;
  return (
    <section className="fj-ruta" aria-labelledby="fj-vantar">
      <h2 id="fj-vantar">{t("Väntar på dig")}</h2>
      {(fjarr?.offers ?? []).map((offer) => (
        <div key={offer.place} className="fj-rad erbjudande" data-offer={offer.place}>
          <b>{name(offer.place)}</b> {t("erbjuder sig")}
          <span className="liten"> {t("· {clockText} kvar", { clockText: clockText(timeLeft(offer, heardAt, now)) })}</span>
          <span className="tm-fyll" />
          <button type="button" className="primar" disabled={busy} onClick={() => onOffer(offer.place, true)}>
            {t("Ta emot")}
          </button>
          <button type="button" disabled={busy} onClick={() => onOffer(offer.place, false)}>
            {t("Avböj")}
          </button>
        </div>
      ))}
      {locals.map(({ place, name: at, request }) => (
        <div key={`${place}:${request.code}`} className="fj-rad lokal-begaran" data-local-request={request.code} data-place={place}>
          <span>
            <b>{at}</b> {t("begär {code}", { code: request.code })}
            {request.all_day ? <span className="liten"> {t("· hela dagen")}</span> : null}
          </span>
          <span className="tm-fyll" />
          <button type="button" className="primar" disabled={busy || !onLocal} onClick={() => onLocal?.(place, request.code, true)}>
            {t("Ge")}
          </button>
          <button type="button" disabled={busy || !onLocal} onClick={() => onLocal?.(place, request.code, false)}>
            {t("Neka")}
          </button>
        </div>
      ))}
      {parts.map(({ place, name: at, request }) => {
        const done = answered?.has(`${place}:${request.request_id}`) ?? false;
        return (
          <div key={`${place}:${request.request_id}`} className="fj-rad del-begaran" data-part-request={request.request_id} data-place={place}>
            <span>
              <b>{request.part_name ?? request.part}</b> {t("begär")} <b>{request.said ?? request.text}</b> {t("vid {at}", { at })}
              {request.note ? <span className="liten fj-not"> {t("· Godkänd men inte lagd än: {note}", { note: request.note })}</span> : null}
            </span>
            <span className="tm-fyll" />
            {done ? (
              <span className="chip">{t("Svar skickat · väntar på {at}s ställverk", { at })}</span>
            ) : (
              <>
                <button type="button" className="primar" disabled={busy || !onPart} onClick={() => onPart?.(place, request.part, request.request_id, true)}>
                  {t("Godkänn")}
                </button>
                <button type="button" disabled={busy || !onPart} onClick={() => onPart?.(place, request.part, request.request_id, false)}>
                  {t("Neka")}
                </button>
              </>
            )}
          </div>
        );
      })}
      {ringing.map((ring) => {
        const key = `${ring.place}:${ring.part}`;
        const done = answeredRings?.has(key) ?? false;
        return (
          <div key={key} className="fj-rad del-ring" data-ring={ring.part} data-place={ring.place}>
            <span>
              <b>{ring.partName}</b> {t("ringer vid {name}", { name: ring.name })}
            </span>
            <span className="tm-fyll" />
            {done ? (
              <span className="chip">{t("Svar skickat · väntar på {name}s ställverk", { name: ring.name })}</span>
            ) : (
              <button type="button" className="primar" disabled={busy || !onRing} onClick={() => onRing?.(ring.place, ring.part)}>
                {t("Svara")}
              </button>
            )}
          </div>
        );
      })}
      {choice ? (
        <div className="fj-rad vald" data-choice={choice.route ?? choice.start}>
          {chosen ? (
            <>
              <span>
                <b>{routeLabel(chosen, choice.route ?? "")}</b> {t("vid {name}", { name: name(choice.place) })} <span className="chip fj-blinkar">{t("blinkar")}</span>
              </span>
              <span className="tm-fyll" />
              <button type="button" className="primar" disabled={busy} onClick={onLay}>
                {t("Lägg tågvägen")}
              </button>
            </>
          ) : (
            <>
              <span>
                Start <b>{choice.start}</b> {t("vid {name}. Välj målet i bilden{v}", { name: name(choice.place), v: targets.length ? ":" : "." })}
              </span>
              {targets.map((r) => (
                <button key={r.id} type="button" className="lank" onClick={() => onChoose({ ...choice, route: r.id })}>
                  {routeLabel(r, r.id)}
                </button>
              ))}
              <span className="tm-fyll" />
            </>
          )}
          <button type="button" disabled={busy} onClick={onDrop}>
            {t("Avbryt")}
          </button>
        </div>
      ) : null}
      {waiting.map((s) => (
        <div key={s.request_id} className="fj-rad" data-sent={s.request_id}>
          <b>{routeLabel(routeOf(fjarr, s.place, s.route), s.route)}</b> {t("vid {name}", { name: name(s.place) })}
          <span className="tm-fyll" />
          <span className="chip">{t("Begärd · väntar på {name}s ställverk", { name: name(s.place) })}</span>
        </div>
      ))}
      {notices.map((n) => (
        <div key={n.id} className="fj-rad nej" role="alert" data-notice={n.id}>
          {n.text}
          {n.again ? (
            <>
              <span className="tm-fyll" />
              <button type="button" disabled={busy} onClick={() => n.again && onAgain(n.again.place, n.again.route)}>
                {t("Försök igen")}
              </button>
            </>
          ) : null}
        </div>
      ))}
      {empty ? <p className="tom">{t("Inget väntar. Tryck på en startsignal i en station du styr, sedan på målet.")}</p> : null}
    </section>
  );
}

/** The routes TKL asked for that stand, with Ta bort, and every station's operating form and who
 * controls it (FR5). */
export function Lagda({ fjarr, busy, marked, onRemove }: { fjarr: Fjarr | null; busy: boolean; marked: string | null; onRemove: (place: string, requestId: string) => void }) {
  const me = fjarr?.client_id ?? null;
  const places = fjarr?.overview?.places ?? [];
  const routes = places.flatMap((p) => myRoutes(p, me).map((r) => ({ place: p, route: r })));
  return (
    <section className="fj-ruta" aria-labelledby="fj-lagda">
      <h2 id="fj-lagda">{t("Tågvägar och stationer")}</h2>
      {routes.length ? (
        routes.map(({ place, route }) => (
          <div key={route.request_id} className={`fj-rad${marked === route.request_id ? " markerad" : ""}`} data-route={route.request_id} data-state={route.state}>
            <b>{routeLabel(routeOf(fjarr, place.place.place, route.route), route.route)}</b> {t("vid {name}", { name: place.place.name })}
            <span className="tm-fyll" />
            <span className={`chip${route.state === "locked" ? " gron" : ""}`}>{route.state === "locked" ? t("Låst") : t("Begärd")}</span>
            {(fjarr?.controls ?? []).includes(place.place.place) ? (
              <button type="button" disabled={busy} onClick={() => onRemove(place.place.place, route.request_id)}>
                {t("Ta bort")}
              </button>
            ) : (
              <span className="liten">{t("ligger kvar tills tåget har gått")}</span>
            )}
          </div>
        ))
      ) : (
        <p className="tom">{t("Inga tågvägar lagda härifrån.")}</p>
      )}
      <ul className="fj-stationer">
        {places.map((p) => {
          const mode = p.controllable || (p.mode !== "remote" && p.mode !== "offered") ? p.mode : "manned";
          const heard = p.heard === null || p.heard === undefined ? null : p.heard;
          return (
            <li key={p.place.place} data-status={p.place.place}>
              <span className={`prick ${heard !== null && heard < 45 ? "gron" : "gra"}`} aria-hidden="true" />
              <b>{p.place.name}</b>
              <span className="liten"> {modeName(mode)}</span>
              <span className="tm-fyll" />
              <span className="liten">{p.controller ? (p.controller.client_id === me ? t("styrs härifrån") : t("styrs av {name}", { name: p.controller.name })) : p.controllable ? t("kan fjärrstyras") : t("kan inte fjärrstyras")}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Klara att skicka (FR51): each station TKL controls, its list as the station orders it, by the
 * plan's departure time, with ▲ ▼ to move a train and Skickat, as the clearer's box has it. */
export function KlaraAttSkicka({ fjarr, busy, onMove, onSent }: { fjarr: Fjarr | null; busy: boolean; onMove: (place: string, number: string, to: number) => void; onSent: (place: string, number: string) => void }) {
  const lists = readyLists(fjarr);
  return (
    <section className="fj-ruta" aria-labelledby="fj-klara">
      <h2 id="fj-klara">{t("Klara att skicka")}</h2>
      {lists.length ? (
        lists.map((list) => (
          <div key={list.place} className="fj-klara" data-ready-place={list.place}>
            <h3>
              {list.name} <span className="liten">{t("· efter avgångstiden")}</span>
            </h3>
            <ol aria-label={t("Klara att skicka vid {name}", { name: list.name })}>
              {list.trains.map((train, k) => {
                const move = (step: number) => {
                  const to = readyStep(list.trains, train.train_number, step);
                  if (to !== null) onMove(list.place, train.train_number, to);
                };
                return (
                  <li key={train.train_number} className="fj-rad" data-ready={train.train_number}>
                    <span>
                      <b className="tm-mono">{train.train_number}</b> · {readyText(train)}
                    </span>
                    <span className="tm-fyll" />
                    <button type="button" aria-label={t("Flytta tåg {train_number} uppåt", { train_number: train.train_number })} disabled={busy || k === 0} onClick={() => move(-1)}>
                      ▲
                    </button>
                    <button type="button" aria-label={t("Flytta tåg {train_number} nedåt", { train_number: train.train_number })} disabled={busy || k === list.trains.length - 1} onClick={() => move(1)}>
                      ▼
                    </button>
                    <button type="button" aria-label={t("Tåg {train_number} är skickat", { train_number: train.train_number })} disabled={busy} onClick={() => onSent(list.place, train.train_number)}>
                      {t("Skickat")}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ))
      ) : (
        <p className="tom">{t("Inga tåg är anmälda klara att skicka vid stationerna du styr.")}</p>
      )}
    </section>
  );
}

const modeName = (mode: string) => ({ manned: t("Bemannad"), offered: t("Erbjuden"), remote: t("Fjärrstyrd"), no_contact: t("Kontakt saknas"), automatic: t("Automatik") })[mode] ?? mode;

export { reasonText };
