// /t/<uid>: what a tap opens (CAT-98–CAT-106). Mine opens the card, someone else's shows the
// mini card, an unknown tag offers to add or link a vehicle, and the vehicle waiting for a tag
// is offered first (CAT-94).
import { linkClick } from "@trainmeet/design";
import { useEffect, useId, useState } from "react";
import { api, ApiError, type Account, type Lookup, type PendingState, type Vehicle, type VehicleTag } from "./api";
import { Dialog, ErrorLine, kindText, problemText, title, type Ctx, type T } from "./common";
import { TapIcon } from "./icons";
import { vehicleName } from "./names";
import { isIos, nfcSupported } from "./nfc";
import { PATHS, vehiclePath } from "./routes";
import { VehicleCardPage } from "./VehicleCard";

type Mini = Extract<Lookup, { outcome: "shared" | "private" }>;

/** Someone else's vehicle: exactly litt and number, kind, operator and scale (CAT-100), and
 * for those logged in, Säg till ägaren (CAT-113). */
export function MiniCardView({
  t,
  found,
  loggedIn = false,
  told = false,
  error = null,
  onTell,
}: {
  t: T;
  found: Mini;
  loggedIn?: boolean;
  told?: boolean;
  error?: string | null;
  onTell?: (text: string) => void;
}) {
  const card = found.card;
  const [text, setText] = useState("");
  const name = vehicleName(card);
  const painted = `${card.litt} ${card.number}`.trim();
  return (
    <div className="cat-smal">
      <p className="tm-overrubrik">{t("someoneElses")}</p>
      <h1>{name || t("draftTitle")}</h1>
      <p className="cat-ingress">{t(found.outcome === "shared" ? "miniNamed" : "miniUnnamed")}</p>
      <section className="tm-kort cat-minikort">
        {card.thumbnail ? <img className="cat-minibild" src={card.thumbnail} alt="" /> : null}
        <dl className="cat-minirader">
          {name !== painted ? (
            <div>
              <dt>{t("fNumber")}</dt>
              <dd className="tm-mono">{card.number}</dd>
            </div>
          ) : null}
          {card.operator ? (
            <div>
              <dt>{t("fOperator")}</dt>
              <dd>{card.operator}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t("fKind")}</dt>
            <dd>{kindText(t, card.kind)}</dd>
          </div>
          {card.scale ? (
            <div>
              <dt>{t("fScale")}</dt>
              <dd>{card.scale}</dd>
            </div>
          ) : null}
          {found.outcome === "shared" ? (
            <div>
              <dt>{t("miniOwner")}</dt>
              <dd>{found.owner_name}</dd>
            </div>
          ) : null}
        </dl>
      </section>
      <section className="tm-kort cat-avsnitt cat-sagtill" aria-labelledby="sag-till-rubrik">
        <h2 id="sag-till-rubrik">{t("tellTitle")}</h2>
        {!loggedIn ? (
          <p className="cat-under">{t("tellLogin")}</p>
        ) : told ? (
          <p role="status">{t("tellDone")}</p>
        ) : (
          <>
            <p id="sag-till-hjalp" className="cat-under">
              {t("tellHelp")}
            </p>
            <form
              className="cat-rad"
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim()) onTell?.(text.trim());
              }}
            >
              <label htmlFor="sag-till">{t("tellLabel")}</label>
              <input id="sag-till" value={text} maxLength={200} aria-describedby="sag-till-hjalp" onChange={(e) => setText(e.target.value)} />
              <button type="submit" className="tm-knapp primar" disabled={!text.trim()}>
                {t("tellSend")}
              </button>
            </form>
          </>
        )}
        <ErrorLine text={error} />
      </section>
    </div>
  );
}

/** The slot a tag takes on a vehicle: NFC and simulated tags share one, a QR label has its own. */
export const slotOf = (uid: string) => (/^q[a-z0-9]{11}$/.test(uid) ? "qr" : "nfc");

