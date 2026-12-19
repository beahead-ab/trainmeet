// Synthetic participant view. All requests are answered by the test.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/fonts.css";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "@trainmeet/hubben/bana.css";
import "../src/trafikledning.css";
import { DeltagarePage } from "../src/Deltagare";
import { grimslov, longLine } from "../../skarmar/e2e/grimslov";

const root = createRoot(document.getElementById("root"));
window.visa = (meet_id = "grimslov", access = true, language = "sv", version = 1, minute, run_key = "a", nowStatus = "ready", traffic_day = "sat") => {
  const now = meet_id ? {
    meet_id, name: meet_id === "grimslov" ? "Grimslöv 2027" : "Vårträffen", version, switch_revision: "revision-" + version, traffic_day, game_day: 2,
    clock: { time: "14:32", seconds: 52320, running: true, speed: 4, game_day: 2 },
    places: [], legs: [
      { leg: "l1", train: "t116", train_number: "116", from_place: "nby", to_place: "asn", section: "nby-asn", state: "planned", departure: "14:33", arrival: "14:40" }
    ], clearances: [], changes: [],
  } : null;
  if (now && minute !== undefined) {
    now.clock.time = "14:" + minute;
    now.clock.seconds = 14 * 3600 + minute * 60;
    now.legs = [{ leg: "l2", train: "t8042", train_number: "8042", section: "s-asn-mla",
      from_place: "mla", to_place: "asn", state: "on_the_way", departure: "14:29", arrival: "14:40" }];
    if (minute === 33) now.legs.push({ leg: "l3", train: "t116", train_number: "116", section: "s-nby-asn",
      from_place: "nby", to_place: "asn", state: "arrived", departure: "14:24", arrival: "14:33" });
  }
  if (now) now.run_key = run_key;
  root.render(<DeltagarePage now={now} nowStatus={nowStatus} elapsedMs={0} message="" accessKey={access} language={language} onLogIn={() => {}} />);
};
window.visa();

// The same trains, time and input data as Översikt (images 11 and 12).
window.bildprov = (participant, { language = "sv", nowStatus, run_key, version = 1, branch, double, missingSection, arrived, time, stabling } = {}) => {
  const { now, pkg } = grimslov();
  Object.assign(now, { version, run_key });
  if (branch) Object.assign(now.legs.find(l => l.train_number === "5502"), { state: "on_the_way", departure: "14:29", arrival: "14:39" });
  if (double) Object.assign(now.legs.find(l => l.train_number === "177"), { state: "on_the_way", departure: "14:24", arrival: "14:34" });
  if (stabling) now.legs.find(l => l.train_number === "6131").terminus = {
    arrived_at: "14:30", stabling_at: stabling, set_aside: false,
  };
  if (missingSection) now.legs.find(l => l.train_number === "177").section = "unknown";
  if (arrived) now.legs.find(l => l.train_number === "8042").state = "arrived";
  if (time) {
    now.clock.time = time;
    now.clock.seconds = Number(time.slice(0, 2)) * 3600 + Number(time.slice(3)) * 60;
  }
  root.render(<DeltagarePage now={now} nowStatus={nowStatus} elapsedMs={0} message="" language={language}
    initial={{ participant, pkg }} accessKey={participant.full} onLogIn={() => {}} />);
};

window.longLine = (participant, language = "sv") => {
  const { now, pkg } = longLine(true);
  now.legs.push({ leg: "last", train: "last", train_number: "6131", section: "s14",
    state: "arrived", from_place: "p12", to_place: "p15", track: "3", arrival: "14:30" });
  now.legs.push({ ...now.legs.at(-1), leg: "shared", train: "shared", train_number: "6132" });
  root.render(<DeltagarePage now={now} elapsedMs={0} message="" language={language}
    initial={{ participant, pkg }} accessKey={participant.full} onLogIn={() => {}} />);
};

window.events = (count, language) => {
  const now = {
    meet_id: "grimslov", name: "Grimslöv 2027", version: 1, traffic_day: "sat", game_day: 2,
    clock: { time: "14:32", seconds: 52320, running: true, speed: 4, game_day: 2 },
    places: [], changes: [], clearances: [],
    legs: Array.from({ length: count }, (_, i) => ({
      leg: "l" + i, train: "t" + i, train_number: String(116 + i), from_place: "nby", to_place: "asn",
      section: "nby-asn", state: "planned", departure: "14:" + (33 + i), arrival: "14:" + (43 + i),
    })),
  };
  root.render(<DeltagarePage now={now} elapsedMs={0} message="" accessKey={true} language={language} onLogIn={() => {}} />);
};
