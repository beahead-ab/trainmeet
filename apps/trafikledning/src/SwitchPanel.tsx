import { leaderSilent, publicationOf, type Hub } from "@trainmeet/hubben";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { api, Problem, type Now, type Package, type PlanVersion, type SwitchPreview } from "./api";
import { newer, sameSelection, VersionNote, Versionsbyte } from "./Versionsbyte";
import { t } from "./i18n";

// One instance per visit, account, running version and pending decision (#474).
// Invalidate outstanding reads and writes before the next panel can be used.
export function SwitchPanel({ now, pkg, hub }: { now: Now; pkg: Package | null; hub: Hub }) {
  const { readInfo, readNow, say } = hub;
  const [versions, setVersions] = useState<PlanVersion[] | null>(null);
  const [preview, setPreview] = useState<SwitchPreview | null>(null);
  const [denied, setDenied] = useState(false);
  const active = useRef(false);
  const writing = useRef(false);
  const request = useRef(0);
  const target = newer(versions, now.version).at(-1)?.number;

  const fail = useCallback((error: unknown) => {
    say(error instanceof Problem ? error.message : t("Det gick inte att nå Hubben."));
    if (error instanceof Problem && (error.status === 401 || error.status === 403)) {
      active.current = false;
      setDenied(true);
      void readInfo();
    }
  }, [say, readInfo]);

  useLayoutEffect(() => {
    active.current = true;
    let read: AbortController | undefined;
    const poll = async () => {
      read?.abort();
      const current = read = new AbortController();
      const timeout = window.setTimeout(() => {
        if (!current.signal.aborted) setVersions(null);
        current.abort();
      }, 10_000);
      try {
        const list = await api.versions(now.meet_id, current.signal);
        if (!current.signal.aborted) setVersions(list.filter((v) => v.meet === now.meet_id));
      } catch (error) {
        if (current.signal.aborted) return;
        setVersions(null);
        if (error instanceof Problem && (error.status === 401 || error.status === 403)) fail(error);
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (!active.current) return;
      void readInfo();
      void poll();
    }, 15000);
    return () => {
      read?.abort();
      active.current = false;
      request.current++;
      window.clearInterval(timer);
    };
  }, [now.meet_id, readInfo, fail]);

  useLayoutEffect(() => {
    request.current++;
    setPreview(null);
  }, [target]);

  const inspect = async (version: number | null, drop?: string[]) => {
    const ticket = ++request.current;
    // Keep focus on the choice while the hub checks the remaining changes.
    if (!drop) setPreview(null);
    if (!active.current || writing.current || version === null || version !== target) return;
    try {
      const result = await api.switchPreview(version, drop);
      if (ticket !== request.current) return;
      if (result.revision === now.switch_revision && result.version === version &&
          (!drop || (result.drop && sameSelection(result.drop, drop)))) {
        setPreview(result);
        say("");
      } else {
        setPreview(null);
        say(t("Träffen har ändrats. Granska bytet på nytt."));
        void readNow();
      }
    } catch (error) {
      if (ticket === request.current) {
        setPreview(null);
        fail(error);
      }
    }
  };

  const decide = async (work: () => Promise<unknown>) => {
    if (!active.current || writing.current) return;
    writing.current = true;
    request.current++;
    setPreview(null);
    try {
      await work();
      if (active.current) say("");
    } catch (error) {
      if (active.current) fail(error);
    } finally {
      if (active.current) await readNow();
      writing.current = false;
    }
  };

  if (denied) return null;
  // Followers and locked runs can read the planner's message without receiving controls.
  const canSwitch = now.switch_revision && !now.leader && !now.locked;
  const confirmed = hub.nowStatus === "stale" || leaderSilent(now);
  const waiting = now.switch && now.switch_revision && { revision: now.switch_revision, version: now.switch.version, waits_for: now.switch.waits_for ?? [] };
  const running = versions?.find(v => v.number === now.version);
  return (
    <>
      {running && publicationOf(running)?.change_note && (
        <section className="kort" aria-labelledby="running-note">
          <h2 id="running-note">{t("{v} v{number} · från Planering", { v: confirmed ? t("Senast bekräftad") : t("Kör"), number: running.number })}</h2>
          <VersionNote version={running} />
        </section>
      )}
      {canSwitch && (
        <Versionsbyte
          key={target}
          now={now}
          pkg={pkg}
          versions={versions}
          preview={preview}
          onPreview={(version, drop) => void inspect(version, drop)}
          onSwitch={(decision) => void decide(() => api.switchVersion(decision))}
          onForce={() => { if (waiting) void decide(() => api.forceSwitch(waiting)); }}
          onCallOff={() => { if (waiting) void decide(() => api.callOffSwitch(waiting)); }}
        />
      )}
    </>
  );
}
