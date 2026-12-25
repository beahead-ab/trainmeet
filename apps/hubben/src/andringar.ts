// Driftändringar (DRIFT-41) as people read them: one line per change, in Nu, Logg and
// Planering's Versioner (4.4). Shared, so that Drift and Planering say the same thing.
import type { components } from "../../../contracts/types";
import type { Weekday } from "./api";
import { dayName } from "./traff";
import { t } from "./i18n";

type Schemas = components["schemas"];
export type DriftChange = Schemas["trainmeet.drift-1.make-change"]["change"];
export type Package = Schemas["trainmeet.meet-1"];

const halt = (pkg: Package, place: string) => pkg.places.find((p) => p.id === place)?.kind === "halt";
export const trainsOf = (pkg: Package) => [...(pkg.trains ?? [])].sort((a, b) => a.number.localeCompare(b.number, "sv", { numeric: true }));
/** A train's calls where it can be cleared: not at halts along a section. */
export const callsOf = (pkg: Package, train: string) => ((pkg.trains ?? []).find((t) => t.id === train)?.calls ?? []).filter((call) => !halt(pkg, call.place));
export const placesOf = (pkg: Package) => pkg.places.filter((place) => place.kind !== "halt");
const named = (pkg: Package | null, id: string | null | undefined) => pkg?.places.find((place) => place.id === id)?.name;
export const placeName = (pkg: Package | null, id: string | null | undefined) => named(pkg, id) ?? t("okänd driftplats");
const code = (pkg: Package | null, id: string) => pkg?.places.find((place) => place.id === id)?.code;
export const sectionName = (pkg: Package | null, id: string | null | undefined) => {
  const section = (pkg?.sections ?? []).find((s) => s.id === id);
  const a = section && code(pkg, section.place_a);
  const b = section && code(pkg, section.place_b);
  return a && b ? `${a}–${b}` : t("(namn saknas)");
};
const callPlace = (pkg: Package | null, call: string | null | undefined) => {
  for (const train of pkg?.trains ?? []) {
    const found = train.calls.find((c) => c.id === call);
    if (found) return placeName(pkg, found.place);
  }
  return t("okänd driftplats");
};
const inPlan = (pkg: Package | null, id: string) => pkg?.trains?.find((t) => t.id === id)?.number;
const trainNumber = (pkg: Package | null, id: string, recorded?: string | null) =>
  recorded ?? inPlan(pkg, id) ?? t("med okänt nummer");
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
      return t("Inställt tåg {number}", { number: trainNumber(pkg, change.train, number) });
    case "extra": {
      // A service run after the paper, approved: its own calls, marked so (LOK-13).
      const calls = change.calls ?? [];
      const extra = { number: change.number, departure: change.departure };
      if (change.copy_of) {
        const original = copied === null ? null : copied ?? inPlan(pkg, change.copy_of);
        return original ? t("Extratåg {number}, kopia av {original} kl. {departure}", { ...extra, original }) : t("Extratåg {number}, kopia kl. {departure}", extra);
      }
      const from = names?.origin ?? named(pkg, calls[0]?.place ?? change.from_place);
      const to = names?.destination ?? named(pkg, calls.at(-1)?.place ?? change.to_place);
      const route = from || to ? `${from ?? "?"}–${to ?? "?"}` : t("(sträcka saknas)");
      return change.paper && calls.length
        ? t("Extratåg {number} efter pappret {route} kl. {departure}", { ...extra, route })
        : t("Extratåg {number} {route} kl. {departure}", { ...extra, route });
    }
    case "times": {
      const what = change.minutes ? `${change.minutes > 0 ? "+" : "−"}${Math.abs(change.minutes)} min` : t("nya tider");
      const train = trainNumber(pkg, change.train, number);
      return change.from_call
        ? t("Tåg {number}: {what} från {place}", { number: train, what, place: atCall(change.from_call) })
        : t("Tåg {number}: {what}", { number: train, what });
    }
    case "place": {
      if (change.section) {
        const where = { section: section(change.section) };
        if (change.closed === true) return t("Sträckan {section} stängd", where);
        if (change.closed === false) return t("Sträckan {section} öppen igen", where);
        return change.clearance_mode === "direct" ? t("Sträckan {section} klareras direkt", where) : t("Sträckan {section} klareras med begäran", where);
      }
      const place = names?.place ?? placeName(pkg, change.place);
      return change.place_kind === "unmanned" ? t("{place} obemannad, sköts av automatiken", { place }) : t("{place} bemannad", { place });
    }
    case "track": {
      const track = { place: atCall(change.call), track: change.track };
      return number ? t("Tåg {number} i {place}: spår {track}", { ...track, number }) : t("Spår i {place}: spår {track}", track);
    }
    case "tracks": {
      const where = { section: section(change.section) };
      return change.tracks === "double" ? t("Sträckan {section} dubbelspårig", where) : t("Sträckan {section} enkelspårig", where);
    }
    case "days":
      return t("Tåg {number} går {days}", { number: trainNumber(pkg, change.train, number), days: days(change.days) });
    case "number":
      return number ? t("Tåg {number} får nummer {new}", { number, new: change.number }) : t("Nytt tågnummer nummer {new}", { new: change.number });
    case "no_stop": {
      const place = atCall(change.call);
      if (number) return change.stops ? t("Tåg {number} stannar i {place}", { number, place }) : t("Tåg {number} passerar utan uppehåll {place}", { number, place });
      return change.stops ? t("stannar i {place}", { place }) : t("passerar utan uppehåll {place}", { place });
    }
    case "note": {
      const train = trainNumber(pkg, change.train, number);
      const target = change.call ? t("tåg {number} i {place}", { number: train, place: atCall(change.call) }) : t("tåg {number}", { number: train });
      return change.text ? t("Anmärkning på {target}: {text}", { target, text: change.text }) : t("Anmärkningen på {target} borttagen", { target });
    }
  }
}
