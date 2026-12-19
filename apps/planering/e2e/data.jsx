// Isolated Planering. No real draft, meet, session or network.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/hubben.css";
import "../src/planering.css";
import { hub, Problem } from "@trainmeet/hubben";
import { planning } from "../src/api";
import { App } from "../src/App";

const rows = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const places = [
  ["FyN", "Fy Norr", "shadow_yard", "209", 6], ["Vby", "Västby", "manned", "201", 3],
  ["Eku", "Ekudden", "halt", null, 1], ["Mly", "Mellby", "manned", "201", 6],
  ["Sjö", "Sjöhagen", "remote", "202", 2], ["Trp", "Torp", "halt", null, 1],
  ["Öby", "Östby", "manned", "203", 3], ["FyS", "Fy Syd", "shadow_yard", "210", 5],
].map(([code, name, kind, phone, count]) => ({
  id: code, code, name, kind, phone, remote_from: kind === "remote" ? "Mly" : null,
  tracks: rows(count, (i) => ({ name: code === "Mly" && i >= 4 ? ["5a", "5b"][i-4] : String(i+1), sort_order: i })),
}));
const sections = [["FyN","Vby"],["Vby","Eku","Mly"],["Mly","Trp","Öby"],["Öby","FyS"],["Mly","Sjö"]].map((path,i) => ({
  id: "ABCDE"[i], source_ids: {planning_json: "ABCDE"[i]}, place_a: path[0], place_b: path.at(-1), tracks: i === 2 ? "double" : "single",
  clearance_mode: i === 4 ? "direct" : "requested",
  parts: path.slice(1).map((to_place,j) => ({ id: i+"-"+j, from_place: path[j], to_place })),
}));
const sources = rows(6, (i) => ({
  id: String(i),
  filename: ["Grimslöv.json", "Stationer.zip", "Banan.pdf", "Tidtabell.pdf", "Mellby.station.json", "Hallens anläggning.json"][i],
  kind: ["planning_json", "station_lists", "track_picture", "graph_picture", "station_outside", "cad_assembly"][i],
  size: 2048 * (i + 1), level: [4, 1, 2, 3, 4, 2][i], added: "2026-11-14T08:00:00Z",
  pages_read: [null, null, 2, 1, null, null][i],
}));
const outside = {
  format: "trainmeet.station-outside/1", station_id: "mly-tkl", name: "TKL Mellby",
  tracks: ["1","2","3","4","5a","5b"].map(id => ({ id, label: id })),
  exits: [
    { id: "west", name: "Mot Västby", side: "left" },
    { id: "east", name: "Mot Östby", side: "right" },
    { id: "branch", name: "Mot Sjöhagen", side: "right" },
  ],
  sides: [{side:"left",label:"mot Västby"},{side:"right",label:"mot Östby"}],
};
const station = { outside, version: 3, station_id: outside.station_id, exit_map: { B: "west", C: "east", E: "branch" } };
places.find(p => p.id === "Mly").station = station;
const draft = {
  stations: [
    { outside, version: 3, source: "4" },
    { outside: { ...outside, name: "Alternativ", station_id: "alt", sides: [] }, version: 1, source: "4" },
  ],
  revision: 4, meet: { id: "grimslov", name: "Grimslöv 2027", clearance_mode: "requested" },
  package: {
    places, sections, trains: rows(64, (i) => ({
      id: "t"+i, number: String(8572+i), days: ["sat"],
      calls: rows(i < 28 ? 7 : 6, (j) => ({ id: i+"-"+j, place: places[j].id, stops: true })),
    })),
    duties: rows(12, (i) => ({ id: "d"+i, name:String(i+1), legs: [
      { train:"t"+i, from_call:i+"-0", to_call:i+"-2" },
      { train:"t"+i, from_call:i+"-2", to_call:i+"-4" },
    ] })), turns: rows(6, (i) => ({ id: String(i) })),
    shunting: rows(3, (i) => ({ id: String(i) })),
  },
  report: {
    source: "0", level: 4, places: { manned: 3, remote: 1, shadow_yard: 2, halt: 2 }, sections: 5, trains: 64,
    calls: 412, duties: 12, turns: 6, shunting: 3, notes: ["Regel från planeringsfilen."],
    left_out: ["Tomt omlopp."],
    verdicts: [{ document: "Mellby.odt", place: "Mly", rows: 3, agreeing: 2, differences: ["En avvikelse."] }],
  },
  sources, facts: [...places, ...sections].map(({id}, i) => ({
    ref: (i < 8 ? "place:" : "section:") + id, certainty: ["sure","sure","unsure","sure","sure","likely","confirmed","sure","sure","sure","confirmed","unsure","sure"][i],
    origins: ["0","014","2","014","04","03","01","0","0","02","02","2","04"][i].split("").map(source => ({source, at:id})),
  })),
  questions: [{id:"q1", refs:["place:Mly"], answer:null, message:"Planen säger spår 5 för 8572. Mellby har 5a och 5b. Vilket menar planen?", alternatives:["5a","5b","Båda, välj per tåg"].map(label=>({label,value:label}))}],
};
hub.info = async () => ({ name: "Pi", admin: true, logged_in: true });
hub.version = async () => ({});
hub.clients = async () => rows(3, () => ({status: "waiting"}));
hub.meets = planning.meets = planning.proposals = async () => [];
hub.now = async () => ({
  run_key: "a".repeat(64), run_started: "2026-12-14T05:30:00Z",
  meet_id: "grimslov", name: draft.meet.name, version: 4, traffic_day: "sat", game_day: 1,
  clock: { time: "14:32", seconds: 52320, speed: 4, running: true, game_day: 1 },
});
planning.home = async meet => ({ meet, here: true, hub_name: "Molnet", generation: window.homeGeneration ?? 0 });
planning.check = async () => ({revision: current.revision, findings:[{id:"f", severity:"conflict", refs:[], message:"Kontroll"}]});
planning.versions = async () => [{number:4, published:"2027-03-12T09:14:00Z", checksum:"a".repeat(64)}];
planning.followers = async () => [];
let current = draft;
let release;
window.openMeet = (id) => {
  history.pushState(null, "", "/planering/"+id+"/data");
  window.dispatchEvent(new PopStateEvent("popstate"));
};
planning.answer = async () => {
  current = {...draft, revision: 7};
  return current;
};
planning.draft = async (id) => {
  if (id === "slow") await new Promise((resolve) => { release = resolve; window.waiting = true; });
  return id === "grimslov" ? current : {...draft, meet:{...draft.meet, id, name:"Plan "+id}};
};
window.release = () => release();
window.sent = [];
planning.change = (id, body) => new Promise((resolve, reject) => {
  window.sent.push(body);
  window.reply = (status) => {
    if (status !== 200) {
      if (status === 412) current = {...current, revision: 6, questions: [{...draft.questions[0], refs:["place:Vby"]}], package: {...current.package, places: places.filter(p => p.id !== "Mly"), duties:[]}};
      return reject(new Problem("Kunde inte spara", status));
    }
    const updated = current.package.places.map((p) => {
      const edit = body.changes.findLast(change => change.place === p.id && "phone" in change);
      const tracks = p.tracks.map(track => {
        const change = body.changes.findLast(item => item.place === p.id && item.track === track.name);
        return change ? { ...track, destinations:change.destinations } : track;
      });
      return { ...p, phone: edit ? edit.phone : p.phone, tracks: tracks.reverse() };
    });
    current = {...draft, revision: current.revision + 1,
      stations: draft.stations.map(s => s.version === 3 ? {...s, version: 4} : s),
      package: {...draft.package, places: updated}};
    resolve(current);
  };
});
if (location.search.includes("filer")) {
  const origins = [{ source: "0", at: "Tågbesök" }];
  for (const train of draft.package.trains) {
    for (const call of train.calls) {
      draft.facts.push({ ref: "call:" + call.id, certainty: "sure", origins });
    }
  }
  draft.facts.push({ ref: "call:0-2.track", certainty: "sure", origins });
}
if (location.search.includes("besok")) {
  places.find(place => place.id === "Mly").aliases = ["Vid kanalen", "Mellby C"];
  // 8572 comes back to Mellby after midnight. Both visits count.
  draft.package.trains[0].calls = [
    ["Vby", null, "23:40"], ["Eku", "23:48", "23:48"], ["Mly", "23:54", "23:57"],
    ["Trp", "23:59", "23:59"], ["Öby", "00:03", "00:13"], ["Mly", "00:23", "00:27"],
    ["Sjö", "00:38", null],
  ].map(([place, arrival, departure], j) => ({
    id: "0-" + j, place, arrival, departure, stops: arrival !== departure, day_offset: j > 3 ? 1 : 0,
  }));
}
const list = location.search.includes("list");
if (window.graphTrial) {
  const { draft, check } = window.graphTrial;
  draft.rulebook.train_types = [{code:"P",content:"passengers"}, {code:"G",content:"goods"}];
  planning.draft = async () => draft;
  planning.check = async () => check;
}
if (list && location.search.includes("empty")) {
  hub.info = async () => ({ name: "Hubben", logged_in: false });
  const initial = hub.now;
  hub.now = async () => ({ ...await initial(), meet_id: "provbanan", name: "Provbanan", version: 1 });
} else if (list) {
  const summaries = [
    ["grimslov", "Grimslöv 2027", "2027-03-27", "2027-03-29", 4, 64, 4, null],
    ["varnamo", "Värnamo 2026", "2026-11-13", "2026-11-15", 4, 212, 6, "Pi Värnamo"],
    ["mellby", "Höstträff Mellby", "2026-12-06", "2026-12-07", 2, 38, null, null],
    ["alby", "Vårträff 2026", "2026-04-04", "2026-04-05", 3, 96, 9, null],
  ].map(([id, name, first_date, last_date, level, trains, number, home], index) => ({
    meet: { id, name, first_date, last_date, country: "se" }, home, level, trains, places: [8, 17, 5, 12][index],
    questions: number ? 0 : 3, versions: number ? [{ number, published: first_date + "T14:32:00Z" }] : [],
  }));
  hub.meets = planning.meets = async () => summaries;
  hub.info = async () => ({ name: "Exempelklubben", logged_in: true, person: "CW", may_run: true });
  planning.idMeets = async () => summaries.slice(1, 3).map(({meet}) => ({
    ...meet, hub_meet: meet.id, club_name: "Exempelklubben", starts_on: meet.first_date, ends_on: meet.last_date,
  }));
  if (location.search.includes("compete")) {
    planning.meets = async () => window.saved ? summaries : summaries.slice(0, 2);
    planning.idMeets = async () => ["Grannklubben", "Exempelklubben"].map((club_name, index) => ({
      id: "00000000-0000-4000-b000-00000000000" + index, name: "Höstträff Mellby",
      club_name, starts_on: "2026-12-06", ends_on: "2026-12-07",
      hub_meet: window.saved && index ? "mellby" : null,
    }));
  }
  hub.start = async d => { window.sent.push(d); };
  const initial = hub.now;
  hub.now = async () => window.other ? {
    ...await initial(), run_key: "b".repeat(64), run_started: "2026-12-14T05:37:00Z",
    meet_id: "varnamo", name: "Värnamo 2026", version: 6,
  } : initial();
}
history.replaceState(null, "", list ? "/planering" : window.graphTrial ? "/planering/grimslov/graf" : "/planering/grimslov/data");
createRoot(document.getElementById("root")).render(<App />);
