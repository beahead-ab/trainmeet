// The session expires, or ID removes planning rights while the user stays signed in.
import "./data.jsx";
import { hub, Problem } from "@trainmeet/hubben";
import { planning } from "../src/api";

let active = true;
let first = true;
const revoke = window.removeRole === true;
window.listReads = 0;
window.changes = 0;
hub.info = async () => ({ name: "Pi", admin: false, logged_in: active || revoke, person: revoke ? "Ellen Exempel" : null });
planning.meets = async () => {
  const grant = active;
  if (first) {
    first = false;
    await new Promise(resolve => { window.releaseOld = resolve; });
  } else if (!grant && (!revoke || ++window.listReads === 1)) {
    await new Promise((_, reject) => {
      window.denyList = () => reject(new Problem("Träfflistan är inte tillgänglig", revoke ? 403 : 503));
    });
  }
  return [{ meet: { id: "grimslov" }, may_plan: revoke && !grant ? "false" : grant }];
};
planning.change = async () => {
  window.changes++;
  active = false;
  if (revoke) throw new Problem("Du får inte längre planera den här träffen", 403);
  throw new Problem("Sessionen har gått ut", 401);
};
