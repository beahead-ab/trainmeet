// Isolated App with the same draft and hub clock as Data. No real proposals or followers.
import "./data.jsx";
import { hub, Problem } from "@trainmeet/hubben";
import { planning } from "../src/api";

let home = { here: true, hub_name: "Molnet", generation: 0 };
let release;
let owner = true;
const current = hub.now;
window.current = {};
hub.now = async () => {
  if (window.current === null) throw new Error("Ingen kontakt med Drift");
  return { ...await current(), ...window.current };
};
hub.info = async () => ({ name: "Pi", admin: owner, logged_in: true, person: owner ? null : "Planerare" });
planning.meets = async () => [{ meet: { id: "grimslov" }, may_plan: true, may_publish: true, may_withdraw: false }];
planning.publish = async () => {
  home = { here: false, generation: 3, hub_name: "Pi C" };
  throw new Problem("Träffens hem är Pi C", 409);
};
planning.reclaim = async () => {
  owner = false;
  throw new Problem("Logga in med hubbens PIN-kod.", 401);
};
planning.home = async () => {
  const current = home;
  if (current === null) throw new Error("Ingen kontakt");
  if (current.slow) await new Promise(resolve => { release = resolve; });
  return { ...current, meet: "grimslov" };
};
window.moveHome = next => {
  home = next;
  window.dispatchEvent(new Event("focus"));
};
window.releaseHome = () => release();
planning.followers = async () => [{ hub_id: "pi", hub_name: "Pi Grimslöv", software: "0.1.0", heard: "2027-03-12T14:32:00Z" }];
planning.versions = async () => ["02-14T20:31", "02-20T18:05", "03-02T21:40", "03-12T09:14"].map((at, i) => ({
  number: i + 1, published: "2027-" + at + ":00Z", checksum: "a" + i + "9f".repeat(31),
  withdrawn: i === 0 ? "2027-02-16T10:00:00Z" : null,
}));
planning.check = async () => ({
  revision: 4,
  blocking: [],
  findings: [
    "Tåg 6123 och 8042 möts på enkelspår Västby–Mellby 14:52–15:00",
    "Tåg 41 och 9715 på spår 1 i Mellby samtidigt 14:52",
    "Tåg 116 följer 41 tätt mot Östby (2 min)",
  ].map((message, i) => ({
    id: "f" + i, message, code: ["single_track_conflict", "track_conflict", "close_following"][i],
    severity: i < 2 ? "conflict" : "observation",
  })),
  double_track: [{ section: "B", message: "Är det dubbelspår på Västby–Mellby?" }],
  deviations: [{ id: "d", title: "Uppehåll", train_number: "116", days: ["sat"], message: "Kortare uppehåll i Mellby" }],
});
planning.proposals = async () => ["waiting", "waiting", "taken", "taken", "taken", "taken", "rejected"].map((status, i) => ({
  id: "p" + i, status, version: 4, train_number: i === 0 ? "9801" : "43",
  made: "2027-03-12T" + (i === 0 ? "13:58" : "11:20") + ":00Z",
  change: i === 0
    ? { kind: "extra", number: "9801", copy_of: "41", departure: "15:10" }
    : { kind: "cancel", train: "43" },
}));
history.replaceState(null, "", "/planering/grimslov/versioner");
