// The four display illustrations in the spec (#316) use the same moment.
// Their individual train paths differ. Keep one consistent line and time for comparisons.
export function grimslov() {
  const places = [
    ["n", "Fy Norr", "shadow_yard", "209", 0], ["v", "Västby", "manned", "201", 3],
    ["e", "Ekudden", "halt", null, 0], ["m", "Mellby", "manned", "202", 6],
    ["t", "Torp", "halt", null, 0], ["o", "Östby", "manned", "203", 3],
    ["s", "Fy Syd", "shadow_yard", "210", 0], ["j", "Sjöhagen", "remote", "202", 2],
  ].map(([id, name, kind, phone, count]) => ({
    id, code: id.toUpperCase(), name, kind, phone, remote_from: id === "j" ? "m" : null,
    tracks: Array.from({ length: count }, (_, i) => ({ name: id === "m" && i >= 4 ? "5" + (i === 4 ? "a" : "b") : String(i + 1), sort_order: i })),
  }));
  const sections = [["A", "nv"], ["B", "vem"], ["C", "mto"], ["D", "os"], ["E", "mj"]].map(([id, path]) => ({
    id, place_a: path[0], place_b: path.at(-1), tracks: id === "C" ? "double" : "single",
    clearance_mode: id === "E" ? "direct" : "requested", source_ids: { planning_json: id },
    parts: [...path.slice(1)].map((place, i) => ({ id: id + i, from_place: path[i], to_place: place })),
  }));
  const columns = ["n", "v", "e", "m", "t", "o", "s"];
  const trains = [], legs = [];
  const add = (number, state, section, route, departure, arrival, start = "1", end = "1", via) => {
    const train = "t" + number;
    const leg = train + "-from";
    const from = route[0], to = route.at(-1);
    const calls = [{ id: leg, place: from, track: start, departure }];
    if (via) calls.push({ id: train + "-via", place: route[1], arrival: via, departure: via });
    calls.push({ id: train + "-to", place: to, track: end, arrival });
    trains.push({ id: train, number, train_type: "Pt", days: ["sat"], calls });
    legs.push({ leg, train, train_number: number, section, from_place: from, to_place: to, departure, arrival, state,
      clearance_id: state === "requested" ? "waiting" : null, track: end });
  };
  add("41", "requested", "B", "vem", "14:33", "14:48", "2", "1", "14:39");
  add("8042", "on_the_way", "C", "otm", "14:29", "14:40", "2", "4", "14:35");
  add("116", "cleared", "D", "os", "14:30", "14:45");
  add("6131", "arrived", "D", "so", "14:12", "14:30", "1", "3");
  add("6123", "planned", "A", "vn", "14:44", "14:59");
  add("9801", "planned", "A", "vn", "14:47", "15:02", "3");
  add("177", "planned", "C", "mto", "14:41", "14:55", "1", "2", "14:47");
  add("9715", "planned", "B", "mev", "14:45", "14:59", "2", "2", "14:51");
  add("5502", "planned", "E", "mj", "14:46", "14:58", "3");
  add("7120", "planned", "E", "jm", "14:42", "14:52");
  const meet = { id: "grimslov", name: "Grimslöv 2027", traffic_week: { start_weekday: "fri", days: 3 } };
  const display = { graph_pages: [{ id: "main", name: "Fy Norr–Fy Syd", places: columns, distances: [0, 1, 2, 3, 4, 5, 6] }] };
  const pkg = { meet, places, sections, trains, display };
  const clock = { time: "14:32", seconds: 52340, game_day: 2, speed: 4, running: true };
  const now = { meet_id: meet.id, name: meet.name, version: 1, traffic_day: "sat", game_day: 2, clock,
    places: places.map((p) => ({ place: p.id, name: p.name, code: p.code })), legs, changes: [],
    clearances: [{ clearance_id: "waiting", train_number: "41", from_place: "v", to_place: "m", section: "B",
      status: "waiting", requested_at: "14:20", reminders: 1 }] };
  return { pkg, now };
}

// A long line with a busy branch, tall neighbours and trains meeting on the return track.
// All inputs here belong to the local screen test.
export function longLine(busy = false) {
  const { pkg, now } = grimslov();
  const sizes = [2, 3, 9, 3, 4, 3, 4, 4, 6, 3, 2, 2, 8, 4, 3, 3];
  const names = sizes.map((_, i) => "p" + i);
  pkg.places = sizes.map((count, i) => ({
    id: names[i], name: "Station " + (i + 1), kind: "manned",
    tracks: Array.from({ length: count }, (_, k) => ({ name: String(k + 1) })),
  }));
  pkg.sections = names.slice(1).map((id, i) => ({
    id: "s" + i, place_a: names[i === 13 ? 5 : i === 14 ? 12 : i], place_b: id,
    tracks: i === 6 ? "double" : "single", clearance_mode: "requested",
  }));
  pkg.trains = [];
  pkg.display = {};
  now.clearances = [];
  now.legs = ["54206", "102"].map((number, i) => ({
    leg: "run" + i, train: "t" + i, train_number: number, state: "on_the_way", section: "s6",
    from_place: names[6 + i], to_place: names[7 - i], track: "1", departure: "14:30", arrival: "14:35",
  }));
  if (busy) {
    // All four upcoming events and both columns of the train list compete
    // with the diagram. Keep the telephone beside a long station name.
    Object.assign(pkg.places[5], { name: "Ångbryggans västra", phone: "1114" });
    for (const i of [0, 1, 2, 3, 7, 9]) {
      now.legs.push({ ...now.legs[0], leg: "extra" + i, train: "extra" + i, train_number: String(7200 + i),
        from_place: names[i], to_place: names[i + 1], section: "s" + i });
    }
  }
  now.places = pkg.places.map(p => ({ place: p.id, name: p.name }));
  return { pkg, now };
}
