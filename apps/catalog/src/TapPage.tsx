// Blippa: hold the phone to the tag, or scan the QR code with the camera (CAT-114). Android reads
// the tag's serial number with Web NFC, also an empty tag (CAT-117). iPhone opens tags that carry
// the address in Safari (CAT-119, CAT-120). In the test environment, simulated tags try the flows
// without hardware (CAT-96).
import { linkClick } from "@trainmeet/design";
import { useEffect, useId, useRef, useState } from "react";
import { api, type Account, type TripStep, type TripSummary, type Vehicle } from "./api";
import { clockText, ErrorLine, problemText, title, type Ctx } from "./common";
import { TapIcon } from "./icons";
import { isIos, nfcAllowed, nfcSupported, scan } from "./nfc";
import { meetPath, tagPagePath, uidFrom, vehiclePath } from "./routes";
import { stepName } from "./TripsPage";
import { whereText } from "./VehiclesPage";

export type Reader = "nfc" | "ios" | "none";

export function readerHere(): Reader {
  if (nfcSupported()) return "nfc";
  return isIos() ? "ios" : "none";
}

const dayOf = (now: Date) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

/** The meet under way and the step a tap ticks in, or null when a tap opens the card: no meet
 * has begun, or everything stands on the layout and nobody has begun to go home. */
export function tripStepNow(trips: TripSummary[], now: Date = new Date()): { trip: TripSummary; step: TripStep } | null {
  const today = dayOf(now);
  const trip = trips.filter((meet) => !meet.archived_at && meet.date <= today && meet.vehicles > 0).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!trip || (trip.step === "home" && !trip.done["home"])) return null;
  return { trip, step: trip.step };
}

/** The owner's own vehicles last tapped in at a meet (CAT-182). */
export const lastTapped = (vehicles: Vehicle[]): Vehicle[] =>
  vehicles
    .filter((vehicle) => vehicle.trip?.tapped)
    .sort((a, b) => (b.trip?.at ?? "").localeCompare(a.trip?.at ?? ""))
    .slice(0, 5);

export type Ticked = { id: string; title: string; step: TripStep; meet: string; name: string };

