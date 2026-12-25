import { useRef, useState } from "react";
import type { Automation, AutomationPlace, ChangePlace, Client, Now } from "./api";
import { byStation, LEFT_BY, MODES, partText, stationOf } from "./drift";
import { PlaceActions } from "./PlaceActions";
import { t } from "./i18n";

// An application, an approved key and actual control are three different things.
// Show each station only once, even if several panels can receive it. A neighbour
// can also have an offer or be entitled to a station back without a remote panel.
export function remoteStations(now: Now, clients: Client[], automation?: Automation | null) {
  const area = new Set<string>();
  for (const client of clients) {
    if (client.kind !== "remote") continue;
    if (client.wanted?.length) {
      for (const row of client.wanted) {
        if (row.status === "approved" || row.status === "waiting") area.add(row.place);
      }
    } else if (client.status === "approved" || client.status === "waiting") {
      for (const place of client.places ?? []) area.add(place);
    }
  }
  const stations = (automation?.places ?? []).filter((p) =>
    area.has(p.place) || p.offered_to || p.controller || p.back_to,
  );
  return {
    stations: byStation(stations, p => p.place, p => stationOf(now, p.place)),
    hasPanel: stations.some(p => area.has(p.place)),
  };
}

function Operator({ place, name }: { place: AutomationPlace; name: (id: string) => string }) {
  const { mode, operator, controller, offered_to, left_by, back_to, takes_over_in } = place;
  if (mode === "automatic") return (
    <>
      {t("Automatiken")}
      {left_by && <span className="liten">{LEFT_BY[left_by]}</span>}
      {back_to && <span className="liten">{t("Tidigare {name}", { name: name(back_to) })}</span>}
    </>
  );
  if (mode === "no_contact") return (
    <>
      {controller ? t("Fjärrstyrning hos {name}", { name: name(controller) }) : t("Ingen just nu")}
      {takes_over_in != null && <span className="liten">{t("Automatiken tar över om {v} min", { v: Math.ceil(takes_over_in / 60) })}</span>}
    </>
  );
  if (controller) return <>{name(controller)}</>;
  return (
    <>
      {operator ? name(operator) : t("På stationen")}
      {offered_to && <span className="liten">{t("Erbjuden till {name}", { name: name(offered_to) })}</span>}
    </>
  );
}

export type StationAction = (change: ChangePlace) => Promise<boolean>;

export function Fjarrstyrning({ now, stations, hasPanel, clients, onPlace }: {
  now: Now;
  stations: AutomationPlace[];
  hasPanel: boolean;
  clients: Client[];
  onPlace?: StationAction | undefined;
}) {
  const known = new Map(clients.map(client => [client.client_id, client]));
  const name = (id: string) => known.get(id)?.name ?? t("Okänd klient");
  const connected = (id: string) => {
    const client = known.get(id);
    return client?.status === "approved" && client.in_contact !== false;
  };
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const send = async (change: ChangePlace) => {
    if (pending.current || !onPlace) return;
    pending.current = true;
    // The focused button may disappear or turn into the opposite action.
    // Stay at this station without arming the next button on Enter.
    document.activeElement?.closest<HTMLElement>(".fjarrval")?.focus({ preventScroll: true });
    setBusy(true);
    try {
      await onPlace(change);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const edit = !!onPlace && !now.locked && !now.leader;
  return (
    <section className="fjarromrade" aria-labelledby="fjarr-rubrik">
      <h2 id="fjarr-rubrik" tabIndex={-1}>{hasPanel ? t("Stationerna i fjärrområdet") : t("Fjärrstyrning mellan stationer")}</h2>
      <div className="fjarrlista">
        <table aria-labelledby="fjarr-rubrik">
          <thead>
            <tr>
              <th scope="col">Station</th>
              <th scope="col">{t("Driftform")}</th>
              <th scope="col">{t("Styrs av")}</th>
              {edit && <th scope="col">{t("Trafikledningen kan")}</th>}
            </tr>
          </thead>
          <tbody>
            {stations.map(place => {
              const part = partText(now, stationOf(now, place.place));
              return (
                <tr key={place.place}>
                  <th scope="row">{place.name}{part && <span className="liten">{part}</span>}</th>
                  <td><span className={"driftform " + place.mode}>{MODES[place.mode]}</span></td>
                  <td><Operator place={place} name={name} /></td>
                  {edit && (
                    <td>
                      <div className="fjarrval" role="group" tabIndex={-1} aria-label={place.name} aria-busy={busy}>
                        <PlaceActions place={place} clientName={name} onPlace={send} busy={busy} connected={connected} />
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="liten">
        {edit ? t("Ta över lämnar stationen till automatiken. Lämna tillbaka ger den till den som fjärrstyrde den.")
          : now.leader ? t("Den här hubben följer träffen.") : now.locked ? t("Körningen är låst.") : t("Väntar på aktuellt läge.")}
      </p>
    </section>
  );
}
