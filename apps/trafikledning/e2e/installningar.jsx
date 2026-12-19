// The real App with synthetic Now and controllable reads/writes. No live hub.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { App } from "../src/App";
import { api, hub, Problem } from "../src/api";

let meet = "Grimslöv";
let version = 4;
let run = 1;
let admin = true;
const timers = new Map();
let number = 0;
window.setInterval = (fn, delay) => { timers.set(++number, { fn, delay }); return number; };
window.clearInterval = id => timers.delete(id);
window.tick = ms => [...timers.values()].filter(t => t.delay === ms).forEach(t => t.fn());
window.visit = (name, v = 4) => { meet = name; version = v; window.tick(2000); };
window.restart = () => { run++; window.tick(2000); };

const pending = new Map();
window.sent = [];
window.hold = name => pending.set(name, { waiting: true });
function answer(name, data) {
  if (!pending.get(name)?.waiting) return Promise.resolve(data);
  return new Promise((resolve, reject) => {
    pending.set(name, status => {
      if (status === 401 || status === 403) admin = false;
      if (status !== undefined) reject(new Problem("Avbrutet", status));
      else resolve(data);
    });
  });
}
window.waiting = name => typeof pending.get(name) === "function";
window.release = (name, status) => { pending.get(name)(status); pending.delete(name); };

hub.info = async () => ({ name: "Provhubben", admin, logged_in: admin, person: admin ? "CW" : null });
hub.version = async () => null;
hub.now = async () => ({
  meet_id: meet, name: meet, version, run_key: String(run).padStart(64, "0"), traffic_day: "sat", game_day: 1,
  clock: { time: "14:32", seconds: 52320, speed: 4, running: true, game_day: 1 },
  day: { mode: "manual", fixed: false, time: "05:00" },
  places: [{ place: "mly", name: "Mellby", code: "Mly" }, { place: "nby", name: "Norrby", code: "Nby" }],
  legs: [], clearances: [],
});
hub.clients = async () => Array.from({ length: 3 }, () => ({ status: "waiting" }));
hub.meets = async () => [];
const cloud = { cloud_name: "Molnet", address: "https://hub.example.org", versions: 2, heard: "2026-12-16T08:00:00Z" };
let rows = [
  { ...cloud, meet: "varnamo", meet_name: "Värnamo Moduldagar", home_here: true },
  { ...cloud, meet: "grimslov", meet_name: "Grimslöv med moduljärnvägsföreningarna i södra Sverige", home_here: false },
];
hub.cloud = () => answer("cloud", rows);
hub.handBack = async meet => {
  rows = rows.map(row => row.meet === meet ? { ...row, home_here: false } : row);
  return rows;
};
hub.takeHome = async meet => {
  rows = rows.map(row => row.meet === meet ? { ...row, home_pending: true } : row);
  throw new Problem("Molnhubben svarar inte.", 409);
};
window.cloudUpdate = (home_here, home_pending) => {
  rows = rows.map(row => row.meet === "varnamo" ? { ...row, home_here, home_pending } : row);
  window.tick(5000);
};
hub.ai = hub.wifi = async () => null;
hub.update = async () => ({ available: false, reason: "Prov" });
hub.clockSource = async () => ({ source: "drift", clock_name: "", url: "", user: "", poll_interval: 2 });
hub.tellurian = async () => ({ mode: "off", address: "", test_instance: false });
let preview = { name: "Provnätet", open: false, has_password: true, qr_revision: "a1".repeat(12) };
hub.meetWifi = async () => preview;
window.networkSaves = 0;
hub.saveMeetWifi = ({ name, open }) => {
  window.networkSaves++;
  preview = name
    ? { name, open, has_password: !open, qr_revision: "b2".repeat(12) }
    : { name: "", open: false, has_password: false };
  return answer("meet-wifi", preview);
};

api.automation = () => answer("automation", {
  settings: {
    enabled: true, lost_contact_minutes: 0, disturbance: "off", where: "both", seed: "",
    stabling: true, stabling_minutes: 5, late_stop_minutes: 2,
    answer_seconds: meet === "Grimslöv" ? version === 4 ? 3 : 6 : 9,
  },
});
api.setAutomation = settings => {
  window.sent.push([meet, settings.answer_seconds]);
  return answer("save", { settings });
};
const phones = () => [
  { place: "mly", phone: meet === "Grimslöv" ? "201" : "302" },
  { place: "nby", phone: "202" },
];
api.phones = () => answer("phones", phones());
api.setPhone = change => {
  window.sent.push([meet, change.place, change.phone]);
  return answer("phone", phones().map(row => row.place === change.place ? change : row));
};
api.daySettings = async settings => { window.sent.push([meet, settings]); };
history.replaceState(null, "", "/installningar" + location.hash);
createRoot(document.getElementById("root")).render(<App />);
