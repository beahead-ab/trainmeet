import { tr } from "./i18n";
import { useEffect, useState } from "react";
import { publicationOf } from "@trainmeet/hubben";
import { planning, type Version } from "./api";

type Details = NonNullable<Version["publication"]>;
type Report = { meet_id: string; version: number; leader: NonNullable<Version["reported_by"]>; withdrawn: boolean };
type History = {
  source: Version[];
  details: Map<Version, Details>;
  report?: Report;
};

function confirmed(meet: string, rows: Version[], versions: Version[], onOutdated?: (list: Version[]) => void): Report | undefined {
  const reported = rows.filter(row => row.reported_by != null);
  const row = reported[0];
  if (!row || reported.length !== 1) return;
  const leader = row.reported_by;
  if (row.meet !== meet || !leader || typeof leader.hub_name !== "string" || !leader.hub_name.trim()
      || !Number.isSafeInteger(leader.silent) || leader.silent < 0 || !Number.isFinite(Date.parse(leader.heard))) return;
  const known = versions.find(v => v.meet === meet && v.number === row.number);
  if (!known || known.checksum !== row.checksum || (row.withdrawn && !known.withdrawn)) {
    onOutdated?.(versions);
    return;
  }
  return { meet_id: meet, version: row.number, leader, withdrawn: !!row.withdrawn };
}

// Recheck private data independently of the list the planner has reviewed.
// A role may expire while this page is open. A refresh must not move the
// Publicera button to another version, or change the draft behind the user.
export function usePublications(
  meet: string, versions: Version[] | null, allowed: boolean, askPi: boolean, onOutdated?: (list: Version[]) => void,
) {
  const [history, setHistory] = useState<History | null>(null);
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
        const rows = await planning.versions(meet, current.signal, askPi);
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
        const report = askPi ? confirmed(meet, rows, versions, onOutdated) : undefined;
        setHistory({ source: versions, details: found, report });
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
  }, [meet, versions, allowed, askPi, onOutdated]);
  const current = allowed && history?.source === versions ? history : null;
  return { history: current?.details, reported: askPi ? current?.report : undefined };
}

export function VersionDetails({ version, info }: { version: Version; info?: Details }) {
  return (
    <details className="versionshistorik">
      <summary>{info?.change_note ? tr("Vad har ändrats?") : tr("Kontroll")}</summary>
      {info?.change_note && <p>{info.change_note}</p>}
      <dl>
        <dt>{tr("Konflikter")}</dt><dd>{version.conflicts ?? 0}</dd>
        <dt>{tr("Iakttagelser")}</dt><dd>{version.observations ?? 0}</dd>
        <dt>{tr("Kontrollsumma")}</dt><dd className="kod" title={version.checksum}>{version.checksum.slice(0, 12)}</dd>
      </dl>
    </details>
  );
}
