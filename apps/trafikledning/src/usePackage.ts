import { useEffect, useState } from "react";
import { api, type Now, type Package } from "./api";

/** Match the line to the trains before displaying station names. A version
 * switch can happen between the two GETs, even in the same meet (#567). */
export function usePackage(now: Now | null, scope = "") {
  const [result, setResult] = useState<{ key: string; pkg: Package | null } | null>(null);
  const meet = now?.meet_id;
  const revision = now?.switch_revision;
  const key = now ? JSON.stringify([scope, meet, now.version, revision,
    (now.changes ?? []).map(change => [change.change_id, change.status])]) : null;

  useEffect(() => {
    setResult(null);
    if (!key || !meet) return;
    let active = true;
    let timer: number | undefined;
    const read = async () => {
      try {
        const found = await api.package(revision);
        if (!active) return;
        if (found?.meet?.id === meet) {
          setResult({ key, pkg: found });
          return;
        }
      } catch {
        if (!active) return;
      }
      setResult({ key, pkg: null });
      timer = window.setTimeout(read, 10000);
    };
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, meet, revision]);

  const current = result?.key === key ? result : null;
  return { pkg: current?.pkg ?? null, failed: current?.pkg === null };
}
