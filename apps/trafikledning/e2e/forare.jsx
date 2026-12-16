// Local test data only. Switch meets and complete pending reads in any order.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import { DRIFT_TABS, Sidhuvud } from "@trainmeet/hubben";
import "../src/trafikledning.css";
import { ForarePage } from "../src/Forare";
import { KlienterPage } from "../src/Klienter";
import { api, hub, Problem } from "../src/api";

const root = createRoot(document.getElementById("root"));
const header = location.search === "?sidhuvud" ? createRoot(document.getElementById("huvud")) : null;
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
window.meet = (id, loggedIn = true, language = "sv", time = "05:26") => {
  document.getElementById("root").className = "drift";
  const current = "/drift/forare";
  const [h, m] = time.split(":").map(Number);
  const now = { meet_id: id, name: "Höstträffen", version: 1, traffic_day: "mon", game_day: 1, places: [],
    clock: { time, seconds: h * 3600 + m * 60, speed: 4, running: true } };
  header?.render(<Sidhuvud hubName="Exempelklubben" admin={loggedIn} loggedIn={loggedIn} current={current}
    bottom={{ label: "Drift", items: DRIFT_TABS.map(([label, href]) => ({ label, href, current: href === current })) }}
    now={now} elapsedMs={0} waiting={0} choices={[]} asked={null} menu={null}
    joining={null} joinedAt={0} navigate={() => {}} onMenu={() => {}} onLogOut={() => {}} />);
  root.render(
    <ForarePage loggedIn={loggedIn} now={now} language={language} onMessage={message} navigate={() => {}} />
  );
};
function message(text) { window.notice = text; }
const requests = [];
api.locoLeadCode = hub.giveCode = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
window.issued = () => requests.length;
window.complete = (seconds) => {
  const request = requests.shift();
  if (seconds === null) request.reject(new Problem("Private detail", 403));
  else request.resolve({ code: "••••••", expires: new Date(Date.now() + seconds * 1000).toISOString() });
};
window.dispatcher = (id) => {
  document.getElementById("root").className = "klientsida";
  root.render(<KlienterPage key={id} admin clients={[]} now={{
    meet_id: id, places: [{ place: "cda", name: "Charlottendal" }],
  }} letIn={[
    { person: "a", name: "Jon Eriksson", role: "loco_lead", since: "2026-01-01T04:58:00Z", until: "2026-01-08T04:58:00Z" },
    { person: "b", name: "Maja Lund", role: "dispatcher", since: "2026-01-01T05:10:00Z", until: "2026-01-08T05:10:00Z" },
  ]} onMessage={message} />);
};
window.meet("A");

// TRAFIK-33, LF16/17/22. Replay the two approved examples and a second paper.
window.commands = [];
window.board = (mode = "services", lead = false, firstStatus = "waiting") => {
  const withPaper = mode !== "services";
  const services = withPaper ? [
    offer("12", "Särö", "Charlottendal", "02:20", "Olle"),
    offer("13", "Träkvista", "Gårdsjö", "02:35", "Maja"),
    offer("14", "Charlottendal", "Särö", "03:05"),
    offer("16", "Särö", "Träkvista", "03:20", "Jon"),
  ] : offers;
  const drivers = services.filter((s) => s.taken).map((service) => ({
    driver: { id: service.number, name: service.driver_name, initials: service.driver_name[0], level: "easy" }, service,
    position: service.number === "19" ? { state: "done", place: "Charlottendal" }
      : service.driver_name === "Jon" ? undefined
        : { state: "on_the_way", train_number: service.number === "20" ? "2231" : "2512", from_place: service.start.place_name, to_place: service.end.place_name, delay: service.number === "20" ? 2 : 0 },
    message: service.number === "20" ? { model_time: "05:26", kind: "delayed", service_number: "20", driver_name: "Kim", seq: 1 } : undefined,
  }));
  const papers = [];
  function addPaper(name, number, train, status) {
    const service = { ...offer(number, "Charlottendal", "Särö", "03:01", name), service: { kind: "paper", id: name }, trains: [train], paper: status };
    drivers.push({ driver: { name, id: name, level: "medium" }, service });
    papers.push({
      paper: name, service: service.service, status, driver: name, driver_name: name, number, train_number: train, operator: "Green Cargo",
      start: service.start, end: { ...service.end, time: "05:36" }, pages: 4, model_time: "02:50", paid_by: "meet",
      photos: [1, 2, 3, 4].map((n) => "/fixture/" + name + "/" + n),
      rows: [{ place: "Cda", place_name: "Charlottendal", departure: "03:21", note: "Koppla Rd2 1043", track: "52" },
        { place: "G", place_name: "Gårdsjö", arrival: "03:32", departure: "03:34", track: "3" },
        ...Array.from({ length: 60 }, (_, i) => ({ place: "A", place_name: "Uppehåll " + (i + 1), arrival: "04:20", unreadable: i === 9 }))],
      said: "Ingen tjänst startar 03:01 vid Charlottendal.", candidates: [services[2], services[1]],
    });
  }
  if (withPaper) {
    addPaper("Sara", "24", "G 4521", firstStatus);
    if (mode === "two") addPaper("Mia", "14", "G 4632", "waiting");
  } else drivers.push({ driver: { id: "free", name: "Sara", level: "easy", state: "pause" } });
  const result = {
    drivers, services: { kind: "duty", services: [...services].reverse() }, settings: { reality: true, clearances: true, arrival: false },
    may_hand_out: true, may_set: !lead, names_shown: true, papers, messages: drivers.flatMap((d) => d.message ? [d.message] : []),
  };
  for (const action of ["handOut", "takeBack", "approvePaper", "rejectPaper"]) {
    api[action] = async (...args) => { window.commands.push([action, ...args]); return result; };
  }
  pending.shift()(result);
};
