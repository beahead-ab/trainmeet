import type { Panel, Route, TrackPlan } from "./api";

// A made-up station on the grid: a line, a switch and a siding below, as TKL's server sends it.
export const panel: Panel = {
  source: "engine",
  width: 30,
  height: 9,
  cell: [24, 24],
  angle: "45",
  rows: 2,
  shortened: false,
  fields: [],
  lines: [
    { piece: "a", track: null, cells: [[3, 2], [10, 2]], real: [[0, 100], [700, 100]], free: false },
    { piece: "b", track: "1", cells: [[10, 2], [27, 2]], real: [[700, 100], [2400, 100]], free: false },
    { piece: "c", track: "2", cells: [[10, 2], [13, 5], [20, 5]], real: [[700, 100], [900, 160], [1600, 160]], free: false },
  ],
  nodes: [
    { id: "V", type: "line_exit", cell: [3, 2], real: [0, 100] },
    { id: "1", type: "switch", cell: [10, 2], real: [700, 100] },
    { id: "O", type: "buffer_stop", cell: [27, 2], real: [2400, 100] },
    { id: "S", type: "buffer_stop", cell: [20, 5], real: [1600, 160] },
  ],
  switches: [{ number: "1", type: "ordinary", node: "1", cell: [10, 2], real: [700, 100], trunk: "a", straight: "b", diverging: "c", pieces: [], label: [10, 0.9], laid: true }],
  signals: [
    { name: "In", type: "hsi", node: "V", cell: [5, 2], toward: [1, 0], symbol: [5, 2], label: [5, 0.9], side: "over", planned: false, real: [200, 100], real_toward: [1, 0] },
    { name: "S2", type: "stop_lamp", node: "S", cell: [20, 5], toward: [1, 0], symbol: [20, 4.4], label: [20, 3.9], side: "over", planned: false, real: [1600, 160], real_toward: [1, 0] },
  ],
  labels: [{ text: "V", kind: "exit", cell: [2.4, 2.35], anchor: "end", real: [0, 100] }],
  track_names: [{ name: "1", cell: [18, 1.4], train_number: [18.6, 0.6], real: [1500, 100] }],
  tables: [],
  platforms: [],
  building: null,
  real_box: [0, 100, 2400, 60],
};

export const routes: Route[] = [
  { kind: "train", start: "In", end: "O", pieces: ["a", "b"], positions: { "1": "+" }, turntable: null },
  { kind: "shunting", start: "In", end: "S", pieces: ["a", "c"], positions: { "1": "-" }, turntable: null },
];

export const plan: TrackPlan = {
  model_revision: null,
  summary: { station_id: "provby", name: "Provby", level: 2, pieces: 3, switches: 1, levers: 1, signals: 2, track_circuits: 0, station_tracks: ["Spår 1", "Spår 2"], line_exits: ["V"], turntables: 0, plan: false },
  checks: { problems: [], notes: ["Linjeutfarten V saknar grannstation."] },
  routes: { train: 1, shunting: 1 },
  route_list: routes,
  panel,
};