/** A physical NFC tag's serial number, which Android can write the address onto (CAT-118). */
export const isSerialNumber = (uid: string) =>
  /^([0-9a-f]{2}[:-]?){4,16}$/i.test(uid) && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid);

/** The card after linking: on Android, with the offer to write the address on the tag. */
export function afterLinking(vehicle: string, uid: string, canWrite: boolean = nfcSupported()): string {
  return canWrite && isSerialNumber(uid) ? `${vehiclePath(vehicle)}?skriv=${encodeURIComponent(uid)}` : vehiclePath(vehicle);
}
const tagIn = (vehicle: Vehicle, uid: string): VehicleTag | undefined =>
  (vehicle.tags ?? []).find((tag) => (tag.kind === "qr" ? "qr" : "nfc") === slotOf(uid));

type Ask = { vehicle: Vehicle; replace: VehicleTag | null } | null;

/** The vehicles to link an unknown tag to: the one that waits for a tag (CAT-94), then those
 * without a tag of this kind, then the others. */
export function linkable(vehicles: Vehicle[], uid: string, pending: PendingState["pending"]): Vehicle[] {
  const rank = (vehicle: Vehicle) => (vehicle.id === pending?.vehicle_id ? 0 : tagIn(vehicle, uid) ? 2 : 1);
  return vehicles.filter((vehicle) => vehicle.status === "ready").sort((a, b) => rank(a) - rank(b));
}

/** So many vehicles fit on the page before there is a search field. */
const SHOWN = 6;