export function TapView({
  ctx,
  account,
  simulated,
  reader,
  scanning,
  recent,
  ticked = null,
  error,
  onStart,
  onStop,
  onSimulated,
  onOpen,
}: {
  ctx: Ctx;
  account: Account | null;
  simulated: boolean;
  reader: Reader;
  scanning: boolean;
  recent: Vehicle[];
  ticked?: Ticked | null;
  error: string | null;
  onStart?: () => void;
  onStop?: () => void;
  onSimulated?: () => void;
  onOpen?: (uid: string) => void;
}) {
  const { t, language, navigate } = ctx;
  const [text, setText] = useState("");
  const id = useId();
  return (
    <div className="cat-blippa">
      <section className="cat-hall">
        <span className={scanning ? "cat-ring laser" : "cat-ring"} aria-hidden="true">
          <TapIcon />
        </span>
        <h1>{t(reader === "none" ? "tapTitle" : "tapHeading")}</h1>
        {reader === "nfc" ? <p>{t("tapThen")}</p> : null}
        {reader === "ios" ? <p>{t("tapIphone")}</p> : null}
        {reader === "ios" && !account ? <p className="cat-under">{t("tapIphoneLogin")}</p> : null}
        {reader === "none" ? <p>{t("tapNoNfc")}</p> : null}
        {reader === "nfc" ? (
          <div className="cat-knappar">
            <button type="button" className={scanning ? "tm-knapp" : "tm-knapp primar"} onClick={scanning ? onStop : onStart}>
              {t(scanning ? "tapStop" : "tapStart")}
            </button>
          </div>
        ) : null}
        <p className="cat-under" role="status">
          {scanning && !ticked ? t("tapReading") : null}
        </p>
      </section>
      {ticked ? (
        <section className="tm-kort cat-avsnitt cat-bockat" role="status">
          <p>{t("tapTicked", { name: ticked.title, step: stepName(t, ticked.step) })}</p>
          <div className="cat-knappar">
            <a className="tm-knapp" href={vehiclePath(ticked.id)} onClick={linkClick(navigate, vehiclePath(ticked.id))}>
              {t("openCard")}
            </a>
            <a className="tm-knapp" href={meetPath(ticked.meet)} onClick={linkClick(navigate, meetPath(ticked.meet))}>
              {ticked.name}
            </a>
          </div>
        </section>
      ) : null}
      <ErrorLine text={error} />
      {recent.length > 0 ? (
        <section aria-labelledby={`${id}-senast`}>
          <h2 id={`${id}-senast`} className="tm-overrubrik">
            {t("tapRecent")}
          </h2>
          <ul className="tm-kort cat-senast">
            {recent.map((vehicle) => (
              <li key={vehicle.id}>
                <a href={vehiclePath(vehicle.id)} onClick={linkClick(navigate, vehiclePath(vehicle.id))}>
                  {vehicle.picture ? (
                    <img className="cat-listbild" src={vehicle.picture.thumb_url} alt="" width={72} height={48} loading="lazy" decoding="async" />
                  ) : (
                    <span className="cat-listbild" aria-hidden="true" />
                  )}
                  <span className="cat-senasttext">
                    <strong>{title(t, vehicle)}</strong>
                    <span className="cat-under">{[t(`state_${vehicle.state}`), whereText(vehicle)].filter(Boolean).join(" · ")}</span>
                  </span>
                  <time dateTime={vehicle.trip?.at}>{clockText(t, language, vehicle.trip?.at ?? "")}</time>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <details className="cat-qrval">
        <summary className="tm-knapp">{t("tapQr")}</summary>
        <div className="tm-kort cat-avsnitt">
          <p>{t("tapQrHow")}</p>
          <form
            className="cat-rad"
            onSubmit={(event) => {
              event.preventDefault();
              if (uidFrom(text)) onOpen?.(uidFrom(text));
            }}
          >
            <label htmlFor={id}>{t("openTagLabel")}</label>
            <input id={id} className="tm-mono" value={text} spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="tm-knapp" disabled={!uidFrom(text)}>
              {t("open")}
            </button>
          </form>
        </div>
      </details>
      {simulated && account ? (
        <section className="tm-kort cat-avsnitt" aria-labelledby="sim-rubrik">
          <h2 id="sim-rubrik">{t("simulatedTitle")}</h2>
          <p className="cat-under">{t("simulatedIntro")}</p>
          <button type="button" className="tm-knapp" onClick={onSimulated}>
            {t("newSimulated")}
          </button>
        </section>
      ) : null}
    </div>
  );
}

export function TapPage({ ctx, account, simulated }: { ctx: Ctx; account: Account | null; simulated: boolean }) {
  const { t, navigate } = ctx;
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reader] = useState<Reader>(readerHere);
  const [recent, setRecent] = useState<Vehicle[]>([]);
  const [ticked, setTicked] = useState<Ticked | null>(null);
  const stop = useRef<AbortController | null>(null);
  /** A tag held still is read over and over: one at a time. */
  const busy = useRef(false);

  const readRecent = () => {
    if (account) api.vehicles().then((list) => setRecent(lastTapped(list.vehicles)), () => setRecent([]));
  };

  /** At the meet the vehicle is ticked in the pack list. Otherwise the tag's own page answers. */
  const tapped = async (serial: string) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      const now = account ? tripStepNow(await api.trips()) : null;
      const answer = now ? await api.tapInTrip(now.trip.id, serial, now.step) : null;
      if (now && answer?.outcome === "ticked" && answer.vehicle_id) {
        setTicked({ id: answer.vehicle_id, title: answer.title ?? t("draftTitle"), step: now.step, meet: now.trip.id, name: now.trip.name });
        readRecent();
        return;
      }
    } catch {
      // The meet did not answer: the tag's page still opens the card.
    } finally {
      busy.current = false;
    }
    stop.current?.abort();
    setScanning(false);
    navigate?.(tagPagePath(serial));
  };

  const start = async () => {
    setError(null);
    const controller = new AbortController();
    stop.current = controller;
    setScanning(true);
    try {
      await scan((serial) => void tapped(serial), controller.signal, () => setError(t("tapReadError")));
    } catch {
      setScanning(false);
      setError(t("tapNoNfcAllowed"));
    }
  };

  useEffect(() => {
    let gone = false;
    if (reader === "nfc") {
      void nfcAllowed().then((allowed) => {
        if (allowed && !gone && !stop.current) void start();
      });
    }
    readRecent();
    return () => {
      gone = true;
      stop.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  return (
    <TapView
      ctx={ctx}
      account={account}
      simulated={simulated}
      reader={reader}
      scanning={scanning}
      recent={recent}
      ticked={ticked}
      error={error}
      onStart={() => void start()}
      onStop={() => {
        stop.current?.abort();
        setScanning(false);
      }}
      onSimulated={async () => {
        try {
          const tag = await api.newSimulated();
          navigate?.(tagPagePath(tag.uid));
        } catch (failure) {
          setError(problemText(t, failure));
        }
      }}
      onOpen={(uid) => navigate?.(tagPagePath(uid))}
    />
  );
}
