import { tr } from "./i18n";
import { useEffect, useState } from "react";
import { planning, type Version, type VersionComparison } from "./api";

// #441. Never put yesterday's totals under a new version number. The proposal
// queue and the live overlays in Nu are not part of either frozen snapshot.
type Result = { key: string; answer: VersionComparison | null };

type Counts = VersionComparison["places"];

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const counts = (d: Counts) => !!d && typeof d === "object" && !Array.isArray(d) &&
  [d.added, d.changed, d.removed].every(n => n === undefined || count(n));
const labels = (values: string[]) => Array.isArray(values) && values.every(s => typeof s === "string" && !!s.trim());

// An omitted counter inside a Difference means zero. A missing Difference
// or train list is an incomplete answer and must never look like zero changes.
export function readableChanges(answer: VersionComparison): boolean {
  return count(answer.times) && count(answer.tracks) && counts(answer.places) && counts(answer.sections)
    && [answer.added_trains, answer.removed_trains, answer.other_trains, answer.phones, answer.other].every(labels);
}

export function useComparison(meet: string, version: Version | undefined, revision?: number) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const number = version?.number;
  const key = JSON.stringify([meet, revision, number, version?.checksum, attempt]);
  useEffect(() => {
    if (revision === undefined || number === undefined) return;
    const request = new AbortController();
    const show = (answer: VersionComparison | null) => {
      if (request.signal.aborted) return;
      window.clearTimeout(timer);
      setResult({ key, answer });
    };
    const timer = window.setTimeout(() => {
      show(null);
      request.abort();
    }, 10_000);
    void planning.comparison(meet, number, request.signal).then(show, () => show(null));
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [key, meet, number, revision]);
  const answer = result?.key === key ? result.answer : undefined;
  const mismatch = !!answer && (answer.meet !== meet || answer.number !== number ||
    answer.checksum !== version?.checksum || answer.revision !== revision);
  const checked = mismatch ? undefined : answer && !readableChanges(answer) ? null : answer;
  return { answer: checked, mismatch, retry: () => retry(x => x + 1) };
}

const sum = (d: VersionComparison["places"]) => (d.added ?? 0) + (d.changed ?? 0) + (d.removed ?? 0);

function Row({ title, value }: { title: string; value: number | string[] }) {
  const list = typeof value === "number" ? [] : value;
  return (
    <div>
      <dt>{title}
        {list.length > 0 && (list.length <= 4 ? <span>{list.join(", ")}</span> :
          <details><summary>{tr("Visa alla")}</summary>{list.join(", ")}</details>)}
      </dt>
      <dd>{typeof value === "number" ? value : value.length}</dd>
    </div>
  );
}

export function Differences({ result, review, busy }: {
  result: ReturnType<typeof useComparison>;
  review?: () => void;
  busy: boolean;
}) {
  const { answer, mismatch, retry } = result;
  if (mismatch) return (
    <div className="att-kolla">
      <p role="status">{tr("Jämförelsen gäller ett annat underlag. Granska utkastet igen före publicering.")}</p>
      <button type="button" disabled={busy} onClick={review}>{tr("Hämta versioner och utkast")}</button>
    </div>
  );
  if (answer === null) return (
    <div className="att-kolla">
      <p role="status">{tr("Det gick inte att jämföra med den här versionen.")}</p>
      <button type="button" onClick={retry}>{tr("Försök jämföra igen")}</button>
    </div>
  );
  if (!answer) return <p className="liten" role="status">{tr("Jämför utkastet …")}</p>;
  const layout = sum(answer.places) + sum(answer.sections);
  return (
    <div className="versionsinnehall jamforelse">
      <dl>
        <Row title={tr("Ändrade tider")} value={answer.times} />
        <Row title={tr("Ändrade spår")} value={answer.tracks} />
        <Row title={tr("Nya tåg")} value={answer.added_trains} />
        <Row title={tr("Tåg som utgår")} value={answer.removed_trains} />
        {answer.other_trains.length > 0 && <Row title={tr("Andra ändringar på tåg")} value={answer.other_trains} />}
        <Row title={tr("Sträckor eller driftplatser")} value={layout} />
        <Row title={tr("Telefonnummer")} value={answer.phones} />
        {answer.other.length > 0 && <Row title={tr("Övriga ändringar")} value={answer.other} />}
      </dl>
      <p className="liten">{tr("Tider och spår räknas per tågbesök. Väntande förslag ingår inte.")}</p>
    </div>
  );
}
