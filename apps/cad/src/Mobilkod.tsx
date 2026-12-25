// Fota med mobilen on the computer (#90, CAD1, CADMOB-12): the QR code that opens CAD in the phone
// without a new login, and the phone's progress as the computer follows it. From Ny modul it makes
// a new module; from a module's page a photo for that module. The code is used once and holds ten
// minutes; it ends when the page is left before a phone has used it, and Avsluta ends the phone's
// session too.
import { linkClick, type Navigate } from "@trainmeet/design";
import { useEffect, useRef, useState } from "react";
import { api, type MobileHandoff, type MobileStep, type Module, type PhotoJob } from "./api";
import { modulePath, photoPath } from "./routes";
import { t } from "./i18n";

const POLL_MS = 2000;

export const STEP_TEXT: Record<MobileStep, string> = {
  get start() { return t("0 Välj väg"); },
  get matt() { return t("1 Mått"); },
  get gavlar() { return t("2 Gavlar"); },
  get fota() { return t("3 Fota"); },
  get kontroll() { return t("4 Kontroll"); },
  get fraga() { return t("4b AI:n frågar"); },
  get klar() { return t("5 Klart"); },
};

function minutesLeft(until: string, now: number): number {
  return Math.max(0, Math.ceil((new Date(until).getTime() - now) / 60_000));
}

export type FollowProps = {
  handoff: MobileHandoff;
  module?: Module | null;
  job?: PhotoJob | null;
  now?: number;
  navigate?: Navigate;
  onNew?: () => void;
  onEnd?: () => void;
};

/** What the computer shows: the QR code while it waits, then where the phone is and what it made. */
export function MobileFollow({ handoff, module, job, now = Date.now(), navigate, onNew, onEnd }: FollowProps) {
  const { state } = handoff;
  if (state === "waiting") {
    return (
      <div className="cad-mobilkod" role="group" aria-label={t("QR-koden")}>
        {handoff.qr ? <img className="cad-qr" src={handoff.qr} alt={t("QR-kod till CAD i mobilen")} width={220} height={220} /> : null}
        <div>
          <p>
            <b>{t("Skanna koden med mobilens kamera.")}</b> {t("CAD öppnas i mobilens webbläsare, inloggad som du, utan ny inloggning.")}
          </p>
          <p className="cad-dampad">{t("Koden gäller en gång och i {minutesLeft} minuter till. Visa den inte för någon annan.", { minutesLeft: minutesLeft(handoff.expires_at, now) })}</p>
          {handoff.url ? (
            <details className="cad-mobillank">
              <summary>{t("Går det inte att skanna?")}</summary>
              <p className="cad-dampad">{t("Öppna adressen i mobilen, till exempel genom att skicka den till dig själv:")}</p>
              <a className="tm-mono" href={handoff.url} data-mobil-lank="">
                {handoff.url}
              </a>
            </details>
          ) : null}
          <p role="status" aria-live="polite">
            {t("Väntar på mobilen …")}
          </p>
        </div>
      </div>
    );
  }
  if (state === "expired") {
    return (
      <div className="cad-mobilkod" role="status">
        <p>{t("QR-koden har gått ut utan att någon mobil använt den.")}</p>
        <button type="button" className="tm-knapp primar" onClick={onNew}>
          {t("Visa en ny QR-kod")}
        </button>
      </div>
    );
  }
  const step = handoff.step ?? "start";
  const done = step === "klar" && module;
  const reading = job && (job.state === "queued" || job.state === "running");
  const ended = step === "klar" ? t("Mobilen är klar") : t("Mobilen är frånkopplad");
  return (
    <div className="cad-mobilkod cad-mobilfoljer" role="status" aria-live="polite">
      <p>
        <span className={state === "opened" ? "cad-tagg gron" : "cad-tagg"}>{state === "opened" ? t("Öppnad i mobilen") : ended}</span>{" "}
        <b>{t("Steg {v}", { v: STEP_TEXT[step] })}</b>
      </p>
      {module ? (
        <p>
          {module.name} · {module.number}
          {module.status === "approved" ? t(" · godkänd") : ""}
        </p>
      ) : null}
      {reading ? (
        <p>
          {t("Fotot läses av: {step} · {progress} %", { step: job.step, progress: job.progress })}
        </p>
      ) : null}
      {job?.state === "failed" ? <p>{t("Fotot gick inte att läsa av.")}</p> : null}
      {job?.state === "done" && state === "opened" && step !== "klar" ? <p>{t("Fotot är läst. Mobilen visar kontrollen.")}</p> : null}
      {done ? (
        <p className="cad-knapprad">
          {job && job.module === module.id ? (
            <a className="tm-knapp primar" href={photoPath(module.id, job.id)} onClick={linkClick(navigate, photoPath(module.id, job.id))}>
              {t("Foto och kontroll")}
            </a>
          ) : null}
          <a className="tm-knapp" href={modulePath(module.id)} onClick={linkClick(navigate, modulePath(module.id))}>
            {t("Öppna modulen")}
          </a>
        </p>
      ) : module ? (
        <p>
          <a href={modulePath(module.id)} onClick={linkClick(navigate, modulePath(module.id))}>
            {t("Följ modulen här")}
          </a>
        </p>
      ) : null}
      {state === "opened" ? (
        <button type="button" className="tm-knapp liten" onClick={onEnd}>
          {t("Avsluta i mobilen")}
        </button>
      ) : (
        <button type="button" className="tm-knapp liten" onClick={onNew}>
          {t("Visa en ny QR-kod")}
        </button>
      )}
    </div>
  );
}

