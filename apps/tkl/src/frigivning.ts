// Studio › Dela stationen, Lokal frigivning (TKL44, TKL103, STD-14): what the page does to a
// local release, without React. A release is a panel function in the station model with the same
// kind of area as a part; it is temporary and switched on by the dispatcher, where a part is fixed
// and has its own operator. TKL's server suggests its switches, locks and signals from the area
// and checks it (tkl/studio/frigivning.py). Nothing here names a station (RS13).
import type { DelaRelease as Release, DelaReleaseFound as ReleaseFound, StationPart } from "./api";
import { newPart, type Tool } from "./dela";
import { toggleName } from "./omrade";
import { t } from "./i18n";

export type { Release, ReleaseFound };
type Side = "+" | "-";

export const RELEASE_TOOLS: { tool: Tool; label: string; hint: string }[] = [
  { tool: "area", get label() { return t("Område"); }, get hint() { return t("Klicka på spåren som ska kunna friges, sektion för sektion. Klicka igen för att ta bort."); } },
  { tool: "switches", get label() { return t("Lokala växlar"); }, get hint() { return t("Klicka på växlarna som läggs med knapparna på modulerna medan området är frigivet."); } },
  { tool: "border", get label() { return t("Skyddsväxlar"); }, get hint() { return t("Klicka på växlarna som låses åt andra hållet, så att ingen kommer in i området."); } },
  { tool: "signals", get label() { return t("Signaler"); }, get hint() { return t("Klicka på signalerna som visar växling medan området är frigivet."); } },
];

/** A new local release: a free name and no area yet. */
export function newRelease(releases: Release[]): Release {
  const names = releases.map((r) => r.name);
  let name = t("Lokal frigivning");
  for (let n = 2; names.includes(name); n++) name = t("Lokal frigivning {n}", { n });
  return { type: "local_release", name, track_circuits: [], switches: [], locked: {}, signals: [], pieces: [], at: null, modes: [], codes: {}, note: null, origin: null };
}

/** The switches a locked lever lays: its own number when TKL has not said otherwise. */
export const onLever = (key: string, found: ReleaseFound | null | undefined): string[] => found?.levers?.[key] ?? [key];

/** The release as the area the panel draws: the locked switches where a part has its border. */
export function asArea(release: Release, found: ReleaseFound | null | undefined, id: string): StationPart {
  return {
    ...newPart([]),
    id,
    name: release.name,
    track_circuits: release.track_circuits ?? [],
    pieces: release.pieces ?? [],
    switches: release.switches ?? [],
    signals: release.signals ?? [],
    border: Object.entries(release.locked ?? {}).flatMap(([key, position]) =>
      onLever(key, found).map((number) => ({ switch: number, owner: "station" as const, towards_part: position as Side }))),
  };
}

const lockOf = (locks: Record<string, string> | undefined, number: string, found: ReleaseFound | null | undefined) =>
  Object.keys(locks ?? {}).find((key) => onLever(key, found).includes(number));

function without(locks: Release["locked"], key: string | undefined): NonNullable<Release["locked"]> {
  return Object.fromEntries(Object.entries(locks ?? {}).filter(([k]) => k !== key));
}

/** A click on a switch: local, or locked away from the area as TKL suggests. Never both. */
export function clickReleaseSwitch(release: Release, number: string, tool: Tool, found?: ReleaseFound | null): Release {
  const locked = lockOf(release.locked, number, found);
  if (tool === "switches") {
    return { ...release, switches: toggleName(release.switches, number), locked: without(release.locked, locked) };
  }
  if (tool !== "border") return release;
  if (locked) return { ...release, locked: without(release.locked, locked) };
  const key = lockOf(found?.locked, number, found) ?? number;
  const own = onLever(key, found);
  return {
    ...release,
    locked: { ...release.locked, [key]: found?.locked?.[key] ?? "+" },
    switches: (release.switches ?? []).filter((s) => !own.includes(s)),
  };
}

export function clickReleaseSignal(release: Release, name: string): Release {
  return { ...release, signals: toggleName(release.signals, name) };
}

/** What the area suggests that the release does not have yet. */
export function missingFrom(release: Release, found: ReleaseFound | null | undefined) {
  const have = Object.keys(release.locked ?? {}).flatMap((key) => onLever(key, found));
  const switches = (found?.switches ?? []).filter((s) => !(release.switches ?? []).includes(s) && !have.includes(s));
  const locked = Object.fromEntries(Object.entries(found?.locked ?? {}).filter(([key]) => !onLever(key, found).some((s) => have.includes(s))));
  const signals = (found?.signals ?? []).filter((s) => !(release.signals ?? []).includes(s));
  return { switches, locked, signals, any: switches.length + signals.length + Object.keys(locked).length > 0 };
}

/** The release with everything the area suggests; what the owner has chosen stays. */
export function takeSuggestion(release: Release, found: ReleaseFound | null | undefined): Release {
  const { switches, locked, signals } = missingFrom(release, found);
  return {
    ...release,
    switches: [...(release.switches ?? []), ...switches],
    locked: { ...release.locked, ...locked },
    signals: [...(release.signals ?? []), ...signals],
  };
}
