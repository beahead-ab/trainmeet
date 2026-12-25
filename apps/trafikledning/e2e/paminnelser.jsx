// Synthetic view only. No hub, login or commands.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/fonts.css";
import "@trainmeet/hubben/bana.css";
import { NuPage } from "../src/Nu";
import { longLine } from "../../skarmar/e2e/grimslov";
import { BanaView } from "../../skarmar/src/Bana";
import plan from "../../../contracts/examples/provbanan.meet.json";

const mode = new URLSearchParams(location.search);
const screen = mode.has("skarm");
if (screen) {
  document.body.className = "";
  await import("../../skarmar/src/skarm.css");
} else {
  await import("@trainmeet/design/design.css");
  await import("@trainmeet/hubben/hubben.css");
  await import("../src/trafikledning.css");
}
const destination = mode.has("lang") ? "Mellbygodsbangårdens södra infart" : "Mellby";
const pkg = {
  ...plan,
  places: plan.places.map((p) => ({ ...p, name: ({ nby: "Västby", asn: destination, mla: "Östby" })[p.id] ?? p.name })),
  sections: plan.sections.map((s, i) => ({ ...s, source_ids: { planning_json: String.fromCharCode(66 + i) } })),
};
const requests = pkg.sections.slice(0, 2).map((s, i) => ({
  clearance_id: "case-" + i, train_number: String(41 + i), from_place: s.place_a, to_place: s.place_b,
  section: s.id, status: "waiting", requested_at: i ? "14:08" : "14:20", reminders: i + 1,
}));
const root = createRoot(document.getElementById("root"));
function render(clearances, admin) {
  const now = {
    meet_id: pkg.meet.id, version: 4, name: "Grimslöv 2027", traffic_day: "sat", game_day: 2,
    clock: { time: "14:32", seconds: 52320, speed: 4, running: true },
    places: pkg.places.map((p) => ({ place: p.id, name: p.name, code: p.code })),
    clearances,
    legs: clearances.map((c) => ({ ...c, train: c.train_number, leg: c.clearance_id, state: "requested" })),
  };
  const picture = { now, meet: now.name, traffic_day: now.traffic_day, clock: { ...now.clock, game_day: 2 } };
  root.render(screen ? <BanaView picture={picture} pkg={pkg} fetchedAt={0} now={0} /> :
    <NuPage admin={admin} now={now} pkg={pkg} clients={[]} choices={[]} asked={null} automation={null} />);
}
window.showRequests = (count, admin = true) => render(requests.slice(0, count), admin);
window.showMeeting = (answered, reminders = 1) => {
  const east = requests[1];
  const west = { ...east, train_number: "43", clearance_id: "case-2", from_place: east.to_place,
    to_place: east.from_place, reminders, requested_at: "14:20" };
  render(answered ? [west] : [east, west], true);
};
window.showLongLine = (following = false) => {
  const { pkg, now } = longLine(true);
  if (following) now.leader = { hub_name: "Pi i klubblokalen", silent: 1 };
  now.clearances.push({ ...requests[0], from_place: "p11", to_place: "p12", section: "s11" });
  root.render(<NuPage admin now={now} pkg={pkg} clients={[]} choices={[]} asked={null} automation={null} />);
};
window.showRequests(1);
