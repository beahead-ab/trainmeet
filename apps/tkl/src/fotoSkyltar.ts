// Foto (STV-32). The symbols and signs can move, never the track or its
// signal point. Lay out once per scene, independent of the current route.
import type { FotoSignal, Pt } from "./foto";
import type { DrawnSignal } from "./stallverk";

export const signalWidth = (name: string) => 6 * name.length + 7;
export const exitWidth = (name: string) => 6.2 * name.length + 12;
export const trackWidth = (name: string) => 7.5 * name.length + 8;

type Area = { at: Pt; half: Pt };
type Interval = [number, number];
type Control = { at: Pt; distance: number };

const move = (p: Pt, direction: Pt, amount: number): Pt => [p[0] + direction[0] * amount, p[1] + direction[1] * amount];

/** Distances in the given direction at which two rectangles intersect
 * on one axis. On a parallel edge they either always or never intersect. */
function overlap(offset: number, reach: number, direction: number): Interval | null {
  if (!direction) return Math.abs(offset) < reach ? [-Infinity, Infinity] : null;
  const middle = offset / direction;
  const span = reach / Math.abs(direction);
  return [middle - span, middle + span];
}

/** Walk out of the blocked intervals in both directions. */
function nearest(intervals: Interval[]): number {
  let low = 0, high = 0;
  for (const [a, b] of intervals.sort(([a], [b]) => a - b)) {
    if (a < high && high < b) high = b;
  }
  for (const [a, b] of intervals.sort((a, b) => b[1] - a[1])) {
    if (a < low && low < b) low = a;
  }
  return -low <= high ? low : high;
}

/** The painted footprints in station coordinates. Switches and route
 * points stay fixed. Signals have priority over the dark exit names. */
export class FotoSigns {
  private readonly controls: Control[];
  private readonly placed: Area[] = [];
  readonly corners: Pt[] = [];

  constructor(private readonly u: number, fixed: Pt[]) {
    this.controls = fixed.map(at => ({ at, distance: 14 * u }));
  }

  reserve(at: Pt, width: number, height: number) {
    this.placed.push({ at, half: [width * this.u / 2, height * this.u / 2] });
  }

  private place(direction: Pt, shapes: Area[], button?: Pt, obstacles = this.placed): number {
    const intervals: Interval[] = [];
    if (button) {
      for (const { at, distance } of this.controls) {
        const dx = at[0] - button[0], dy = at[1] - button[1];
        const across = dx * direction[1] - dy * direction[0];
        if (Math.abs(across) >= distance) continue;
        const along = dx * direction[0] + dy * direction[1];
        const span = Math.sqrt(distance ** 2 - across ** 2);
        intervals.push([along - span, along + span]);
      }
    }
    for (const s of shapes) {
      for (const p of obstacles) {
        const x = overlap(p.at[0] - s.at[0], s.half[0] + p.half[0] + this.u, direction[0]);
        if (!x) continue;
        const y = overlap(p.at[1] - s.at[1], s.half[1] + p.half[1] + this.u, direction[1]);
        if (!y) continue;
        const lo = Math.max(x[0], y[0]), hi = Math.min(x[1], y[1]);
        if (lo < hi) intervals.push([lo, hi]);
      }
    }
    const shift = nearest(intervals);
    for (const { at, half: [w, h] } of shapes) {
      const centre = move(at, direction, shift);
      this.placed.push({ at: centre, half: [w, h] });
      this.corners.push([centre[0] - w - this.u, centre[1] - h - this.u], [centre[0] + w + this.u, centre[1] + h + this.u]);
    }
    return shift;
  }

  /** Put the row of numbered keys above or below the shared joint.
   * Clear both the signs and the hit areas of all existing buttons. */
  switchKeys(at: Pt, width: number): Pt {
    const keep = 13 * this.u;
    const obstacles = this.placed.concat(this.controls.map(({ at }) => ({ at, half: [keep, keep] as Pt })));
    const shape: Area = { at, half: [width * this.u / 2, 10 * this.u] };
    const shift = this.place([0, 1], [shape], undefined, obstacles);
    return [at[0], at[1] + shift];
  }

  signal(s: DrawnSignal, track: Pt, heading: Pt): FotoSignal {
    const [dx, dy] = heading;
    const u = this.u;
    const dwarf = s.type === "dvsi" || s.type === "hdvsi";
    const post = move(move(track, heading, 9 * u), [dy, -dx], 11 * u);
    // The second lamp is twelve units behind the post. The lamps rotate
    // with the rail, the name stays upright. Leave a unit between them.
    const middle = dwarf ? move(post, heading, -6 * u) : post;
    const x = Math.abs(dx), y = Math.abs(dy);
    const half = dwarf ? 10.5 : 4.5;
    const lamps: Area = { at: middle, half: [(half * x + 3 * y) * u, (half * y + 3 * x) * u] };
    const width = signalWidth(s.name);
    // On a steep track put a short name beside the lamp when both
    // centres still fit in the selection ring.
    const side = x < y && lamps.half[0] + width * u / 2 + u <= 21 * u;
    const out: Pt = side ? [Math.sign(dy), 0] : [0, dx < 0 ? 1 : -1];
    const gap = (side ? lamps.half[0] + width * u / 2 : lamps.half[1] + 5.5 * u) + u;
    const sign: Area = { at: move(middle, out, gap), half: [width * u / 2, 5.5 * u] };
    // Include the centres of both lamps and the white sign in one button.
    const far = dwarf ? 6 * u * (side ? x : y) : 0;
    const centre = move(middle, out, (gap - far) / 2);
    const shift = this.place(heading, [lamps, sign], centre);
    const button = move(centre, heading, shift);
    this.controls.push({ at: button, distance: 27 * u });
    return { ...s, track, heading, post: move(post, heading, shift), sign: move(sign.at, heading, shift), button, shifted: shift !== 0 };
  }

  exit(name: string, track: Pt, edge: number): Pt {
    const half: Pt = [exitWidth(name) * this.u / 2, 7.5 * this.u];
    // At an end of the drawing the badge can sit directly beyond the
    // corresponding rail, like the two columns next to the 1213 mm module.
    const at: Pt = edge
      ? [track[0] + edge * (half[0] + 3 * this.u), track[1]]
      : [track[0], track[1] - 18 * this.u];
    const shift = this.place([1, 0], [{ at, half }]);
    return [at[0] + shift, at[1]];
  }
}
