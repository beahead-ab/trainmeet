// The same instant in each picture. No running Hub or Wi-Fi credentials.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "@trainmeet/design/fonts.css";
import "@trainmeet/hubben/bana.css";
import "../src/skarm.css";
import { Screen } from "../src/App";

const root = createRoot(document.querySelector("#root"));

window.showClock = ({ view = "clock", running = true, reason, theme = "morkt", wifi = true }) => {
  const picture = {
    view, name: "Entrén", meet: "Grimslöv 2027", traffic_day: "sat",
    clock: { time: "14:32", seconds: 14 * 3600 + 32 * 60 + 20, game_day: 2, speed: 4, running },
    now: null, package: null, share: { wifi, link: "http://trainmeet.local/" },
    ...(reason === undefined ? {} : { stop_reason: reason }),
  };
  flushSync(() => root.render(<Screen picture={picture} theme={theme} fetchedAt={0} now={0} message="" code="" />));
};
window.showClock({});
