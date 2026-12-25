import type { Hub } from "@trainmeet/hubben";
import { useLayoutEffect, useRef, useState } from "react";
import { api, Problem, type Automation, type AutomationSettings, type ChangePlace, type DaySettings, type PlacePhone } from "./api";
import type { Page } from "./App";
import { t } from "./i18n";

// Each visit has its own identity, even after going A → B → A. A clock tick
// leaves it intact. An old answer must never initiate another write.
type Visit = {
  revision: number;
  writing: number;
  fail: (error: unknown) => void;
};

export function useMeetSettings(page: Page, { admin, owner, info, now, readInfo, readNow, say }: Hub) {
  const run = now?.run_key;
  const scope = JSON.stringify([now?.meet_id, now?.version, run, admin, owner, info?.person, info?.logged_in, info?.meet_role, info?.may_run]);
  const active = admin && !!now && (page === "nu" || page === "logg" || page === "klienter" || page === "installningar");
  const current = useRef<Visit | null>(null);
  const [denied, setDenied] = useState(false);
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [phones, setPhones] = useState<PlacePhone[] | null>(null);

  useLayoutEffect(() => {
    setAutomation(null);
    setPhones(null);
    setDenied(false);
    if (!active) return;

    const visit: Visit = {
      revision: 0,
      writing: 0,
      fail(error) {
        if (visit !== current.current) return;
        say(error instanceof Problem ? error.message : t("Det gick inte att nå Hubben."));
        if (error instanceof Problem && error.status === 412) void readNow();
        if (error instanceof Problem && (error.status === 401 || error.status === 403)) {
          current.current = null;
          setDenied(true);
          setAutomation(null);
          setPhones(null);
          void readInfo();
        }
      },
    };
    current.current = visit;
    // Logg shares Ångra tidshopp with Nu. It needs no automation polling.
    if (page === "logg") return () => { current.current = null; };
    let pending = false;
    const poll = async () => {
      if (pending || visit.writing || visit !== current.current) return;
      pending = true;
      const revision = visit.revision;
      try {
        const answer = await api.automation(run);
        if (visit === current.current && revision === visit.revision) setAutomation(answer);
      } catch (error) {
        if (visit === current.current && revision === visit.revision) {
          setAutomation(null);
          if (error instanceof Problem && [401, 403, 412].includes(error.status)) visit.fail(error);
        }
      } finally {
        pending = false;
      }
    };
    void poll();
    if (page === "installningar") {
      void api.phones(run).then((rows) => {
        if (visit === current.current) setPhones(rows);
      }, visit.fail);
    }
    const timer = window.setInterval(poll, 3000);
    return () => {
      current.current = null;
      window.clearInterval(timer);
    };
  }, [scope, run, active, page, readInfo, readNow, say]);

  const changeAutomation = async (send: () => Promise<Automation>) => {
    const visit = current.current;
    if (!visit) return false;
    const revision = ++visit.revision;
    visit.writing++;
    try {
      const answer = await send();
      if (visit !== current.current || revision !== visit.revision) return false;
      setAutomation(answer);
      say("");
      return true;
    } catch (error) {
      if (revision === visit.revision) visit.fail(error);
      return false;
    } finally {
      visit.writing--;
    }
  };

  const onPhones = async (changes: PlacePhone[]) => {
    const visit = current.current;
    if (!visit) return;
    try {
      for (const change of changes) {
        const rows = await api.setPhone(change, run);
        if (visit !== current.current) return;
        setPhones(rows);
      }
      say("");
    } catch (error) {
      visit.fail(error);
    }
  };

  const onControl = async (send: () => Promise<unknown>) => {
    const visit = current.current;
    if (!visit) return;
    try {
      await send();
      if (visit !== current.current) return;
      say("");
      await readNow();
    } catch (error) {
      visit.fail(error);
    }
  };

  return {
    scope, denied, automation, phones, onControl, onPhones,
    onDay: (settings: DaySettings) => onControl(() => api.daySettings(settings, run)),
    onAutomation: (settings: AutomationSettings) => changeAutomation(() => api.setAutomation(settings, run)),
    onPlace: (change: ChangePlace) => changeAutomation(() => api.changePlace(change, run)),
  };
}
