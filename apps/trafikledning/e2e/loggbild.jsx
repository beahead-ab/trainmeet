// The actual Hub header and Logg, with a simulated dispatcher and no live endpoints.
import React from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "@trainmeet/hubben/bana.css";
import "@trainmeet/hubben/hubben.css";
import "../src/trafikledning.css";
import { App } from "../src/App";
import { api, hub } from "../src/api";
import { example } from "./logg-exempel.mjs";

const { events, refusals } = example();
const places = [["mb","Mellby"],["ob","Östby"],["vb","Västby"],["fy","Fy Syd"],
  ["long","Mellbygodsbangårdens södra infart"]].map(([place,name]) => ({place,name,code:place.toUpperCase()}));
const numbers = [...new Set(events.map(e => e.train).filter(Boolean))];
const now = {
  meet_id:"test", name:"Grimslöv 2027", game_day:1, version:2, traffic_day:"sat",
  clock:{time:"14:32", seconds:52324, running:true, speed:4, game_day:1},
  places, legs:numbers.map(train => ({train,train_number:train})), clearances:[],
  jump:{seq:events.find(e => e.kind === "clock.jump").seq, from_time:"06:00", to_time:"08:40"},
};
hub.now = async () => now;
hub.version = async () => null;
hub.info = async () => ({name:"Hubben",logged_in:true,admin:false,meet_role:"dispatcher",person:"Provare"});
hub.clients = async () => [1,2,3].map(id => ({client_id:String(id),kind:"tkl",status:"waiting"}));
hub.meets = api.archives = async () => [];
api.package = async () => ({meet:{id:now.meet_id}, places:[], trains:[], sections:[]});
const mark = fn => fn(new Headers({"X-TrainMeet-Run":"illustration"}));
api.log = async (place, number, headers) => {
  mark(headers);
  return events.filter(e => (!place || e.place === place) && (!number || e.train === number));
};
api.refusals = async headers => { mark(headers); return refusals; };
history.replaceState(null,"","/drift/logg");
createRoot(document.getElementById("root")).render(<App />);
