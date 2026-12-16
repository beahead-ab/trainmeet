// Synthetic Höstträffen. No file, AI request or balance leaves the browser.
import "./data.jsx";
import { planning } from "../src/api";
import { hub } from "@trainmeet/hubben";

const read = planning.draft;
hub.now = async () => ({ name: "Höstträffen", meet_id: "host", version: 4, traffic_day: "sat", clock: { time: "14:32", seconds: 52320, speed: 4, running: true } });
const text = "Före start\nHämta ditt köruppdrag hos lokledaren. Kontrollera lokets adress innan du kör ut från uppställningen.\n\nPå linjen\nKör aldrig ut på linjen utan besked från tågklareraren eller körsignal. Högsta hastighet står i köruppdraget.\n\nOm något händer\nStanna tåget och säg till trafikledningen i appen eller hos närmaste tågklarerare.";
planning.draft = async () => {
  const d = structuredClone(await read("grimslov"));
  d.meet = { ...d.meet, name: "Höstträffen", id: "host", start: "2026-11-13", end: "2026-11-15" };
  d.package.about = { sv: { instructions: text }, en: { instructions: window.same ? text : "Read first." } };
  d.package.duties = Array.from({ length: 48 }, (_, i) => ({ id: "d"+i, name: "Tjänst "+(i+1), level: "medium", legs: [] }));
  d.package.duties[0] = {id:"d0",name:"1",level:"easy",legs:[{train:"t0",from_call:"0-0",to_call:"0-4"}]};
  d.package.attachments = [{ kind: "instructions", id: "i", filename: "Allmänna instruktioner.pdf", size: 124532 }];
  return d;
};
const settings = { payer: "meet", payer_title: "Träffen", available: 4200, per_page: 12, own_ai: null, trainmeet_ai: true, may_change: true };
planning.paperReading = async () => {
  if (window.failFirst) { window.failFirst = false; throw new Error("Avbrott"); }
  return settings;
};
planning.choosePaperReading = async (_, payer) => new Promise(resolve => {
  window.finishChoice = () => resolve({ ...settings, payer });
});
planning.change = async (id, body) => {
  const d = await planning.draft(id);
  const edit = body.changes[0];
  window.sent.push(edit);
  d.package.about[edit.language] = { ...d.package.about[edit.language], instructions: edit.text };
  d.revision++;
  return new Promise((resolve, reject) => {
    window.finishText = ok => ok ? resolve(d) : reject(new Error("Avbrott"));
  });
};
history.replaceState(null, "", "/planering/host/forarna");
