// The real shared header with synthetic polling updates. No traffic is started.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "@trainmeet/design/design.css";
import "../src/hubben.css";
import { Sidhuvud } from "../src/Sidhuvud";
import { PROVBANAN } from "../src/traff";

const first = {
  run_key: "a".repeat(64), run_started: "2026-12-14T05:30:00Z",
  meet_id: "grimslov", name: "Grimslöv 2027", version: 4, traffic_day: "sat", game_day: 1,
  clock: { time: "14:32", seconds: 52320, speed: 4, running: true, game_day: 1 },
};
const choices = [
  { value: "grimslov:4", meet: "grimslov", version: 4, name: "Grimslöv 2027", note: "version 4" },
  { value: "varnamo:6", meet: "varnamo", version: 6, name: "Värnamo Moduldagar", note: "version 6" },
  { value: "grimslov:5", meet: "grimslov", version: 5, name: "Grimslöv 2027", note: "version 5" },
  PROVBANAN,
];
window.starts = [];

function Preview() {
  const [now, setNow] = useState(first);
  const [header, setHeader] = useState({current: "/planering", viewed: null});
  window.showHeader = change => setHeader(value => ({...value, ...change}));
  const [menu, setMenu] = useState(null);
  const [available, setAvailable] = useState(choices);
  window.updateNow = change => setNow(value => ({ ...value, ...change }));
  window.longList = () => setAvailable([
    ...choices.slice(0, -1),
    ...Array.from({ length: 28 }, (_, index) => ({
      value: `long:${index + 1}`, meet: "long", version: index + 1,
      name: "En lång träff med stationer från många klubbar och enextraordentligtlångnamndel",
      note: `version ${index + 1}`,
    })),
    PROVBANAN,
  ]);
  window.withdrawCurrent = withdrawn => setAvailable(withdrawn ? choices.filter(choice => choice.value !== "grimslov:4") : choices);
  return <>
    <Sidhuvud hubName="Provhubben" admin owner loggedIn
      now={now} elapsedMs={0} waiting={3} choices={available} asked={null} menu={menu}
      joining={null} joinedAt={0} navigate={() => {}} onMenu={setMenu}
      onStart={(choice, day) => { window.starts.push({ meet: choice.meet, version: choice.version, traffic_day: day }); setMenu(null); }}
      onLogOut={() => {}} {...header} />
    <main id="innehall"><h1>Träffar</h1><p>Isolerat prov av träffväljaren.</p></main>
  </>;
}
createRoot(document.getElementById("root")).render(<Preview />);
