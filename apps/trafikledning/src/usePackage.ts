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
    let request: AbortController | undefined;
    let timer: number;
    const retry = (delay: number) => {
      setResult({ key, pkg: null });
      timer = window.setTimeout(read, delay);
    };
    const read = async () => {
      const current = new AbortController();
      request = current;
      // The clock can still be live when a package stalls, even mid-body.
      // Bound the entire read and never let a late answer replace the retry.
      timer = window.setTimeout(() => {
        current.abort();
        retry(1000);
      }, 8000);
      const found = await api.package(revision, current.signal).catch(() => null);
      if (current.signal.aborted) return;
      window.clearTimeout(timer);
      if (found?.meet?.id === meet && Array.isArray(found.places) && found.places.length) {
        setResult({ key, pkg: found });
      } else {
        retry(10000);
      }
    };
    void read();
    return () => {
      request?.abort();
      window.clearTimeout(timer);
    };
  }, [key, meet, revision]);

  const current = result?.key === key ? result : null;
  return { pkg: current?.pkg ?? null, failed: current?.pkg === null };
}
