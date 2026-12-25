// Planering in isolation, the five sections and eight places of hub/bana.jpg.
import "./data.jsx";
import { hub, Problem } from "@trainmeet/hubben";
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
const silence = signal => new Promise((_, reject) => {
  const stop = () => reject(new Problem("Inget svar.", 0));
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
});
planning.draft = async (id, signal) => {
  const draft = structuredClone(await original(id));
  if (draft.revision === 6 && window.mode === "offlineReview") throw new Problem("Nätet bröts", 0);
  if (draft.revision === 6) window.refreshed = true;
  if (window.sent.length && window.mode === "lostChoiceOffline") throw new Problem("Nätet bröts", 0);
  const pkg = draft.package;
  pkg.meet = draft.meet;
  pkg.sections.forEach(s => { s.source_ids = {planning_json:s.id}; });
  const c = pkg.sections.find(s => s.id === "C");
  if (window.sent.length && window.mode === "lostChoice") {
    draft.revision = 5;
    c.tracks = "single";
  }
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
  if (["route", "lateRoute", "lostRoute", "lateRouteOffline", "lostRouteOffline", "differentRoute", "silentRoute", "silentRouteOffline"].includes(window.mode)) {
    // Start just before adding C in the sketch. Other sections can still collide.
    pkg.sections = pkg.sections.filter(s => s.id !== "C");
    draft.facts = draft.facts.filter(f => !f.ref.startsWith("section:C"));
    if (window.savedPath && window.mode === "silentRouteOffline") return silence(signal);
    if (window.savedPath && window.mode.endsWith("Offline")) throw new Problem("Nätet bröts.", 0);
    if (window.savedPath) return window.savedPath;
    planning.addSections = async (meet, given, signal) => {
      window.sent.push({meet, given});
      await new Promise(resolve => setTimeout(resolve, 160));
      if (window.mode.startsWith("lateRoute")) {
        window.savedPath = {...draft, revision: 7, meet:{...draft.meet, name:"Grimslöv 2027 · Nytt underlag"}};
        throw new Problem("Utkastet har ändrats. Granska det nya underlaget och välj igen.", 412);
      }
      const parts = [["Mly","Trp","Öby"], ["Öby","Sjö"]];
      const added_sections = parts.map((path,i) => ({
        id: "plan-"+i, place_a:path[0], place_b:path.at(-1), tracks:given.tracks[i], clearance_mode:null,
        parts:path.slice(1).map((to_place,k) => ({id:i+"-"+k,from_place:path[k],to_place})),
      }));
      if (window.mode === "differentRoute") added_sections[1].tracks = "double";
      window.savedPath = {...draft, revision: draft.revision+1, added_sections,
        package:{...pkg, sections:[...pkg.sections,...added_sections]}};
      if (window.mode.startsWith("silentRoute")) return silence(signal);
      if (window.mode.startsWith("lostRoute")) throw new Problem("Inget svar.", 0);
      return window.savedPath;
    };
  }
  if (reader()) {
    draft.facts = draft.facts.filter(f => f.ref === "display:map");
    pkg.places.forEach(p => { p.station = null; });
  }
  return draft;
};
if (reader()) hub.info = async () => ({name:"Pi",admin:false,logged_in:false});
history.replaceState(null,"","/planering/grimslov/bana");
