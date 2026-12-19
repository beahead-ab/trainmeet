import { useEffect, useState } from "react";
import { publicationOf } from "@trainmeet/hubben";
import { planning, type Version } from "./api";

type Details = NonNullable<Version["publication"]>;

// Recheck private data independently of the list the planner has reviewed.
// A role may expire while this page is open. A refresh must not move the
// Publicera button to another version, or change the draft behind the user.
export function usePublications(meet: string, versions: Version[] | null, allowed: boolean) {
  const [history, setHistory] = useState<Map<Version, Details> | null>(null);
  useEffect(() => {
    if (!allowed || !versions?.length) {
      setHistory(null);
      return;
    }
    let request: AbortController | undefined;
    const read = async () => {
      request?.abort();
      const current = request = new AbortController();
      const timer = setTimeout(() => {
        if (request === current) setHistory(null);
        current.abort();
      }, 10_000);
      try {
        const rows = await planning.versions(meet, current.signal);
        if (current.signal.aborted) return;
        const indexed = new Map(rows.map(v => [v.number, v]));
        const found = new Map<Version, Details>();
        for (const version of versions) {
          const row = indexed.get(version.number);
          const info = publicationOf(row);
          if (info && row?.meet === meet && version.meet === meet && row.checksum === version.checksum) {
            found.set(version, info);
          }
        }
        setHistory(found);
      } catch {
        if (request === current) setHistory(null);
      } finally {
        clearTimeout(timer);
      }
    };
    const refresh = () => void read();
    refresh();
    const interval = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      request?.abort();
      request = undefined;
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [meet, versions, allowed]);
  return allowed ? history : null;
}

export function VersionDetails({ version, info }: { version: Version; info?: Details }) {
  return (
    <details className="versionshistorik">
      <summary>{info?.change_note ? "Vad har ändrats?" : "Kontroll"}</summary>
      {info?.change_note && <p>{info.change_note}</p>}
      <dl>
        <dt>Konflikter</dt><dd>{version.conflicts ?? 0}</dd>
        <dt>Iakttagelser</dt><dd>{version.observations ?? 0}</dd>
        <dt>Kontrollsumma</dt><dd className="kod" title={version.checksum}>{version.checksum.slice(0, 12)}</dd>
      </dl>
    </details>
  );
}
