// Låna ut: to someone in one's club, by name from TrainMeet ID, or to a name written by hand, with
// an optional date back (CAT-74, CAT-75).
import { linkClick } from "@trainmeet/design";
import { useEffect, useId, useState } from "react";
import { api, type Clubmate, type Vehicle } from "./api";
import { ErrorLine, problemText, title, type Ctx } from "./common";
import { vehiclePath } from "./routes";

/** "Jon Eriksson" -> "JE", as in the account menu. */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase())
    .filter((_, index, all) => index === 0 || index === all.length - 1)
    .join("");

export function LendView({
  ctx,
  vehicle,
  people = [],
  other = false,
  name,
  until,
  busy,
  error,
  onName,
  onPerson,
  onOther,
  onUntil,
  onLend,
}: {
  ctx: Ctx;
  vehicle: Vehicle;
  /** The people in the owner's clubs. Without them there is only the name to write. */
  people?: Clubmate[];
  /** Någon annan is chosen: the name is written by hand. */
  other?: boolean;
  name: string;
  until: string;
  busy: boolean;
  error: string | null;
  onName?: (name: string) => void;
  onPerson?: (name: string) => void;
  onOther?: () => void;
  onUntil?: (until: string) => void;
  onLend?: () => void;
}) {
  const { t, navigate } = ctx;
  const nameId = useId();
  const untilId = useId();
  const canLend = vehicle.state === "home" && vehicle.status === "ready";
  const writing = other || people.length === 0;
  return (
    <>
      <p className="tm-overrubrik">{title(t, vehicle)}</p>
      <h1>{t("lendTitle")}</h1>
      <form
        className="cat-formular cat-smal cat-lana"
        onSubmit={(event) => {
          event.preventDefault();
          onLend?.();
        }}
      >
        {canLend ? null : <p className="cat-varning">{t("lendNotReady")}</p>}
        {people.length > 0 ? (
          <fieldset className="cat-personer">
            <legend>{t("lendWho")}</legend>
            {people.map((person) => (
              <label key={`${person.name} ${person.club}`} className="cat-person">
                <input type="radio" name={`${nameId}-vem`} checked={!other && name === person.name} onChange={() => onPerson?.(person.name)} />
                <span className="cat-initialer" aria-hidden="true">{initials(person.name)}</span>
                <span>
                  <b>{person.name}</b> <span className="cat-under">{person.club}</span>
                </span>
              </label>
            ))}
            <label className="cat-person">
              <input type="radio" name={`${nameId}-vem`} checked={other} onChange={() => onOther?.()} />
              <span className="cat-initialer" aria-hidden="true">+</span>
              <span>
                <b>{t("lendOther")}</b> <span className="cat-under">{t("lendOtherHelp")}</span>
              </span>
            </label>
          </fieldset>
        ) : null}
        {writing ? (
          <div className="cat-falt">
            <label htmlFor={nameId}>{people.length > 0 ? t("lendName") : t("lendWho")}</label>
            <input id={nameId} value={name} maxLength={80} autoComplete="off" onChange={(e) => onName?.(e.target.value)} />
          </div>
        ) : null}
        <div className="cat-falt">
          <label htmlFor={untilId}>{t("lendUntilLabel")}</label>
          <input id={untilId} type="date" value={until} onChange={(e) => onUntil?.(e.target.value)} />
        </div>
        <p className="cat-hjalp">{t("lendNote")}</p>
        <ErrorLine text={error} />
        <div className="cat-formknappar">
          <a className="tm-knapp" href={vehiclePath(vehicle.id)} onClick={linkClick(navigate, vehiclePath(vehicle.id))}>
            {t("cancel")}
          </a>
          <button type="submit" className="tm-knapp primar cat-huvudknapp" disabled={busy || !canLend || !name.trim()}>
            {name.trim() ? t("lendTo", { name: name.trim() }) : t("lend")}
          </button>
        </div>
      </form>
    </>
  );
}

export function LendPage({ ctx, id }: { ctx: Ctx; id: string }) {
  const { t } = ctx;
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [people, setPeople] = useState<Clubmate[]>([]);
  const [other, setOther] = useState(false);
  const [name, setName] = useState("");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.vehicle(id).then(setVehicle, (failure) => setError(problemText(t, failure)));
    // Without an answer from ID the name is written by hand, as before.
    api.clubmates().then(setPeople, () => setPeople([]));
  }, [id, t]);
  if (!vehicle) return error ? <ErrorLine text={error} /> : <p className="cat-laddar">{t("loading")}</p>;
  return (
    <LendView
      ctx={ctx}
      vehicle={vehicle}
      people={people}
      other={other}
      name={name}
      until={until}
      busy={busy}
      error={error}
      onName={setName}
      onPerson={(chosen) => {
        setOther(false);
        setName(chosen);
      }}
      onOther={() => {
        setOther(true);
        setName("");
      }}
      onUntil={setUntil}
      onLend={async () => {
        setBusy(true);
        try {
          await api.lend(vehicle.id, { version: vehicle.version, to: name.trim(), until: until || null });
          ctx.navigate?.(vehiclePath(vehicle.id));
        } catch (failure) {
          setError(problemText(t, failure));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
