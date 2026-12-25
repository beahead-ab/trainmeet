import { ClockLayers, handAngles, handRotation, hub, ShareCode, type HandMotion } from "@trainmeet/hubben";
import { useLayoutEffect, useRef } from "react";
import type { ScreenPicture } from "./api";
import { t } from "./i18n";

export { handAngles, type HandMotion } from "@trainmeet/hubben";

// Klockskärmen (SKARM-23, H74, H75): analog, digital, or the meet's own face custom:<id>.
// The meet clock runs on at its speed between the hub's answers. When it stands still, that is
// said over the lower half. A clock pack is pictures and clock.json: the layers are stacked
// and the hands turn about the centre, in light and in dark (F13, ärende 64).

const DAYS: Record<ScreenPicture["traffic_day"], string> = {
  get mon() { return t("Måndag"); },
  get tue() { return t("Tisdag"); },
  get wed() { return t("Onsdag"); },
  get thu() { return t("Torsdag"); },
  get fri() { return t("Fredag"); },
  get sat() { return t("Lördag"); },
  get sun() { return t("Söndag"); },
};

/** Drift's game day may continue past midnight until Starta ny dag (F7). */
export function gameSeconds(picture: ScreenPicture, fetchedAt: number, now: number): number {
  const { clock } = picture;
  const passed = clock.running ? (Math.max(0, now - fetchedAt) / 1000) * clock.speed : 0;
  return clock.seconds + passed;
}

export function clockSeconds(picture: ScreenPicture, fetchedAt: number, now: number): number {
  return gameSeconds(picture, fetchedAt, now) % 86400;
}

/** The meet clock now as TT:MM. */
export function clockText(picture: ScreenPicture, fetchedAt: number, now: number): string {
  const minutes = Math.floor(clockSeconds(picture, fetchedAt, now) / 60) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** A clock pack's layers, as addresses the screen has already fetched. */
export type ClockFace = {
  id: string;
  name: string;
  motion: HandMotion;
  layers: Record<string, string>;
  dark: Record<string, string>;
};

/** Where the built-in hands point, in degrees from twelve. */
export function hands(seconds: number): { hour: number; minute: number; second: number } {
  return { hour: ((seconds / 3600) % 12) * 30, minute: ((seconds / 60) % 60) * 6, second: (Math.floor(seconds) % 60) * 6 };
}

const R = 470;
const C = 500;
const at = (angle: number, radius: number): [number, number] => [C + radius * Math.sin((angle * Math.PI) / 180), C - radius * Math.cos((angle * Math.PI) / 180)];

function Face({ seconds, lastKnown }: { seconds: number; lastKnown?: string }) {
  const { hour, minute, second } = hands(seconds);
  const hand = (angle: number, length: number, back: number) => {
    const [x1, y1] = at(angle + 180, back);
    const [x2, y2] = at(angle, length);
    return { x1, y1, x2, y2 };
  };
  return (
    <svg className="urtavla" viewBox="0 0 1000 1000" role="img" aria-label={lastKnown ? t("Senast {lastKnown}", { lastKnown }) : t("Klockan är {v} och {v2}", { v: Math.floor(seconds / 3600) % 24, v2: Math.floor(seconds / 60) % 60 })}>
      <circle cx={C} cy={C} r={R} className="tavla" />
      {Array.from({ length: 60 }, (_, i) => {
        const long = i % 5 === 0;
        const [x1, y1] = at(i * 6, R - (long ? 70 : 34));
        const [x2, y2] = at(i * 6, R - 14);
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={long ? "streck langt" : "streck"} />;
      })}
      {Array.from({ length: 12 }, (_, i) => {
        const [x, y] = at((i + 1) * 30, R - 150);
        return (
          <text key={i} x={x} y={y} className="siffra" textAnchor="middle" dominantBaseline="central">
            {i + 1}
          </text>
        );
      })}
      <line {...hand(hour, 250, 40)} className="visare timme" />
      <line {...hand(minute, 400, 40)} className="visare minut" />
      <line {...hand(second, 420, 90)} className="visare sekund" />
      <circle cx={C} cy={C} r={16} className="nav" />
      <circle cx={C} cy={C} r={6} className="nav-mitt" />
    </svg>
  );
}

/** A station clock's little recoil takes real time, even at twelve times normal speed. */
export function minuteBounce(ms: number): number {
  const elapsed = ms / 1000;
  return ms > 0 && ms < 800 ? 1.8 * Math.exp(-6 * elapsed) * Math.sin(16 * Math.PI * elapsed) : 0;
}

export type ClockReading = { picture: ScreenPicture; fetchedAt: number; now: number; notice?: string };

/** A delayed map must not take the clock down with it. The time comes
 * from the current picture, independently of the package being read. */
export function WaitingForPackage({ picture, fetchedAt, now, notice, children }: ClockReading & { children: string }) {
  const { clock } = picture;
  return (
    <section className="vantar paketvantan">
      <h1>{picture.meet}</h1>
      <p className={notice ? "kontaktbortfall" : undefined} role="status">
        {notice || children}
      </p>
      <p className="paketgang">{notice ? t("Senast") : clock.running ? t("Klockan går · ×{speed}", { speed: clock.speed }) : t("Klockan står still")}</p>
      <p className="tid">{notice ? clock.time : clockText(picture, fetchedAt, now)}</p>
    </section>
  );
}

/** The meet's own face: layers stacked, hands turned about the centre. About 90 % of the short side. */
function OwnFace({ face, picture, fetchedAt, now, theme }: ClockReading & { face: ClockFace; theme: "morkt" | "ljust" }) {
  const seconds = clockSeconds(picture, fetchedAt, now);
  const reading = handAngles(seconds, face.motion);
  const dial = useRef<SVGSVGElement>(null);
  const previous = useRef<{ minute: number; jumped: number | null } | null>(null);

  // Move just the three images between the Hub's whole-second readings. Never run the
  // whole app (maps, QR codes, screen lock) at the refresh rate of a TV.
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const names = ["hour", "minute", "second"] as const;
    const hands = names.map(name => ({ name, node: dial.current?.querySelector(`[data-hand="${name}"]`) }));
    let frame = 0;
    function draw() {
      const at = Date.now();
      const time = clockSeconds(picture, fetchedAt, at);
      const minute = Math.floor(time / 60);
      const last = previous.current;
      let jumped = last?.jumped ?? null;
      if (!picture.clock.running || !last || media.matches || !face.motion?.minute_bounce) jumped = null;
      else if (minute !== last.minute) jumped = minute === (last.minute + 1) % 1440 ? at : null;
      previous.current = picture.clock.running ? { minute, jumped } : null;
      const angles = handAngles(time, face.motion, jumped === null ? 0 : minuteBounce(at - jumped));
      for (const { name, node } of hands) {
        const turn = handRotation(angles[name]);
        if (node && node.getAttribute("transform") !== turn) node.setAttribute("transform", turn);
      }
      if (picture.clock.running && !media.matches) frame = requestAnimationFrame(draw);
    }
    const reset = () => {
      cancelAnimationFrame(frame);
      draw();
    };
    draw();
    if (!picture.clock.running) return;
    media.addEventListener("change", reset);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", reset);
    };
  }, [face, picture, fetchedAt, now]);

  return (
    <svg ref={dial} className="urtavla urtavla-egen" viewBox="0 0 200 200" role="img" aria-label={face.name} data-face={face.id} data-tema={theme}>
      <ClockLayers layers={face.layers} dark={face.dark} theme={theme} angles={reading} />
    </svg>
  );
}

