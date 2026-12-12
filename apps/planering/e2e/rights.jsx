// Reuse the synthetic draft. The session expires while the planning page is open.
import "./data.jsx";
import { hub, Problem } from "@trainmeet/hubben";
import { planning } from "../src/api";

let active = true;
let first = true;
hub.info = async () => ({ name: "Pi", admin: false, logged_in: active });
planning.meets = async () => {
  const grant = active;
  if (first) {
    first = false;
    await new Promise(resolve => { window.releaseOld = resolve; });
  } else if (!grant) {
    await new Promise((_, reject) => {
      window.denyList = () => reject(new Problem("Träfflistan är inte tillgänglig", 503));
    });
  }
  return [{ meet: { id: "grimslov" }, may_plan: grant }];
};
planning.change = async () => {
  active = false;
  throw new Problem("Sessionen har gått ut", 401);
};
