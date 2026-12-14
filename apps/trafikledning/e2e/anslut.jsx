// Synthetic responses only. No live meet or credentials.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { hub, Sidhuvud, useHub } from "@trainmeet/hubben";

let meet = "Grimslöv 2027";
let allowed = true;
const pending = [];
hub.info = async () => ({ name: "Pi Grimslöv", logged_in: true, admin: allowed });
hub.now = async () => ({
  meet_id: meet, name: meet, version: 1, traffic_day: "sat", game_day: 1,
  clock: { time: "14:32", seconds: 52320, speed: 4, running: false, game_day: 1 },
  places: [], legs: [], clearances: [],
});
hub.logOut = async () => { allowed = false; return {}; };
hub.version = async () => ({});
hub.clients = async () => Array.from({ length: 3 }, () => ({ status: "waiting" }));
hub.meets = async () => [];
const originalFetch = window.fetch;
window.fetch = (url, init) => url === "/api/drift/1/connect"
  ? new Promise((resolve, reject) => pending.push({ resolve, reject }))
  : originalFetch(url, init);
window.count = () => pending.length;
window.answer = (code, run = "a".repeat(64)) => pending.shift().resolve(
  Response.json({ code, url: "https://example.invalid/box#kod=" + code }, {headers: {"X-TrainMeet-Run": run}}),
);
window.fail = () => pending.shift().reject(new Error("offline"));
function Header() {
  const state = useHub();
  window.switchMeet = async (id) => { meet = id; await state.readNow(); };
  window.logout = state.logOut;
  window.access = async (value) => { allowed = value; await state.readInfo(); };
  return <>
    <Sidhuvud {...state.header({ current: "/drift/klienter", navigate: () => {} })} />
    <main id="innehall" style={{ minHeight: 4200 }}>
      <h1>Klienter</h1>
      <button type="button">Bakom panelen</button>
    </main>
  </>;
}
createRoot(document.getElementById("root")).render(<Header />);
