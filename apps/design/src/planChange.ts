// Swedish wording shared by Nu, Logg and the station's Händelser. Compare the
// planned fields only. An assigned track is a separate operational decision.
type Visit = {
  arrival: string | null;
  departure: string | null;
  day_offset: number;
  track: string | null;
};

const day = (offset: number) => offset ? ` (+${offset} dygn)` : "";
function clock(time: string | null, offset: number) {
  return time ? time + day(offset) : null;
}

export function planChangeText(before: Visit, after: Visit) {
  const changed: string[] = [];
  for (const [field, label] of [["arrival", "ankomst"], ["departure", "avgång"]] as const) {
    const old = clock(before[field], before.day_offset);
    const next = clock(after[field], after.day_offset);
    if (old === next) continue;
    if (!old) changed.push(`ny ${label} ${next}`);
    else if (!next) changed.push(`${label} ${old} borttagen`);
    else changed.push(`${label} ${old} till ${next}`);
  }
  if (!changed.length && before.day_offset !== after.day_offset) {
    changed.push(`dygn ${before.day_offset + 1} till ${after.day_offset + 1}`);
  }
  if (before.track !== after.track) {
    // When only a track changed, identify which visit even on a return.
    const at = !changed.length && clock(after.arrival ?? after.departure, after.day_offset);
    const track = before.track ? `spår ${before.track} till ${after.track ?? "ej angivet"}` : `nytt spår ${after.track}`;
    changed.push(at ? `kl. ${at}, ${track}` : track);
  }
  return changed.join(", ");
}
