import { tr } from "./sharedText";

// Wording shared by Nu, Logg and the station's Händelser. Compare the
// planned fields only. An assigned track is a separate operational decision.
type Visit = {
  arrival: string | null;
  departure: string | null;
  day_offset: number;
  track: string | null;
};

const day = (offset: number) => offset === 1 ? tr(" (+1 dygn)") : offset ? tr(" (+{0} dygn)", offset) : "";
function clock(time: string | null, offset: number) {
  return time ? time + day(offset) : null;
}

export function planChangeText(before: Visit, after: Visit) {
  const changed: string[] = [];
  for (const [field, label] of [["arrival", tr("ankomst")], ["departure", tr("avgång")]] as const) {
    const old = clock(before[field], before.day_offset);
    const next = clock(after[field], after.day_offset);
    if (old === next) continue;
    if (!old) changed.push(tr("ny {0} {1}", label, next));
    else if (!next) changed.push(tr("{0} {1} borttagen", label, old));
    else changed.push(tr("{0} {1} till {2}", label, old, next));
  }
  if (!changed.length && before.day_offset !== after.day_offset) {
    changed.push(tr("dygn {0} till {1}", before.day_offset + 1, after.day_offset + 1));
  }
  if (before.track !== after.track) {
    // When only a track changed, identify which visit even on a return.
    const at = !changed.length && clock(after.arrival ?? after.departure, after.day_offset);
    const track = before.track ? tr("spår {0} till {1}", before.track, after.track ?? tr("ej angivet")) : tr("nytt spår {0}", after.track);
    changed.push(at ? tr("kl. {0}, {1}", at, track) : track);
  }
  return changed.join(", ");
}
