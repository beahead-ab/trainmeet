// The same ten trains as the screen fixture, with earlier and later services for the timeline.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/design/fonts.css";
import "@trainmeet/hubben/hubben.css";
import "@trainmeet/hubben/bana.css";
import "../src/trafikledning.css";
import { NuPage } from "../src/Nu";
import { grimslov } from "../../skarmar/e2e/grimslov";

const root = createRoot(document.querySelector("#root"));
const { now, pkg } = grimslov();
const hhmm = m => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
for (let i = 0; i < 54; i++) {
  const start = 6 * 60 + Math.floor(i / 2) * 32 + (i % 2) * 15;
  const number = String(500 + i);
  const train = "e" + number;
  const departure = hhmm(start);
  const arrival = hhmm(start + 11);
  const leg = train + "-from";
  pkg.trains.push({id: train, number, train_type: "Pt", days: ["fri","sat","sun"], calls:[
    {id:leg, place:"n", departure}, {id:train+"-to",place:"v", arrival},
  ]});
  now.legs.push({leg, train, train_number:number, section:"A", from_place:"n", to_place:"v", departure, arrival,
    state: start < 872 ? "arrived" : "planned", clearance_id:null});
}
const choices = [4,5].map(version => ({meet: now.meet_id, version}));
const day = {mode: "manual", time: "04:00", suggested: "05:00", next_game_day: 3, next_traffic_day: "sun"};
window.writes = [];
const write = change => window.writes.push(change);
window.show = ({clock, admin = true, elapsedMs = 0, stale = false, ...changes} = {}) => {
  const snapshot = {...now, version: 4, day, ...changes, clock: {...now.clock, ...clock}};
  root.render(<NuPage admin={admin} now={snapshot} elapsedMs={elapsedMs} stale={stale} pkg={admin ? pkg : null} onClock={write} onNewDay={write}
    clients={[]} choices={choices} asked={null} automation={null}/>);
};
window.show();
