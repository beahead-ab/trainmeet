// Planering in isolation, the five sections and eight places of hub/bana.jpg.
import "./data.jsx";
import { hub } from "@trainmeet/hubben";
import { planning } from "../src/api";
const original = planning.draft;
const points = Object.fromEntries(["FyN", "Vby", "Eku", "Mly", "Trp", "Öby", "FyS"].map((code, i) => [code, { x: i*45, y: 20 }]));
points.Sjö = { x: 195, y: 95 };
const both = () => ["two", "readerTwo"].includes(window.mode);
const reader = () => ["reader", "readerTwo"].includes(window.mode);
const withImage = () => both() || ["picture", "incomplete", "cad", "other"].includes(window.mode);
const trackLinks = [
  ["FyN", "Vby"], ["Vby", "Eku"], ["Eku", "Mly"], ["Mly", "Öby"], ["Öby", "FyS"], ["Mly", "Sjö"],
].map(([a,b]) => ({a,b,double:b === "Öby"}));
planning.picture = async () => {
  if (!withImage()) return null;
  const shown = { ...points };
  if (window.mode === "incomplete") delete shown.Sjö;
  return { source: window.mode === "other" ? "changed" : "2", page: 1, points: shown, links:trackLinks };
};
planning.draft = async id => {
  const draft = structuredClone(await original(id));
  if (draft.revision === 6) window.refreshed = true;
  const pkg = draft.package;
  pkg.sections.forEach(s => { s.source_ids = {planning_json:s.id}; });
  const c = pkg.sections.find(s => s.id === "C");
  c.parts[0].id = "C.1";
  Object.assign(c, {side_at_a:"right",side_at_b:"left",clearance_mode:null});
  const couple = (code, side, name) => {
    const place = pkg.places.find(p => p.id === code);
    const outside = {
      format:"trainmeet.station-outside/1", station_id:code, name:place.name,
      tracks:[{id:"1",label:"1"}], exits:[{id:"out",side,name}],
    };
    place.station = {station_id:code,version:3,outside,exit_map:{C:"out"}};
  };
  if (pkg.places.some(p => p.id === "Mly")) couple("Mly","right","mot Östby");
  couple("Öby","left","mot Mellby");
  const source = draft.facts.find(f => f.ref === "section:C");
  source.certainty = "sure";
  source.origins = ["Klareringssträcka 12, två spår","Två linjer Mellby–Östby","Möten 14:05 och 15:40 mellan driftplatserna","Mellby och Östby har två utfarter mot varandra"]
    .map((at,i) => ({at,source:["0","2","3","4"][i]}));
  draft.sources[0].kind = "planning_json";
  if (window.mode === "part" || window.mode === "mixed") {
    if (window.mode === "part") {
      draft.facts = draft.facts.filter(f => f.certainty !== "unsure");
      pkg.places.find(p => p.id === "Öby").station = null;
    }
    draft.facts.push({ref:"part:C.1",certainty:"unsure",origins:[{source:"2",at:"Torp"}]});
  }
  if (!withImage()) draft.sources = draft.sources.filter(s => s.kind !== "track_picture");
  if (withImage()) {
    pkg.display = { reference_layout: { ...points } };
    if (window.mode === "incomplete") delete pkg.display.reference_layout.Sjö;
    if (window.mode === "cad" || both()) {
      draft.assembly = { source: "5", name: "Provhallen" };
      if (both()) {
        draft.cad_places = Object.fromEntries(pkg.places.map(p => [p.id, "cad-" + p.id]));
        draft.assembly.places = pkg.places.map(({id,name}) => ({
          id: "cad-" + id, name, at: { x: points[id].x * 25, y: (id === "Sjö" ? -90 : Math.abs(points[id].x - 135) / 3) * 25 },
        }));
        draft.assembly.links = pkg.sections.flatMap(s => s.parts.map(p => ({
          a: "cad-" + p.from_place, b: "cad-" + p.to_place, tracks: s.tracks === "double" ? 2 : 1,
        })));
      }
      draft.facts.push({ ref: "display:map", certainty: "sure", origins: [{ source: "5", at: "CAD" }] });
    }
  }
  if (reader()) {
    draft.facts = draft.facts.filter(f => f.ref === "display:map");
    pkg.places.forEach(p => { p.station = null; });
  }
  return draft;
};
window.mode = new URL(performance.getEntriesByType("navigation")[0].name).searchParams.get("mode");
if (reader()) hub.info = async () => ({name:"Pi",admin:false,logged_in:false});
history.replaceState(null,"","/planering/grimslov/bana");
