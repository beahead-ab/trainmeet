import { tr } from "./i18n";
import type { AddSections, Draft } from "./api";
import type { Package, Place, Section } from "./data";

type Review = { legs: Place[][]; error?: string };

// The same boundary as Drift. Even an unmanned station clears automatically.
// A halt or industry divides the physical path without starting a new clearance.
export function reviewPath(pkg: Package, ids: string[]): Review {
  if (ids.some(id => !id) || ids.length < 2) return { legs: [] };
  const byId = new Map(pkg.places.map(p => [p.id, p]));
  const path = ids.map(id => byId.get(id)).filter((place): place is Place => !!place);
  if (ids.length !== path.length) return { legs: [], error: tr("En plats har försvunnit. Välj på nytt.") };
  if (new Set(ids).size !== ids.length) return { legs: [], error: tr("Välj varje plats bara en gång.") };
  if (path[0]?.kind === "halt" || path.at(-1)?.kind === "halt") {
    return { legs: [], error: tr("Välj en driftplats med egen klarering i varje ände.") };
  }
  const pair = (a: string, b: string) => [a, b].sort().join("|");
  const ends = new Set<string>();
  const used = new Set<string>();
  for (const s of pkg.sections ?? []) {
    const end = pair(s.place_a, s.place_b);
    ends.add(end);
    if (!s.parts?.length) used.add(end);
    for (const part of s.parts ?? []) used.add(pair(part.from_place, part.to_place));
  }
  const legs: Place[][] = [];
  let start = 0;
  for (let end = 1; end < path.length; ++end) {
    const b = path[end]!;
    if (b.kind === "halt") continue;
    const a = path[start]!;
    if (ends.has(pair(a.id, b.id))) {
      return { legs: [], error: tr("Sträckan mellan ") + a.name + tr(" och ") + b.name + tr(" finns redan.") };
    }
    for (let i = start + 1; i <= end; ++i) {
      const x = path[i - 1]!, y = path[i]!;
      if (used.has(pair(x.id, y.id))) {
        return { legs: [], error: tr("Delsträckan mellan ") + x.name + tr(" och ") + y.name + tr(" används redan.") };
      }
    }
    legs.push(path.slice(start, end + 1));
    start = end;
  }
  return { legs };
}

// A save appends the whole path in order (H84). Compare both the planner's
// additions and the actual map. A matching re-read never tells us who saved it.
export function matchingRoute(before: Draft, after: Draft, legs: Place[][], tracks: AddSections["tracks"]): Section[] | null {
  const start = before.added_sections?.length ?? 0;
  const added = after.added_sections;
  const pkg = after.package;
  if (!pkg || !Array.isArray(pkg.places) || !Array.isArray(pkg.sections) ||
    after.meet.id !== before.meet.id || after.revision !== (before.revision ?? 0) + 1 ||
    !Array.isArray(added) || added.length !== start + legs.length || !legs.length || tracks.length !== legs.length) return null;
  if (before.added_sections?.some((old, i) => old.id !== added[i]?.id)) return null;

  const places = new Map(pkg.places.map(p => [p.id, p]));
  const current = new Map(pkg.sections.map(s => [s.id, s]));
  const found = added.slice(start);
  for (const [i, path] of legs.entries()) {
    if (path.some(p => {
      const copy = places.get(p.id);
      return !copy || copy.code !== p.code || copy.kind !== p.kind || copy.name !== p.name;
    })) return null;
    const same = (s?: Section) => s && s.place_a === path[0]!.id && s.place_b === path.at(-1)!.id &&
      s.tracks === tracks[i] && s.parts?.length === path.length - 1 &&
      s.parts.every((part, j) => part.from_place === path[j]!.id && part.to_place === path[j + 1]!.id);
    const item = found[i]!;
    if (!item?.id || !same(item) || !same(current.get(item.id))) return null;
  }
  return found;
}