type PanelProps = {
  module?: Module | null;
  navigate?: Navigate;
  start?: MobileHandoff;
  onBalanceChange?: () => void;
  onModuleChange?: (id: string) => void;
};

/** Fota med mobilen: the button, then the QR code and the phone followed. */
export function MobileHandoffPanel({ module = null, navigate, start, onBalanceChange, onModuleChange }: PanelProps) {
  const [handoff, setHandoff] = useState<MobileHandoff | null>(start ?? null);
  const [result, setResult] = useState<(Pick<MobileHandoff, "id" | "step" | "state" | "job"> & { module: Module }) | null>(null);
  const [job, setJob] = useState<PhotoJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const waiting = useRef<string | null>(null);
  waiting.current = handoff?.state === "waiting" ? handoff.id : null;

  // A code nobody used dies when the page is left.
  useEffect(
    () => () => {
      if (waiting.current) api.mobileCancel(waiting.current).catch(() => undefined);
    },
    [],
  );

  // Each status request finishes before the next one starts. The phone can change
  // steps in less time than it takes for a single response to reach the computer.
  const id = handoff?.id;
  const live = handoff?.state === "waiting" || handoff?.state === "opened";
  useEffect(() => {
    if (!id || !live) return;
    let stop = false;
    let pending = false;
    const timer = window.setInterval(async () => {
      setNow(Date.now());
      if (pending) return;
      pending = true;
      try {
        const found = await api.mobileStatus(id);
        if (stop) return;
        setHandoff((before) => {
          if (before?.id !== id || (before.state !== "waiting" && before.state !== "opened")) return before;
          // Only the waiting screen needs the one-use address.
          return found.state === "waiting" ? { ...found, url: before.url, qr: before.qr } : found;
        });
      } catch {
        // Keep the last status until the next poll.
      } finally {
        pending = false;
      }
    }, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [id, live]);

  // The last status can be the first time we see the result. Ending the phone
  // session must stop the status poll without cancelling this final read.
  const moduleId = handoff?.module;
  const jobId = handoff?.job ?? null;
  const step = handoff?.step ?? null;
  const state = handoff?.state;
  useEffect(() => {
    if (!id || !moduleId || (state !== "opened" && state !== "ended")) return;
    let stop = false;
    let timer = 0;
    let failures = 0;
    const follow = async () => {
      try {
        const photo = jobId ? await api.photoJob(jobId) : null;
        if (stop) return;
        setJob(photo);
        // Fetch the module after the job, so a finished reading includes its new version.
        const current = await api.module(moduleId);
        if (stop) return;
        setResult({ id, module: current, step, state, job: jobId });
        setError(null);
        failures = 0;
        if (photo?.state === "queued" || photo?.state === "running") timer = window.setTimeout(follow, POLL_MS);
      } catch {
        if (stop) return;
        if (++failures < 3) timer = window.setTimeout(follow, POLL_MS);
        else setError(t("Kunde inte hämta det senaste från mobilen. Öppna modulen igen i biblioteket."));
      }
    };
    void follow();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [id, moduleId, jobId, step, state]);

  useEffect(() => {
    if (job?.state === "done" || job?.state === "failed") onBalanceChange?.();
  }, [job?.id, job?.state, job?.cost, onBalanceChange]);

  // Never turn the previous step's draft into a link labelled with the final step.
  const followed = result && result.id === id && result.step === step && result.state === state &&
    result.job === jobId && result.module.id === moduleId ? result.module : null;

  // Only re-read the bound module card and its history when the version or approval changes.
  const followedId = result?.module.id;
  useEffect(() => {
    if (followedId && followedId === module?.id) onModuleChange?.(followedId);
  }, [followedId, result?.module.version, result?.module.status, module?.id, onModuleChange]);

  const make = () => {
    setBusy(true);
    setError(null);
    setJob(null);
    setResult(null);
    api.mobileHandoff(module?.id ?? null).then(
      (made) => {
        setBusy(false);
        setHandoff(made);
        setNow(Date.now());
      },
      (failure: unknown) => {
        setBusy(false);
        setError(failure instanceof Error ? failure.message : t("Något gick fel. Försök igen."));
      },
    );
  };
  const end = () => {
    if (!handoff) return;
    api.mobileCancel(handoff.id).then(
      (ended) => setHandoff((current) => current?.id === ended.id ? { ...ended, url: null, qr: null } : current),
      () => undefined,
    );
  };

  return (
    <div className="cad-mobilpanel">
      {handoff ? (
        <MobileFollow handoff={handoff} module={followed} job={job?.id === jobId ? job : null} now={now} navigate={navigate} onNew={make} onEnd={end} />
      ) : (
        <button type="button" className="tm-knapp primar" disabled={busy} onClick={make}>
          {busy ? t("Gör QR-koden …") : module ? t("Fota med mobilen") : t("Visa QR-koden")}
        </button>
      )}
      {error ? (
        <p className="cad-fel" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