/** The clock view: the meet and its day above, the clock in the middle. */
export function Klocka({
  picture,
  fetchedAt,
  now,
  notice,
  offline,
  face = null,
  theme = "morkt",
}: ClockReading & {
  offline?: boolean;
  face?: ClockFace | null;
  theme?: "morkt" | "ljust";
}) {
  const seconds = clockSeconds(picture, fetchedAt, now);
  const digital = picture.view === "clock_digital";
  const own = !digital && face !== null;
  const { clock } = picture;
  const reason = !notice && !clock.running && picture.stop_reason?.trim();
  return (
    <section id="clock-view" className={`klocka ${theme} ${notice ? "senast" : clock.running ? "gar" : "star"} ${digital ? "digital" : own ? "egen" : "analog"}`}>
      <header className="klocka-rubrik">
        <h1 id="meet">{picture.meet}</h1>
        <p id="day">{t("{v} · dag {game_day} · ×{speed}", { v: DAYS[picture.traffic_day], game_day: clock.game_day, speed: clock.speed })}</p>
      </header>
      {digital ? (
        <p id="time" className="tid">
          {clockText(picture, fetchedAt, now)}
        </p>
      ) : own && face ? (
        <OwnFace key={face.id} face={face} picture={picture} fetchedAt={fetchedAt} now={now} theme={theme} />
      ) : (
        <Face seconds={seconds} lastKnown={notice ? clock.time : undefined} />
      )}
      <p id="state" role="status" className={notice ? "lage kontaktbortfall" : clock.running ? "lage" : "lage stopp"}>
        <span>{notice ? t("{notice} · senast {time}", { notice, time: picture.clock.time }) : clock.running ? t("Klockan går i {speed}×", { speed: clock.speed }) : t("Klockan står still")}</span>
        {reason && <span className="stopporsak">{reason}</span>}
      </p>
      {picture.share && <QrCorner share={picture.share} offline={offline} />}
    </section>
  );
}

/** QR-koderna i hörnet (SKARM-18): 1 · Wi-Fi and 2 · Träffen, as in Dela träffen. Without the
 * Wi-Fi, one code: everything about the meet. */
export function QrCorner({ share, offline }: { share: NonNullable<ScreenPicture["share"]>; offline?: boolean }) {
  const meet = `/api/deltagare/traffen.svg?address=${encodeURIComponent(share.link)}`;
  const wifi = share.wifi && !offline;
  return (
    <aside id="qr-koder" className="qr-horn" aria-label={t("QR-koder")}>
      {wifi && <figure key="wifi">
        <ShareCode src={hub.wifiPicture(share.wifi_qr_revision)} alt={t("Träffens Wi-Fi")} answer={share} waiting={t("Väntar på kod")} />
        <figcaption>1 · Wi-Fi</figcaption>
      </figure>}
      <figure key="meet">
        <ShareCode src={meet} alt={t("Träffen")} answer={share} waiting={t("Väntar på kod")} />
        <figcaption>{wifi ? t("2 · Träffen") : t("Skanna – allt om träffen")}</figcaption>
      </figure>
    </aside>
  );
}
