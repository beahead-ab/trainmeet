// The photograph is one observation. Its job is immutable, even when the owner
// saves new measurements afterwards. Always compare with this module's own values.
import type { Module, ModuleChange, PhotoJob, PhotoMeasure } from "./api";

export type MeasureChoice =
  | { gable: "A" | "B"; track: number; offset: number }
  | { length: number }
  | { width: number };

export function samePhoto(module: Module, job: PhotoJob): boolean {
  if (job.module !== module.id) return false;
  if (job.state !== "done") return true;
  if (job.version && job.version > module.version) return false;
  const attached = module.drawing?.photo ?? module.photo?.job;
  return attached ? attached === job.id : job.version === module.version;
}

/** Keep the chain's original, higher-precision comparison unless the owner's
 * value changed. Tolerances follow cad/bildkedjan/result.py and cad/switches.py. */
export function compared(module: Module, job: PhotoJob): PhotoMeasure[] {
  const shape = module.shape;
  const original = job.measures ?? [];
  if (job.version === module.version || !samePhoto(module, job)) return original;
  return original.map(m => {
    let value: number | undefined;
    let tolerance = m.plus_minus;
    if (m.gable && m.track) {
      value = module.gables.find(g => g.end === m.gable)?.tracks[m.track - 1];
      if (value == null) return { ...m, owner: null, owner_source: null, agrees: false };
      tolerance = Math.max(2, tolerance);
    } else if (shape.kind !== "curve") {
      const width = shape.kind === "straight" ? shape.width : shape.width_a;
      if (m.key === "langd") value = shape.length;
      if (m.key === "bredd") value = width;
      if (m.key === "proportion") value = Math.round(shape.length / width * 1000) / 1000;
      if (m.key === "langd" || m.key === "proportion") tolerance = Math.max(tolerance, shape.length * 0.004 / (m.key === "proportion" ? width : 1));
    }
    if (value == null || value === m.owner) return m;
    return { ...m, owner: value, agrees: Math.abs(value - m.photo) <= tolerance };
  });
}

/** A save only changes the selected measurement. Never clear another track's
 * profile or apply an old form to a new version. The server validates the drawing. */
export function withMeasurement(module: Module, choice: MeasureChoice): ModuleChange | null {
  if (!module.may_edit || module.version !== module.latest) return null;
  const shape = { ...module.shape };
  const gables = module.gables.map(({ end, norm, profile, tracks }) => ({
    end, norm: norm ?? null, profile: profile ?? null, tracks: [...tracks],
  }));
  const value = "offset" in choice ? choice.offset : "length" in choice ? choice.length : choice.width;
  if (!Number.isFinite(value) || value <= 0 || value > 20000) return null;
  if ("offset" in choice) {
    const gable = gables.find(g => g.end === choice.gable);
    if (!gable || !Number.isInteger(choice.track) || choice.track < 1 || choice.track > gable.tracks.length + 1) return null;
    const i = choice.track - 1;
    const width = shape.kind === "trapezoid" ? (choice.gable === "A" ? shape.width_a : shape.width_b) : shape.width;
    if (value <= (gable.tracks[i - 1] ?? 0) || value >= (gable.tracks[i + 1] ?? width) || value === gable.tracks[i]) return null;
    gable.tracks[i] = value;
    gable.profile = null;
  } else if (shape.kind === "curve") {
    return null;
  } else if ("length" in choice) {
    if (shape.length === value) return null;
    shape.length = value;
  } else if (shape.kind === "straight") {
    if (value === shape.width) return null;
    shape.width = value;
  } else {
    if (value === shape.width_a) return null;
    shape.width_a = value;
  }
  return { base: module.version, name: module.name, scale: module.scale, shape, gables };
}
