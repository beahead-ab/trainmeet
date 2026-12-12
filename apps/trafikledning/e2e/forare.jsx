// Local test data only. Switch meets and complete pending reads in any order.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { ForarePage } from "../src/Forare";
import { api, Problem } from "../src/api";

const root = createRoot(document.getElementById("root"));
const offer = (number, from, to, start, driver_name) => ({
  service: { kind: "duty", id: number }, number, trains: [], taken: !!driver_name, driver_name,
  start: { time: start, place_name: from }, end: { place_name: to },
});
const offers = [
  offer("19", "Träkvista", "Charlottendal", "04:20", "Olle"),
  offer("20", "Särö", "Träkvista", "05:00", "Kim"),
  offer("24", "Gårdsjö", "Gårdsjö", "05:00"),
  offer("25", "Träkvista", "Gårdsjö", "05:00", "Maja"),
  offer("32", "Charlottendal", "Särö", "05:39", "Jon"),
  offer("33", "Träkvista", "Träkvista", "05:42"),
];
const pending = [];
api.drivers = () => new Promise((resolve) => pending.push(resolve));
api.driverJoining = async () => ({ code: "000000", url: "https://example.invalid/fixture" });
api.driverSettings = async () => { throw new Problem("Nekad", 403); };
window.pendingReads = () => pending.length;
window.answer = (name, taken = false, lead = false) => {
  const services = offers.map((s) => taken && s.number === "24" ? { ...s, taken: true, driver_name: "Bo" } : s);
  const drivers = services.filter((s) => s.taken).map((service) => ({
    driver: { id: service.number, name: service.driver_name, level: "easy" }, service,
  }));
  drivers.push({ driver: { id: "free", name, level: "easy" } });
  pending.shift()({
    drivers, services: { kind: "duty", services }, settings: { reality: true, clearances: true, arrival: false },
    may_hand_out: true, may_set: !lead, names_shown: true,
  });
};
window.meet = (id, loggedIn = true) => root.render(
  <ForarePage loggedIn={loggedIn} now={{ meet_id: id, version: 1, places: [], clock: { time: "05:26" } }} language="sv" navigate={() => {}} />
);
window.meet("A");
