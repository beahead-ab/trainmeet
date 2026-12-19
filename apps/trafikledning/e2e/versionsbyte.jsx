// The real App, with synthetic meetings, controlled polls and no live writes.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { App } from "../src/App";
import { api, hub } from "../src/api";

const timers = new Map();
let number = 0;
window.setInterval = (fn, delay) => { timers.set(++number, { fn, delay }); return number; };
window.clearInterval = id => timers.delete(id);
window.tick = ms => [...timers.values()].filter(t => t.delay === ms).forEach(t => t.fn());

let revision = "a1";
let admin = true;
let waiting = false;
let leader;
window.contact = (heard, silent) => {
  leader = { hub_name: "Pi:n", heard, silent };
  window.tick(2000);
};
let allow = true;
let held = {};
window.hold = name => { held[name] = true; };
window.pending = name => typeof held[name] === "function";
window.release = name => { held[name](); delete held[name]; };
const respond = (name, value) => held[name] === true
  ? new Promise(resolve => { held[name] = () => resolve(value); })
  : Promise.resolve(value);
window.visit = (next, queued) => { revision = next; waiting = queued; window.tick(2000); };
window.access = (next, loggedIn) => { admin = next; allow = loggedIn; window.tick(15000); };
const trains = () => [revision.startsWith("a") ? "41" : "999"];
hub.info = async () => ({ name: "Provhubben", logged_in: allow, admin, person: allow ? "Test" : null });
hub.version = async () => null;
hub.clients = hub.meets = async () => [];
hub.logOut = () => { allow = admin = false; return respond("logout", {}); };
const correction = {
  call: "t105-nby", train: "t105", train_number: "105", place: "nby", place_name: "Norrby", days: ["sat"],
  before: { arrival: null, departure: "08:00", day_offset: 0, track: "1" },
  after: { arrival: null, departure: "08:10", day_offset: 0, track: "2" },
};
hub.now = () => respond("now", {
  ...(leader && { leader, run_key: "samma" }),
  meet_id: revision[0], name: "Träff " + revision[0], version: revision === "a-f5" ? 2 : 1, switch_revision: revision,
  corrections: revision === "a-f5" ? [correction] : [],
  traffic_day: "sat", game_day: 1, places: [], legs: [], clearances: [],
  changes: [{ change_id: "c1", status: "applied", change: { kind: "cancel", train: "t23" }, train_number: "23", made: "06:00" }],
  clock: { time: "14:30", seconds: 52200, speed: 4, running: false, game_day: 1 },
  switch: waiting ? { version: 2, waits_for: trains() } : null,
});
api.automation = async () => null;
api.versions = meet => {
  const versions = held.versions === true ? [1, 2, 3] : [1, 2];
  return respond("versions", versions.map(n => ({ meet, number: n, publication: { author: "Kim", hub_name: "Molnet", change_note: `Planen för ${meet} · v${n}` } })));
};
api.switchPreview = (version, drop = []) => respond("preview", {
  version, revision, changes: [], waits_for: trains(), drop,
  cannot_keep: revision === "a-conflict" && !drop.includes("c1") ? { c1: "Tåget finns inte i träffen." } : {},
});
window.sent = [];
const write = kind => async body => { window.sent.push([kind, body]); return respond("write", {}); };
api.switchVersion = write("switch");
api.forceSwitch = write("force");
api.callOffSwitch = write("call-off");
history.replaceState(null, "", "/drift");
createRoot(document.getElementById("root")).render(<App />);
