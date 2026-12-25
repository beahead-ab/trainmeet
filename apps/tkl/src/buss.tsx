// The shared LocoNet on this Pi (STV-40), as both panels show it. The words come from TKL's
// server. A connection to the share process is not contact with the layout: the line says
// whether the bus is a local test bus, a LocoBuffer that is missing, or one that broke.
import { t } from "./i18n";
import type { Loconet } from "./kopplain";

export type BusNotice = { text: string; alert: boolean };

/** What the panel says about the shared bus, or nothing when this TKL is not sharing one. */
export function busNotice(loconet: Loconet, message?: string | null): BusNotice | null {
  if (!loconet.connected && loconet.error) return { text: loconet.error, alert: true };
  if ((loconet.label ?? "").startsWith(t("Lokal provbuss"))) return { text: loconet.label ?? "", alert: false };
  if (!loconet.connected && message?.includes(t("är tillbaka"))) return { text: message, alert: false };
  return null;
}

export function BusBanner({ loconet, message }: { loconet: Loconet; message?: string | null }) {
  const found = busNotice(loconet, message);
  if (!found) return null;
  return (
    <p className="notis" role={found.alert ? "alert" : "status"}>
      {found.text}
    </p>
  );
}
