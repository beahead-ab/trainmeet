// Överlåtelse: the owner offers a vehicle, and it moves when the new owner accepts (CAT-216, C26).
import { useEffect, useId, useState } from "react";
import { api, ApiError, type Account, type TransferOffer, type TransferState, type Vehicle } from "./api";
import { Dialog, ErrorLine, problemText, title, type Ctx } from "./common";

export function TransferView({
  ctx,
  vehicleName,
  state,
  accounts,
  emailMode,
  open,
  email,
  chosen,
  busy,
  error,
  onOpen,
  onClose,
  onEmail,
  onChoose,
  onSend,
  onCancel,
}: {
  ctx: Ctx;
  vehicleName: string;
  state: TransferState | null;
  /** Other trial accounts. Null while they are loading. Ignored in emailMode. */
  accounts: Account[] | null;
  emailMode: boolean;
  open: boolean;
  email: string;
  chosen: string | null;
  busy: boolean;
  error: string | null;
  onOpen?: () => void;
  onClose?: () => void;
  onEmail?: (email: string) => void;
  onChoose?: (id: string) => void;
  onSend?: () => void;
  onCancel?: () => void;
}) {
  const { t } = ctx;
  const emailId = useId();
  const pending = state?.status === "pending";
  const canSend = emailMode ? email.trim() !== "" : chosen !== null;
  return (
    <section className="tm-kort" aria-labelledby="overlat-rubrik">
      <h2 id="overlat-rubrik">{t("transferTitle")}</h2>
      <p className="cat-under">{t("transferHelp")}</p>
      {pending ? (
        <p role="status">{state.to_name ? t("transferPendingNamed", { name: state.to_name }) : t("transferPending")}</p>
      ) : null}
      {state?.status === "declined" ? <p role="status">{t("transferDeclined")}</p> : null}
      <div className="cat-knappar">
        {pending ? (
          <button type="button" className="tm-knapp" onClick={onCancel}>
            {t("transferCancelOffer")}
          </button>
        ) : (
          <button type="button" className="tm-knapp" onClick={onOpen}>
            {t("transferTitle")}
          </button>
        )}
      </div>
      <Dialog open={open} title={t("transferTitle")} onClose={() => onClose?.()}>
        <p>
          <b>{vehicleName}</b>
        </p>
        <p>{t("transferHelp")}</p>
        {emailMode ? (
          <div className="cat-falt">
            <label htmlFor={emailId}>{t("transferEmail")}</label>
            <input
              id={emailId}
              type="email"
              value={email}
              maxLength={254}
              autoComplete="email"
              onChange={(event) => onEmail?.(event.target.value)}
            />
            <p className="cat-hjalp">{t("transferEmailHelp")}</p>
          </div>
        ) : (
          <fieldset className="cat-falt">
            <legend>{t("transferWho")}</legend>
            <p className="cat-hjalp">{t("transferPick")}</p>
            {accounts === null ? <p className="cat-laddar">{t("loading")}</p> : null}
            {accounts?.map((account) => (
              <label key={account.id} className="cat-val">
                <input
                  type="radio"
                  name="ny-agare"
                  checked={chosen === account.id}
                  onChange={() => onChoose?.(account.id)}
                />
                {account.name}
              </label>
            ))}
          </fieldset>
        )}
        <ErrorLine text={error} />
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={onClose}>
            {t("cancel")}
          </button>
          <button type="button" className="tm-knapp primar" disabled={busy || !canSend} onClick={onSend}>
            {t("transferSend")}
          </button>
        </div>
      </Dialog>
    </section>
  );
}

/** The offer on the card: only the owner, fetched beside the vehicle. */
export function TransferPanel({ ctx, vehicle, onChanged }: { ctx: Ctx; vehicle: Vehicle; onChanged: () => void }) {
  const { t } = ctx;
  const [state, setState] = useState<TransferState | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [emailMode, setEmailMode] = useState(false);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.vehicleTransfer(vehicle.id).then(setState, (failure) => {
      if (failure instanceof ApiError && failure.code === "not_found") setState(null);
    });
  }, [vehicle.id, vehicle.version]);
  useEffect(() => {
    api.session().then(
      (session) => {
        if (session.login !== "trial") {
          setEmailMode(true);
          return;
        }
        api.trialAccounts().then(
          (all) => setAccounts(all.filter((account) => account.id !== session.account?.id)),
          () => setEmailMode(true),
        );
      },
      () => setEmailMode(true),
    );
  }, []);

  return (
    <TransferView
      ctx={ctx}
      vehicleName={title(t, vehicle)}
      state={state}
      accounts={accounts}
      emailMode={emailMode}
      open={open}
      email={email}
      chosen={chosen}
      busy={busy}
      error={error}
      onOpen={() => {
        setError(null);
        setOpen(true);
      }}
      onClose={() => setOpen(false)}
      onEmail={setEmail}
      onChoose={setChosen}
      onCancel={async () => {
        setBusy(true);
        try {
          await api.cancelTransfer(vehicle.id, vehicle.version);
          setState(null);
          setError(null);
        } catch (failure) {
          setError(problemText(t, failure));
        } finally {
          setBusy(false);
        }
      }}
      onSend={async () => {
        setBusy(true);
        try {
          const made = await api.offerTransfer(vehicle.id, {
            version: vehicle.version,
            to: emailMode ? null : chosen,
            email: emailMode ? email.trim() : "",
          });
          setState(made);
          setOpen(false);
          setError(null);
          onChanged();
        } catch (failure) {
          setError(problemText(t, failure));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

export function OffersView({
  ctx,
  offers,
  onAccept,
  onDecline,
}: {
  ctx: Ctx;
  offers: TransferOffer[];
  onAccept?: (id: string) => void;
  onDecline?: (id: string) => void;
}) {
  const { t } = ctx;
  if (offers.length === 0) return null;
  return (
    <section className="tm-kort" aria-labelledby="erbjudanden-rubrik">
      <h2 id="erbjudanden-rubrik">{t("offersTitle")}</h2>
      <p className="cat-under">{t("offerFollows")}</p>
      <ul className="cat-handelser">
        {offers.map((offer) => {
          const name = `${offer.litt} ${offer.number}`.trim() || t("draftTitle");
          return (
            <li key={offer.id}>
              {offer.thumbnail ? (
                <img className="cat-listbild" src={offer.thumbnail} alt="" width={72} height={48} />
              ) : null}
              <span>{t("offerLine", { name: offer.from_name, vehicle: name })}</span>
              <span className="cat-knappar">
                <button type="button" className="tm-knapp primar" onClick={() => onAccept?.(offer.id)}>
                  {t("offerAccept")}
                </button>
                <button type="button" className="tm-knapp" onClick={() => onDecline?.(offer.id)}>
                  {t("offerDecline")}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Offers waiting for the person, on their own fleet. */
export function OffersPanel({ ctx, onChanged }: { ctx: Ctx; onChanged: () => void }) {
  const { t } = ctx;
  const [offers, setOffers] = useState<TransferOffer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    api.transfers().then(setOffers, () => setOffers([]));
  };
  useEffect(() => {
    load();
    // The list is read when the fleet page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const act = async (work: () => Promise<unknown>) => {
    try {
      setError(null);
      await work();
      load();
      onChanged();
    } catch (failure) {
      setError(problemText(t, failure));
    }
  };
  return (
    <>
      <ErrorLine text={error} />
      <OffersView
        ctx={ctx}
        offers={offers}
        onAccept={(id) => act(() => api.acceptTransfer(id))}
        onDecline={(id) => act(() => api.declineTransfer(id))}
      />
    </>
  );
}
