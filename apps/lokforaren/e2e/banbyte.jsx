import React, { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "../src/lokforaren.css";
import { Screen } from "../src/App";
import { Lok } from "../src/store";
import { api } from "../src/api";

const clock = {time:"06:00",seconds:21600,speed:4,running:true,game_day:1};
const service = {kind:"duty",id:"d1"};
const lok = new Lok();
lok.setLanguage("sv");
api.korplan = async () => ({service,clock,rows:[],settings:{reality:false,clearances:false,arrival:false}});
api.hub = async () => ({});
api.now = async () => ({clock,name:"Prov",places:[]});
function Card() {
  const state = useSyncExternalStore(lok.subscribe, lok.getState);
  return <Screen lok={lok} state={state} now={lok.clock.seconds()} />;
}
window.answer = (id, number) => ({
  driver:{id,name:"Provförare",level:"medium"},
  service:{
    service, number, taken:true, driver:id, trains:["101"],
    start:{time:"06:00",place:"nby",place_name:"Norrby"},
    end:{time:"07:00",place:"nby",place_name:"Norrby"},
  },
  clock, settings:{}, revision:4,
});
window.lok = lok;
createRoot(document.getElementById("root")).render(<Card />);
