import { t } from "./texter";

// The wording shared by Nu, Logg and the station's Händelser. Compare the
// planned fields only. An assigned track is a separate operational decision.
type Visit = {
  arrival: string | null;
  departure: string | null;
  day_offset: number;
  track: string | null;
};

const day = (offset: number) => offset ? t(" (+{offset} dygn)", { offset }) : "";
function clock(time: string | null, offset: number) {
  return time ? time + day(offset) : null;
}

export function planChangeText(before: Visit, after: Visit) {
  const changed: string[] = [];
  for (const [field, label] of [["arrival", t("ankomst")], ["departure", t("avgång")]] as const) {
    const old = clock(before[field], before.day_offset);
    const next = clock(after[field], after.day_offset);
    if (old === next) continue;
    if (!old) changed.push(t("ny {label} {next}", { label, next: next ?? "" }));
    else if (!next) changed.push(t("{label} {old} borttagen", { label, old }));
    else changed.push(t("{label} {old} till {next}", { label, old, next }));
  }
  if (!changed.length && before.day_offset !== after.day_offset) {
    changed.push(t("dygn {old} till {next}", { old: before.day_offset + 1, next: after.day_offset + 1 }));
  }
  if (before.track !== after.track) {
    // When only a track changed, identify which visit even on a return.
    const at = !changed.length && clock(after.arrival ?? after.departure, after.day_offset);
    const track = before.track ? t("spår {old} till {next}", { old: before.track, next: after.track ?? t("ej angivet") }) : t("nytt spår {next}", { next: after.track ?? "" });
    changed.push(at ? t("kl. {at}, {track}", { at, track }) : track);
  }
  return changed.join(", ");
}
