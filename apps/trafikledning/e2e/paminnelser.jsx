// Synthetic view only. No hub, login or commands.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/bana.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { NuPage } from "../src/Nu";
import plan from "../../../contracts/examples/provbanan.meet.json";

const pkg = {
  ...plan,
  places: plan.places.map((p) => ({ ...p, name: ({ nby: "Västby", asn: "Mellby", mla: "Östby" })[p.id] ?? p.name })),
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
  root.render(<NuPage admin={admin} now={now} pkg={pkg} clients={[]} choices={[]} asked={null} automation={null} />);
}
window.showRequests = (count, admin = true) => render(requests.slice(0, count), admin);
window.showRequests(1);
