import { one, tr } from "./i18n";
import type { Draft } from "./api";
import { Facts, levels, plural } from "./data";

// Importrapporten i Data › Underlag (IMPORT-01, import 7): the level the meet's sources reach,
// what each source gave, what more than one source says, and what would raise the level.

const things = () => [
  ["place", tr("driftplats"), tr("driftplatser")],
  ["section", tr("sträcka"), tr("sträckor")],
  ["train", one("tåg"), tr("tåg")],
  ["call", one("tågbesök"), tr("tågbesök")],
  ["duty", one("köruppdrag"), tr("köruppdrag")],
  ["turn", one("omlopp"), tr("omlopp")],
  ["shunting", one("växlingsuppdrag"), tr("växlingsuppdrag")],
] as const;

const together = (parts: string[]): string | null =>
  parts.length > 1 ? tr("{0} och {1}", parts.slice(0, -1).join(", "), parts.at(-1)) : (parts[0] ?? null);

/** The draft's rows that pass, counted by kind: "31 driftplatser, 17 sträckor och 228 tåg". */
function counted(pkg: Draft["package"], passes: (ref: string) => boolean): string | null {
  const ids: Record<(ReturnType<typeof things>)[number][0], string[]> = {
    place: (pkg?.places ?? []).map((place) => place.id),
    section: (pkg?.sections ?? []).map((section) => section.id),
    train: (pkg?.trains ?? []).map((train) => train.id),
    call: (pkg?.trains ?? []).flatMap((train) => train.calls.map((call) => call.id)),
    duty: (pkg?.duties ?? []).map((duty) => duty.id),
    turn: (pkg?.turns ?? []).map((turn) => turn.id),
    shunting: (pkg?.shunting ?? []).map((task) => task.id),
  };
  return together(things().flatMap(([kind, one, many]) => {
    const count = ids[kind].filter((id) => passes(`${kind}:${id}`)).length;
    return count ? [plural(count, one, many)] : [];
  }));
}

/** What the source stands behind in the draft, or null when it gave nothing. */
export const gave = (draft: Pick<Draft, "package">, facts: Facts, source: string): string | null =>
  counted(draft.package, (ref) => facts.sources(ref).has(source));

/** What at least two of the meet's sources say. A change made in Planering is no source. */
export function agreedByMany(draft: Pick<Draft, "package" | "sources">, facts: Facts): string | null {
  const sources = (draft.sources ?? []).map((source) => source.id);
  return counted(draft.package, (ref) => {
    const said = facts.sources(ref);
    return sources.filter((id) => said.has(id)).length > 1;
  });
}

const NEXT: Record<number, string> = {
  get 1() { return tr("Lägg till banbilden: den visar sträckorna och platserna emellan."); },
  get 2() { return tr("Lägg till grafen: den ger stationernas följd på varje linje, kilometer och gångtider."); },
  get 3() { return tr("Lägg till planeringsfilen: den är facit och ger också köruppdrag, omlopp och växling."); },
};

/** What would raise the level, and what is derived and not yet confirmed. Null at the top. */
export function raises(draft: Pick<Draft, "facts">, level: number): string | null {
  const next = NEXT[level];
  if (!next) return null;
  const unsure = (draft.facts ?? []).filter((fact) => fact.certainty === "unsure").map((fact) => fact.ref);
  const sections = unsure.filter((ref) => ref.startsWith("section:")).length;
  const kinds = unsure.filter((ref) => ref.startsWith("place:") && ref.endsWith(".kind")).length;
  const left = together([
    ...(sections ? [plural(sections, tr("sträcka"), tr("sträckor"))] : []),
    ...(kinds ? [plural(kinds, tr("platstyp"), tr("platstyper"))] : []),
  ]);
  return left ? tr("{0} Härlett och inte bekräftat än: {1}.", next, left) : next;
}

/** The level's four steps, filled up to the one reached. */
export const Steg = ({ level, id }: { level: number; id?: string }) => (
  <div id={id} className="nivaer">
    {levels().map(([step, name]) => (
      <div key={step} className={step <= level ? "fylld" : undefined}>
        <i />
        {`${step} ${name}`}
      </div>
    ))}
  </div>
);

/** The meet's level over the sources. A station's outside belongs to its station, not the plan. */
export function Underlagsniva({ draft, facts }: { draft: Draft; facts: Facts }) {
  const plan = (draft.sources ?? []).filter((source) => source.kind !== "station_outside");
  if (!plan.length) return null;
  const level = Math.max(...plan.map((source) => source.level));
  const agreed = agreedByMany(draft, facts);
  return (
    <div id="plan-level" className="underlagsniva">
      <p className="overrubrik">{tr("Underlagsnivå {0} av {1}", level, levels().length)}</p>
      <Steg level={level} />
      <p>{raises(draft, level) ?? tr("Planeringsfilen är facit. Högre nivå finns inte.")}</p>
      {agreed && <p className="liten">{tr("Sägs av flera underlag: {0}.", agreed)}</p>}
    </div>
  );
}
