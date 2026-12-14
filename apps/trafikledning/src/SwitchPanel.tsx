import type { Hub } from "@trainmeet/hubben";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { api, Problem, type Now, type Package, type PlanVersion, type SwitchPreview } from "./api";
import { newer, sameSelection, Versionsbyte } from "./Versionsbyte";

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
    say(error instanceof Problem ? error.message : "Det gick inte att nå Hubben.");
    if (error instanceof Problem && (error.status === 401 || error.status === 403)) {
      active.current = false;
      setDenied(true);
      void readInfo();
    }
  }, [say, readInfo]);

  useLayoutEffect(() => {
    active.current = true;
    let read = 0;
    const poll = async () => {
      const ticket = ++read;
      try {
        const list = await api.versions(now.meet_id);
        if (ticket === read) setVersions(list.filter((v) => v.meet === now.meet_id));
      } catch (error) {
        if (ticket !== read) return;
        setVersions(null);
        if (error instanceof Problem && (error.status === 401 || error.status === 403)) fail(error);
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (!active.current) return;
      void readInfo();
      void poll();
    }, 15000);
    return () => {
      read++;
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
        say("Träffen har ändrats. Granska bytet på nytt.");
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

  if (denied || !now.switch_revision) return null;
  const waiting = now.switch && { revision: now.switch_revision, version: now.switch.version, waits_for: now.switch.waits_for ?? [] };
  return (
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
  );
}
