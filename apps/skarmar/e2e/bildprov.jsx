// The same instant in each picture. No running Hub or Wi-Fi credentials.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "@trainmeet/design/fonts.css";
import "@trainmeet/hubben/bana.css";
import "../src/skarm.css";
import { Screen } from "../src/App";
import { grimslov, longLine } from "./grimslov";

const root = createRoot(document.querySelector("#root"));

window.showClock = ({ view = "clock", running = true, reason, theme = "morkt", wifi = true, silent = false }) => {
  const picture = {
    view, name: "Entrén", meet: "Grimslöv 2027", traffic_day: "sat", leader_silent: silent,
    clock: { time: "14:32", seconds: 14 * 3600 + 32 * 60 + 20, game_day: 2, speed: 4, running },
    now: null, package: null, share: { wifi, link: "http://trainmeet.local/" },
    ...(reason === undefined ? {} : { stop_reason: reason }),
  };
  flushSync(() => root.render(<Screen picture={picture} theme={theme} fetchedAt={0} now={0} message="" code="" />));
};
window.showClock({});

window.showTraffic = (view, after = 0, { meet, running, silent = false, long = false, busy = false, stabling } = {}) => {
  const { pkg, now } = long ? longLine(busy) : grimslov();
  if (stabling !== undefined) {
    now.legs.find(leg => leg.train_number === "6131").terminus = {
      arrived_at: "14:30", stabling_at: stabling, set_aside: false,
    };
  }
  if (meet !== undefined) now.name = pkg.meet.name = meet;
  if (running !== undefined) now.clock.running = running;
  const picture = { view, name: "Entrén", meet: now.name, traffic_day: now.traffic_day, clock: now.clock, now, package: "demo", share: null, leader_silent: silent };
  flushSync(() => root.render(<Screen picture={picture} pkg={pkg} fetchedAt={0} now={after} message="" code="" />));
};
