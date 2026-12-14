// Driftändringar (DRIFT-41) as people read them: one line per change, in Nu, Logg and
// Planering's Versioner (4.4). Shared, so that Drift and Planering say the same thing.
import type { components } from "../../../contracts/types";
import type { Weekday } from "./api";
import { dayName } from "./traff";

type Schemas = components["schemas"];
export type DriftChange = Schemas["trainmeet.drift-1.make-change"]["change"];
export type Package = Schemas["trainmeet.meet-1"];

const halt = (pkg: Package, place: string) => pkg.places.find((p) => p.id === place)?.kind === "halt";
export const trainsOf = (pkg: Package) => [...(pkg.trains ?? [])].sort((a, b) => a.number.localeCompare(b.number, "sv", { numeric: true }));
/** A train's calls where it can be cleared: not at halts along a section. */
export const callsOf = (pkg: Package, train: string) => ((pkg.trains ?? []).find((t) => t.id === train)?.calls ?? []).filter((call) => !halt(pkg, call.place));
export const placesOf = (pkg: Package) => pkg.places.filter((place) => place.kind !== "halt");
const named = (pkg: Package | null, id: string | null | undefined) => pkg?.places.find((place) => place.id === id)?.name;
export const placeName = (pkg: Package | null, id: string | null | undefined) => named(pkg, id) ?? "okänd driftplats";
const code = (pkg: Package | null, id: string) => pkg?.places.find((place) => place.id === id)?.code;
export const sectionName = (pkg: Package | null, id: string | null | undefined) => {
  const section = (pkg?.sections ?? []).find((s) => s.id === id);
  const a = section && code(pkg, section.place_a);
  const b = section && code(pkg, section.place_b);
  return a && b ? `${a}–${b}` : "(namn saknas)";
};
const callPlace = (pkg: Package | null, call: string | null | undefined) => {
  for (const train of pkg?.trains ?? []) {
    const found = train.calls.find((c) => c.id === call);
    if (found) return placeName(pkg, found.place);
  }
  return "okänd driftplats";
};
const inPlan = (pkg: Package | null, id: string) => pkg?.trains?.find((t) => t.id === id)?.number;
const trainNumber = (pkg: Package | null, id: string, recorded?: string | null) =>
  recorded ?? inPlan(pkg, id) ?? "med okänt nummer";
const days = (list: Weekday[]) => list.map((day) => dayName(day)).join(", ");

type Labels = Pick<Partial<Schemas["trainmeet.drift-1.now.ChangeNow"]>, "train_number" | "copied_number" | "names">;

/** Recorded labels take precedence. Only a current view can supply a matching
 * package for older changes. An internal key would not identify the right place. */
export function changeText(change: DriftChange, pkg: Package | null, labels: Labels = {}): string {
  const { names, train_number: number, copied_number: copied } = labels;
  const atCall = (call: string) => names?.place ?? callPlace(pkg, call);
  const section = (id: string) => names?.section ?? sectionName(pkg, id);
  switch (change.kind) {
    case "cancel":
      return `Inställt tåg ${trainNumber(pkg, change.train, number)}`;
    case "extra": {
      // A service run after the paper, approved: its own calls, marked so (LOK-13).
      const calls = change.calls ?? [];
      if (change.copy_of) {
        const original = copied === null ? null : copied ?? inPlan(pkg, change.copy_of);
        return `Extratåg ${change.number}, kopia${original ? " av " + original : ""} kl. ${change.departure}`;
      }
      const from = names?.origin ?? named(pkg, calls[0]?.place ?? change.from_place);
      const to = names?.destination ?? named(pkg, calls.at(-1)?.place ?? change.to_place);
      const paper = change.paper && calls.length ? " efter pappret" : "";
      const route = from || to ? `${from ?? "?"}–${to ?? "?"}` : "(sträcka saknas)";
      return `Extratåg ${change.number}${paper} ${route} kl. ${change.departure}`;
    }
    case "times": {
      const minutes = change.minutes ? `${change.minutes > 0 ? "+" : "−"}${Math.abs(change.minutes)} min` : "nya tider";
      return `Tåg ${trainNumber(pkg, change.train, number)}: ${minutes}${change.from_call ? ` från ${atCall(change.from_call)}` : ""}`;
    }
    case "place":
      if (change.section) {
        const what = change.closed === true ? "stängd" : change.closed === false ? "öppen igen" : `klareras ${change.clearance_mode === "direct" ? "direkt" : "med begäran"}`;
        return `Sträckan ${section(change.section)} ${what}`;
      }
      return `${names?.place ?? placeName(pkg, change.place)} ${change.place_kind === "unmanned" ? "obemannad, sköts av automatiken" : "bemannad"}`;
    case "track":
      return `Tåg ${number ?? ""} i ${atCall(change.call)}: spår ${change.track}`.replace("Tåg  i", "Spår i");
    case "tracks":
      return `Sträckan ${section(change.section)} ${change.tracks === "double" ? "dubbelspårig" : "enkelspårig"}`;
    case "days":
      return `Tåg ${trainNumber(pkg, change.train, number)} går ${days(change.days)}`;
    case "number":
      return `Tåg ${number ?? ""} får nummer ${change.number}`.replace("Tåg  får", "Nytt tågnummer");
    case "no_stop":
      return `Tåg ${number ?? ""} ${change.stops ? "stannar i" : "passerar utan uppehåll"} ${atCall(change.call)}`.replace("Tåg  ", "");
    case "note": {
      const where = change.call ? ` i ${atCall(change.call)}` : "";
      const target = `tåg ${trainNumber(pkg, change.train, number)}${where}`;
      return change.text ? `Anmärkning på ${target}: ${change.text}` : `Anmärkningen på ${target} borttagen`;
    }
  }
}
