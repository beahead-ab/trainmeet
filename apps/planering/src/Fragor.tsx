// Importens frågor i Data › Kontroll (IMPORT-02, bilagan Importen avsnitt 7): grouped by their
// cause, each alternative with where it comes from, and the file to open. The hub asks and
// keeps the answer (contracts/planning.py Question); this only shows it.
import { planning, type Draft } from "./api";
import { CERTAINTY, sourceKind, type Fact, type Facts, type Origin, type Package, type Question } from "./data";
import { t } from "./i18n";

/** The causes in the order the planner answers them: what the plan says, the station, CAD. */
const causeLabels = (): [cause: string, label: string][] => [
  ["train_type", t("Tågslag")],
  ["list_row", t("Stationslistor som säger olika")],
  ["station_part", t("Stationens delar")],
  ["station_track", t("Spår i stationen")],
  ["cad_place", t("Driftplatser i anläggningen")],
  ["cad_section", t("Sträckor i anläggningen")],
  ["cad_tracks", t("Antal spår")],
];

/** A cause this page does not know keeps its questions together under Övrigt. */
export const causeText = (cause: string) => causeLabels().find(([key]) => key === cause)?.[1] ?? t("Övrigt");

const rank = (cause: string) => {
  const at = causeLabels().findIndex(([key]) => key === cause);
  return at < 0 ? causeLabels().length : at;
};

/** The questions with those of one cause together, each group in the hub's order. */
export const byCause = (questions: readonly Question[]): Question[] =>
  [...questions].sort((a, b) => rank(a.cause) - rank(b.cause));

/** The places a question is about: its place, its visit's, or the ends of its section. */
export function questionPlaces(question: Question, pkg: Pick<Package, "places" | "sections" | "trains">): string[] {
  const found = new Set<string>();
  for (const ref of question.refs ?? []) {
    for (const place of pkg.places) if (ref === `place:${place.id}` || ref.startsWith(`place:${place.id}.`)) found.add(place.id);
    if (ref.startsWith("call:")) {
      const visit = pkg.trains?.flatMap((train) => train.calls).find((call) => ref === `call:${call.id}`);
      if (visit) found.add(visit.place);
    }
    for (const section of pkg.sections ?? []) {
      if (ref !== `section:${section.id}` && !ref.startsWith(`section:${section.id}.`)) continue;
      found.add(section.place_a);
      found.add(section.place_b);
    }
  }
  return [...found];
}

/** What the plan knows about the things a question is about, with their sources. */
export const questionFacts = (question: Question, facts: Facts): Fact[] =>
  (question.refs ?? []).flatMap((ref) => {
    const own = facts.byRef.get(ref);
    return facts.of(ref).length ? facts.of(ref) : own ? [own] : [];
  });

type Sources = { admin: boolean; meet: string; sources: Draft["sources"] };

/** Where something stands: the source's tag, its file, and the page, row or cell in it. The
 * file as it came is only for the administrator, so a reader sees its name. */
export function Kalla({ origin, admin, meet, sources, field = "", note }: Sources & { origin: Origin; field?: string; note?: string | null }) {
  const [tag, kind] = sourceKind(origin, sources);
  const source = (sources ?? []).find((item) => item.id === origin.source);
  const name = source && (admin ? <a href={planning.sourceFile(meet, source.id)}>{source.filename}</a> : source.filename);
  return (
    <>
      <span className={`kalla ${kind}`.trim()}>{tag}</span>
      <span>
        {name}
        {name ? " · " : ""}
        {origin.at + field}
        {note && <span className="liten block">{note}</span>}
      </span>
    </>
  );
}

/** Varifrån: every source of a thing and its fields, and how sure each is (IMPORT-03). */
export function Varifran({ items, base, ...from }: Sources & { items: readonly Fact[]; base: string }) {
  if (!items.length) return null;
  return (
    <div className="varifran">
      <p className="overrubrik">{t("Varifrån")}</p>
      <ul>
        {items.flatMap((item) =>
          item.origins.map((origin, index) => {
            const name = item.ref.startsWith(base + ".") ? item.ref.slice(base.length + 1) : "";
            const field = !name ? "" : ` (${name === "default_tracks" ? t("standardspår") : name})`;
            return (
              <li key={`${item.ref}-${index}`}>
                <Kalla origin={origin} field={field} note={item.note} {...from} />
                <span className={`pill ${item.certainty}`}>{CERTAINTY[item.certainty]}</span>
              </li>
            );
          }),
        )}
      </ul>
    </div>
  );
}

/** One question: its cause, the alternatives and where each comes from. */
export function FragaKort({
  question,
  saving,
  onAnswer,
  ...from
}: Sources & { question: Question; saving: boolean; onAnswer: (question: string, value: string) => void }) {
  const alternatives = question.alternatives ?? [];
  const known = alternatives.filter((alternative) => alternative.origins?.length);
  return (
    <div className="att-kolla">
      <b>▲ {causeText(question.cause)}</b>
      <p>{question.message}</p>
      <div className="svar">
        {alternatives.map((alternative) =>
          from.admin ? (
            <button key={alternative.value} type="button" disabled={saving} aria-pressed={question.answer === alternative.value} onClick={() => onAnswer(question.id, alternative.value)}>
              {alternative.label}
            </button>
          ) : question.answer === alternative.value ? (
            <b key={alternative.value}>{alternative.label}</b>
          ) : null,
        )}
      </div>
      {known.length > 0 && (
        <dl className="svarskallor">
          {known.map((alternative) => (
            <div key={alternative.value}>
              <dt>{alternative.label}</dt>
              {(alternative.origins ?? []).map((origin, index) => (
                <dd key={index}>
                  <Kalla origin={origin} {...from} />
                </dd>
              ))}
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