export function UnknownView({
  ctx,
  uid,
  account,
  pending,
  vehicles,
  chosen,
  ask,
  error,
  onChoose,
  onLink,
  onConfirm,
  onCancel,
}: {
  ctx: Ctx;
  uid: string;
  account: Account | null;
  pending: PendingState["pending"];
  /** The vehicles to choose from, in order; null while they are read. */
  vehicles: Vehicle[] | null;
  chosen: string | null;
  ask: Ask;
  error: string | null;
  onChoose?: (id: string) => void;
  onLink?: () => void;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  const { t, navigate } = ctx;
  const [q, setQ] = useState("");
  const id = useId();
  if (!account) {
    const login = `${PATHS.login}?next=${encodeURIComponent(`/t/${uid}`)}`;
    return (
      <>
        <h1>{t("tagTitle")}</h1>
        <section className="tm-kort cat-tomt">
          <p className="cat-tomt-rubrik">{t("tagUnknown")}</p>
          <p>{t("tagUnknownLogin")}</p>
          {isIos() ? <p className="cat-under">{t("tapIphoneLogin")}</p> : null}
          <a className="tm-knapp primar" href={login} onClick={linkClick(navigate, login)}>
            {t("logIn")}
          </a>
        </section>
      </>
    );
  }
  const newVehicle = `${PATHS.newVehicle}?tagg=${encodeURIComponent(uid)}`;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = (vehicles ?? [])
    .filter((vehicle) => words.every((word) => `${title(t, vehicle)} ${vehicle.number ?? ""} ${vehicle.operator ?? ""}`.toLowerCase().includes(word)))
    .slice(0, SHOWN);
  // Only a choice with a visible radio button can be offered for confirmation (CAT-83).
  const picked = hits.find((vehicle) => vehicle.id === chosen);
  return (
    <div className="cat-smal">
      <span className="cat-taggikon" aria-hidden="true">
        <TapIcon />
      </span>
      <h1>{t("newTagTitle")}</h1>
      <p className="cat-ingress">{t("newTagLead")}</p>
      <ErrorLine text={error} />
      {vehicles === null ? <p className="cat-laddar">{t("loading")}</p> : null}
      {vehicles?.length === 0 ? <p>{t("noReadyVehicles")}</p> : null}
      {vehicles && vehicles.length > SHOWN ? (
        <div className="cat-rad">
          <label htmlFor={`${id}-sok`}>{t("linkSearch")}</label>
          <input id={`${id}-sok`} type="search" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
        </div>
      ) : null}
      {vehicles && vehicles.length > 0 ? (
        <fieldset className="cat-valkort">
          <legend className="cat-dold">{t("chooseVehicle")}</legend>
          {hits.map((vehicle) => {
            const current = tagIn(vehicle, uid);
            const waits = vehicle.id === pending?.vehicle_id;
            return (
              <label key={vehicle.id} className="tm-kort">
                <input type="radio" name={`${id}-fordon`} checked={vehicle.id === chosen} value={vehicle.id} onChange={() => onChoose?.(vehicle.id)} />
                {vehicle.picture ? (
                  <img className="cat-listbild" src={vehicle.picture.thumb_url} alt="" width={72} height={48} loading="lazy" decoding="async" />
                ) : (
                  <span className="cat-listbild" aria-hidden="true" />
                )}
                <span className="cat-senasttext">
                  <strong>{title(t, vehicle)}</strong>
                  <span className="cat-under">
                    {[current ? t("tagIs", { tag: current.name }) : t(waits ? "waitsForTag" : "withoutTag"), vehicle.id === chosen ? t("linkHere") : ""].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </label>
            );
          })}
          {hits.length === 0 ? <p>{t("linkNoHits")}</p> : null}
        </fieldset>
      ) : null}
      <p className="cat-under tm-mono">{`trainmeet.app/t/${uid}`}</p>
      <div className="cat-bottenknappar">
        {picked ? (
          <button type="button" className="tm-knapp primar" onClick={onLink}>
            {t("linkTo", { name: title(t, picked) })}
          </button>
        ) : null}
        <a className={picked ? "tm-knapp" : "tm-knapp primar"} href={newVehicle} onClick={linkClick(navigate, newVehicle)}>
          {t("tagNewVehicle")}
        </a>
      </div>
      <Dialog open={ask !== null} title={t("linkTag")} onClose={() => onCancel?.()}>
        <p>
          {ask?.replace
            ? t("tagReplaceQ", { name: title(t, ask.vehicle), tag: ask.replace.name })
            : t("tagOffer", { name: ask ? title(t, ask.vehicle) : "" })}
        </p>
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={onCancel}>
            {t("cancel")}
          </button>
          <button type="button" className="tm-knapp primar" onClick={onConfirm}>
            {ask?.replace ? t("replaceYes") : t("linkYes")}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

// These reads may be retried. Never repeat a link, replacement or message on a timeout.
function readTag(load: (signal: AbortSignal) => Promise<void>, failed: (failure: unknown) => void) {
  const request = new AbortController();
  const timer = window.setTimeout(() => request.abort(), 15_000);
  let current = true;
  load(request.signal)
    .catch(failure => {
      if (current) failed(failure);
      request.abort();
    })
    .finally(() => window.clearTimeout(timer));
  return () => {
    current = false;
    window.clearTimeout(timer);
    request.abort();
  };
}

export function TagPage({ ctx, uid, account, retryFleets }: {
  ctx: Ctx;
  uid: string;
  account: Account | null;
  retryFleets?: () => void;
}) {
  const { t, workIn, fleets, replace } = ctx;
  const [attempt, setAttempt] = useState(0);
  const [unread, setUnread] = useState<{ failure: unknown } | null>(null);
  const [found, setFound] = useState<Lookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingState["pending"]>(null);
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [told, setTold] = useState(false);

  // Shell creates a new translator on each render. A change of language or the arrival
  // of the fleet list must not count as another tap (CAT-98).
  useEffect(() => {
    if (found) return;
    return readTag(async signal => {
      const answer = await api.lookup(uid, signal);
      signal.throwIfAborted();
      if (answer.outcome === "mine") workIn?.(null);
      if (answer.outcome === "fleet") workIn?.(answer.owner);
      setFound(answer);
    }, failure => setUnread({ failure }));
  }, [uid, workIn, found, attempt]);

  const unknown = found?.outcome === "unknown";
  const tagUid = (found?.outcome === "unknown" ? found.tag_uid : null) ?? uid;
  useEffect(() => {
    if (!account || !unknown || !fleets) return;
    // The latest wait wins (CAT-94, C39). A missing answer cannot be treated as no wait.
    const clubs = fleets.slice(1).filter(f => f.right === "owner").map(f => f.owner);
    return readTag(async signal => {
      const answers = await Promise.all([null, ...clubs].map(async fleet => {
        const { pending } = await api.pending(fleet, signal);
        return pending && { fleet, pending };
      }));
      signal.throwIfAborted();
      const latest = answers
        .filter(answer => answer !== null)
        .sort((a, b) => b.pending.expires_at.localeCompare(a.pending.expires_at))[0];
      if (latest) workIn?.(latest.fleet);
      const waits = latest?.pending ?? null;
      const list = await api.vehicles({}, signal);
      signal.throwIfAborted();
      const choices = linkable(list.vehicles, tagUid, waits);
      setPending(waits);
      setVehicles(choices);
      setChosen(choices[0]?.id ?? null);
    }, failure => setUnread({ failure }));
  }, [account, unknown, fleets, tagUid, workIn, attempt]);

  useEffect(() => {
    // Mine: the card opens directly (CAT-99), at its own address, in place of the tag's.
    if (found?.outcome === "mine" || found?.outcome === "fleet") replace?.(vehiclePath(found.vehicle_id));
  }, [found, replace]);

  const doLink = async (vehicle: Vehicle, replace: VehicleTag | null) => {
    try {
      await api.link(uid, { vehicle: vehicle.id, confirm: true, replace: replace?.assignment ?? null, move_from: null });
      ctx.navigate?.(afterLinking(vehicle.id, uid));
    } catch (failure) {
      setAsk(null);
      setError(problemText(t, failure));
    }
  };

  const missingFleets = account && unknown && fleets === null;
  if (unread || missingFleets) {
    const retry = () => {
      if (missingFleets) retryFleets?.();
      setUnread(null);
      setAttempt(n => n + 1);
    };
    return (
      <section className="tm-kort cat-tomt">
        <h1>{t("tagTitle")}</h1>
        <ErrorLine text={unread?.failure instanceof ApiError ? problemText(t, unread.failure) : t("tagReadFailed")} />
        <button type="button" className="tm-knapp" onClick={retry}>{t("retryPlaces")}</button>
      </section>
    );
  }
  if (!found || (account && unknown && !vehicles)) return <p className="cat-laddar">{t("loading")}</p>;
  if (found.outcome === "mine" || found.outcome === "fleet") return <VehicleCardPage ctx={ctx} id={found.vehicle_id} />;
  if (found.outcome === "shared" || found.outcome === "private") {
    return (
      <MiniCardView
        t={t}
        found={found}
        loggedIn={account !== null}
        told={told}
        error={error}
        onTell={async (text) => {
          try {
            await api.tell(uid, text);
            setTold(true);
            setError(null);
          } catch (failure) {
            setError(problemText(t, failure));
          }
        }}
      />
    );
  }
  return (
    <UnknownView
      ctx={ctx}
      uid={tagUid}
      account={account}
      pending={pending}
      vehicles={vehicles}
      chosen={chosen}
      ask={ask}
      error={error}
      onChoose={setChosen}
      onCancel={() => setAsk(null)}
      onConfirm={() => ask && doLink(ask.vehicle, ask.replace)}
      onLink={async () => {
        const picked = vehicles?.find((vehicle) => vehicle.id === chosen);
        if (!picked) return;
        if (picked.id !== pending?.vehicle_id) return setAsk({ vehicle: picked, replace: tagIn(picked, tagUid) ?? null });
        try {
          const vehicle = await api.vehicle(pending.vehicle_id);
          const current = tagIn(vehicle, tagUid);
          // Ersätt tagg on the card carried the link seen there (CAT-89).
          if ((current?.assignment ?? null) !== pending.replace) {
            setChosen(null);
            setError(t("problem_tag_changed"));
            return;
          }
          setAsk({ vehicle, replace: current ?? null });
        } catch (failure) {
          setError(problemText(t, failure));
          if (failure instanceof ApiError && failure.code === "not_found") setPending(null);
        }
      }}
    />
  );
}
