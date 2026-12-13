import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "../src/trafikledning.css";
import { LoggPage } from "../src/Logg";

// Two runs can use the same plan and station codes. The headers distinguish them.
const now = {
  meet_id: "test", name: "Grimslöv", game_day: 1, version: 2,
  places: [{ place: "mb", name: "Mellby" }, { place: "ob", name: "Östby" }],
  legs: [{ train: "a", train_number: "116" }, { train: "b", train_number: "116" }],
};
const archive = new URLSearchParams(location.search).has("archive");
createRoot(document.getElementById("root")).render(
  <LoggPage admin={!archive} allowArchive={archive} now={now} clients={[]} navigate={() => {}} />
);
