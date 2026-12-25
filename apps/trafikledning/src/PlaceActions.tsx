import type { AutomationPlace, ChangePlace } from "./api";
import { t } from "./i18n";

/** What Trafikledningen may do with a place (F14, FR9): leave a manned place to the automation,
 * take a remote-controlled station over, give it back to the one who controlled it, or give it
 * to a box or TKL in contact there. */
export function PlaceActions({ place, clientName, onPlace, busy, connected }: {
  place: AutomationPlace;
  clientName: (id: string) => string;
  onPlace?: ((change: ChangePlace) => void) | undefined;
  busy?: boolean;
  connected?: (id: string) => boolean;
}) {
  if (place.mode !== "automatic") {
    return (
      <button type="button" disabled={busy} onClick={() => onPlace?.({ place: place.place, action: "leave", client_id: null })}>
        {place.controller ? t("Ta över") : t("Lämna till automatiken")}
      </button>
    );
  }
  const back = place.back_to;
  const present = place.present?.[0];
  return (
    <>
      {back && (
        <button type="button" className="primar" disabled={busy || (connected && (!place.controllable || !connected(back)))}
          onClick={() => onPlace?.({ place: place.place, action: "remote", client_id: back })}>
          {t("Lämna tillbaka till {clientName}", { clientName: clientName(back) })}
        </button>
      )}
      {present ? (
        <button type="button" disabled={busy || (connected && !connected(present))}
          onClick={() => onPlace?.({ place: place.place, action: "take_back", client_id: present })}>
          {t("Ge till {clientName}", { clientName: clientName(present) })}
        </button>
      ) : (
        !back && <span className="liten">{t("Ingen box eller TKL ansluten")}</span>
      )}
    </>
  );
}
