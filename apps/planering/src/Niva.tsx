import type { Draft } from "./api";
import { Facts, levelLabels, plural } from "./data";
import { t } from "./i18n";

// Importrapporten i Data › Underlag (IMPORT-01, import 7): the level the meet's sources reach,
// what each source gave, what more than one source says, and what would raise the level.

const thingLabels = () => [
  ["place", t("driftplats"), t("driftplatser")],
  ["section", t("sträcka"), t("sträckor")],
  ["train", t("tåg"), t("tåg")],
  ["call", t("tågbesök"), t("tågbesök")],
  ["duty", t("köruppdrag"), t("köruppdrag")],
  ["turn", t("omlopp"), t("omlopp")],
  ["shunting", t("växlingsuppdrag"), t("växlingsuppdrag")],
] as const;

const together = (parts: string[]): string | null =>
  parts.length > 1 ? t("{v} och {v2}", { v: parts.slice(0, -1).join(", "), v2: parts.at(-1) ?? "" }) : (parts[0] ?? null);

/** The draft's rows that pass, counted by kind: "31 driftplatser, 17 sträckor och 228 tåg". */
function counted(pkg: Draft["package"], passes: (ref: string) => boolean): string | null {
  const ids: Record<ReturnType<typeof thingLabels>[number][0], string[]> = {
    place: (pkg?.places ?? []).map((place) => place.id),
    section: (pkg?.sections ?? []).map((section) => section.id),
    train: (pkg?.trains ?? []).map((train) => train.id),
    call: (pkg?.trains ?? []).flatMap((train) => train.calls.map((call) => call.id)),
    duty: (pkg?.duties ?? []).map((duty) => duty.id),
    turn: (pkg?.turns ?? []).map((turn) => turn.id),
    shunting: (pkg?.shunting ?? []).map((task) => task.id),
  };
  return together(thingLabels().flatMap(([kind, one, many]) => {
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
  get 1() { return t("Lägg till banbilden: den visar sträckorna och platserna emellan."); },
  get 2() { return t("Lägg till grafen: den ger stationernas följd på varje linje, kilometer och gångtider."); },
  get 3() { return t("Lägg till planeringsfilen: den är facit och ger också köruppdrag, omlopp och växling."); },
};

/** What would raise the level, and what is derived and not yet confirmed. Null at the top. */
export function raises(draft: Pick<Draft, "facts">, level: number): string | null {
  const next = NEXT[level];
  if (!next) return null;
  const unsure = (draft.facts ?? []).filter((fact) => fact.certainty === "unsure").map((fact) => fact.ref);
  const sections = unsure.filter((ref) => ref.startsWith("section:")).length;
  const kinds = unsure.filter((ref) => ref.startsWith("place:") && ref.endsWith(".kind")).length;
  const left = together([
    ...(sections ? [plural(sections, t("sträcka"), t("sträckor"))] : []),
    ...(kinds ? [plural(kinds, t("platstyp"), t("platstyper"))] : []),
  ]);
  return left ? t("{next} Härlett och inte bekräftat än: {left}.", { next, left }) : next;
}

/** The level's four steps, filled up to the one reached. */
export const Steg = ({ level, id }: { level: number; id?: string }) => (
  <div id={id} className="nivaer">
    {levelLabels().map(([step, name]) => (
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
      <p className="overrubrik">{t("Underlagsnivå {level} av {levels}", { level, levels: levelLabels().length })}</p>
      <Steg level={level} />
      <p>{raises(draft, level) ?? t("Planeringsfilen är facit. Högre nivå finns inte.")}</p>
      {agreed && <p className="liten">{t("Sägs av flera underlag: {agreed}.", { agreed })}</p>}
    </div>
  );
}
