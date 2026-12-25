// Platser och inställningar: the owner's own boxes and shelves, with how many are at home and
// what lies in them, what is lent out, what a new vehicle starts with, and the account's things in
// TrainMeet ID (CAT-71, CAT-74, CAT-76, CAT-101, CAT-131).
import { linkClick } from "@trainmeet/design";
import { useEffect, useId, useState } from "react";
import { api, type OwnerSettings, type Place, type StorageUse, type Vehicle } from "./api";
import { awayText, countStates, Crumbs, dateText, Dialog, ErrorLine, Menu, oneMeet, problemText, title, type Ctx } from "./common";
import { storageText } from "./Pictures";
import { PATHS, vehiclePath } from "./routes";
import { SCALES } from "./VehicleForm";

/** As many thumbnails as fit in a place's card. */
const SHOWN = 6;

export type PlacesViewProps = {
  ctx: Ctx;
  places: Place[] | null;
  /** The whole fleet: what lies in each place, and what is lent out. */
  vehicles: Vehicle[];
  error: string | null;
  /** The person's own settings, or null while they are read. */
  settings?: OwnerSettings | null;
  storage?: StorageUse | null;
  onSettings?: (settings: OwnerSettings) => void;
  onAdd?: (name: string) => Promise<boolean>;
  onRename?: (place: Place, name: string) => Promise<boolean>;
  onRemove?: (place: Place) => void;
  onGiveBack?: (vehicle: Vehicle) => void;
};

/** The name of a place, to change. */
function PlaceNameForm({ ctx, place, onDone, onRename }: { ctx: Ctx; place: Place; onDone: () => void; onRename?: PlacesViewProps["onRename"] }) {
  const { t } = ctx;
  const [name, setName] = useState(place.name);
  const id = useId();
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (await onRename?.(place, name.trim())) onDone();
      }}
    >
      <label htmlFor={id}>{t("placeName")}</label>
      <input id={id} value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
      <div className="cat-knappar">
        <button type="button" className="tm-knapp" onClick={onDone}>
          {t("cancel")}
        </button>
        <button type="submit" className="tm-knapp primar" disabled={!name.trim()}>
          {t("save")}
        </button>
      </div>
    </form>
  );
}

/** A box or a shelf: how many are at home, where the others are, and what lies in it now. */
function PlaceCard({ ctx, place, vehicles, onRename, onRemove }: { ctx: Ctx; place: Place; vehicles: Vehicle[]; onRename?: PlacesViewProps["onRename"]; onRemove?: PlacesViewProps["onRemove"] }) {
  const { t, language, navigate } = ctx;
  const [editing, setEditing] = useState(false);
  const live = vehicles.filter((vehicle) => vehicle.place === place.id);
  const home = live.filter((vehicle) => vehicle.state === "home");
  const away = awayText(t, language, countStates(live), oneMeet(live), true);
  if (editing)
    return (
      <li className="tm-kort cat-plats">
        <PlaceNameForm ctx={ctx} place={place} onDone={() => setEditing(false)} onRename={onRename} />
      </li>
    );
  return (
    <li className="tm-kort cat-plats">
      <div className="cat-platsrubrik">
        <h2>{place.name}</h2>
        <span className="tm-mono" aria-label={t("placeCountLabel", { home: place.vehicles_home, all: place.vehicles })} role="img">
          {t("placeCount", { home: place.vehicles_home, all: place.vehicles })}
        </span>
        <Menu label="⋯" name={t("placeMore", { name: place.name })} className="cat-mer">
          <li>
            <button type="button" onClick={() => setEditing(true)}>
              {t("rename")}
            </button>
          </li>
          <li>
            <button type="button" onClick={() => onRemove?.(place)}>
              {t("removePlace")}
            </button>
          </li>
        </Menu>
      </div>
      {away ? <p className="cat-under">{away}</p> : null}
      {home.length > 0 ? (
        <ul className="cat-iladan">
          {home.slice(0, SHOWN).map((vehicle) => (
            <li key={vehicle.id}>
              <a href={vehiclePath(vehicle.id)} aria-label={title(t, vehicle)} onClick={linkClick(navigate, vehiclePath(vehicle.id))}>
                {vehicle.picture ? <img src={vehicle.picture.thumb_url} alt="" width={72} height={48} loading="lazy" decoding="async" /> : <span>{title(t, vehicle)}</span>}
              </a>
            </li>
          ))}
          {home.length > SHOWN ? <li className="cat-under">+{home.length - SHOWN}</li> : null}
        </ul>
      ) : (
        <p className="cat-under">{t("placeEmpty")}</p>
      )}
    </li>
  );
}

/** Ny plats: the last card, which opens to a name. */
function NewPlace({ ctx, onAdd }: { ctx: Ctx; onAdd?: PlacesViewProps["onAdd"] }) {
  const { t } = ctx;
  const [name, setName] = useState("");
  const id = useId();
  return (
    <li className="tm-kort cat-plats cat-ny-plats">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (name.trim() && (await onAdd?.(name.trim()))) setName("");
        }}
      >
        <label htmlFor={id}>{t("newPlace")}</label>
        <input id={id} value={name} maxLength={60} placeholder={t("placeName")} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="tm-knapp" disabled={!name.trim()}>
          {t("add")}
        </button>
      </form>
    </li>
  );
}

/** För nya fordon: the scale they start in, the mark on the label, and who sees the fleet. */
function ForNew({ ctx, settings, onSettings }: { ctx: Ctx; settings: OwnerSettings | null; onSettings?: PlacesViewProps["onSettings"] }) {
  const { t } = ctx;
  const id = useId();
  const [mark, setMark] = useState<string | null>(null);
  const scale = settings?.default_scale ?? "";
  const scales = scale && !SCALES.includes(scale) ? [...SCALES, scale] : SCALES;
  return (
    <section className="tm-kort cat-inst" aria-labelledby={`${id}-nya`}>
      <h2 id={`${id}-nya`}>{t("forNew")}</h2>
      <ul>
        <li>
          <label htmlFor={`${id}-skala`}>
            <b>{t("defaultScale")}</b>
          </label>
          <select id={`${id}-skala`} className="cat-filter" value={scale} disabled={!settings} onChange={(event) => settings && onSettings?.({ ...settings, default_scale: event.target.value })}>
            <option value="">{t("scaleNone")}</option>
            {scales.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </li>
        {mark === null ? (
          <li>
            <span>
              <b>{t("labelMark")}</b>
              <span className="cat-under">{settings?.label_mark || t("labelMarkNone")}</span>
            </span>
            <button type="button" className="tm-knapp" aria-label={`${t("edit")}: ${t("labelMark")}`} disabled={!settings} onClick={() => setMark(settings?.label_mark ?? "")}>
              {t("edit")}
            </button>
          </li>
        ) : (
          <li>
            <form
              className="cat-plats"
              onSubmit={(event) => {
                event.preventDefault();
                if (settings) onSettings?.({ ...settings, label_mark: mark.trim() });
                setMark(null);
              }}
            >
              <label htmlFor={`${id}-markning`}>{t("labelMark")}</label>
              <input id={`${id}-markning`} value={mark} maxLength={40} autoFocus aria-describedby={`${id}-markning-hjalp`} onChange={(event) => setMark(event.target.value)} />
              <p id={`${id}-markning-hjalp`} className="cat-hjalp">
                {t("labelMarkHelp")}
              </p>
              <div className="cat-knappar">
                <button type="button" className="tm-knapp" onClick={() => setMark(null)}>
                  {t("cancel")}
                </button>
                <button type="submit" className="tm-knapp primar">
                  {t("save")}
                </button>
              </div>
            </form>
          </li>
        )}
        {ctx.shareUrl ? (
          <li>
            <span>
              <b>{t("whoSees")}</b>
              <span className="cat-under">{t("whoSeesHelp")}</span>
            </span>
            <a className="tm-knapp" href={ctx.shareUrl}>
              {t("shareFleet")}
            </a>
          </li>
        ) : null}
        <li>
          <label className="cat-vaxel">
            <input
              type="checkbox"
              role="switch"
              checked={settings?.show_name ?? false}
              disabled={!settings}
              aria-describedby="visa-namn-hjalp"
              onChange={(event) => settings && onSettings?.({ ...settings, show_name: event.target.checked })}
            />
            <span>{t("showName")}</span>
          </label>
          <p id="visa-namn-hjalp" className="cat-hjalp">
            {t("showNameHelp")}
          </p>
        </li>
      </ul>
    </section>
  );
}

/** I TrainMeet ID: the tokens and the clubs, which are changed there, and the storage they pay for. */
function InId({ ctx, storage }: { ctx: Ctx; storage: StorageUse | null }) {
  const { t, language, tokensUrl } = ctx;
  if (!tokensUrl && !storage) return null;
  const clubs = tokensUrl ? new URL("/klubbar", tokensUrl).href : null;
  return (
    <section className="tm-kort cat-inst" aria-labelledby="i-id-rubrik">
      <h2 id="i-id-rubrik">{tokensUrl ? t("inId") : t("storageTitle")}</h2>
      <ul>
        {tokensUrl ? (
          <li>
            <span>
              <b>{t("tokensTitle")}</b>
              {ctx.tokens != null ? <span className="cat-under">{t("tokensLeft", { n: ctx.tokens.toLocaleString(language === "en" ? "en-GB" : "sv-SE") })}</span> : null}
            </span>
            <a className="tm-knapp cat-blaknapp" href={tokensUrl} aria-label={`${t("open")}: ${t("tokensTitle")}`}>
              {t("open")}
            </a>
          </li>
        ) : null}
        {clubs ? (
          <li>
            <span>
              <b>{t("clubTitle")}</b>
              <span className="cat-under">{t("clubHelp")}</span>
            </span>
            <a className="tm-knapp cat-blaknapp" href={clubs} aria-label={`${t("open")}: ${t("clubTitle")}`}>
              {t("open")}
            </a>
          </li>
        ) : null}
        {storage ? (
          <li>
            <span className={storage.unpaid ? "cat-lagring cat-obetald" : "cat-lagring"}>{storageText(t, language, storage)}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export function PlacesView({ ctx, places, vehicles, error, onAdd, onRename, onRemove, onGiveBack, settings, storage, onSettings }: PlacesViewProps) {
  const { t, language, navigate } = ctx;
  const lent = vehicles.filter((vehicle) => vehicle.state === "lent");
  return (
    <>
      <Crumbs ctx={ctx} items={[{ href: PATHS.vehicles, label: t("vehicles") }, { label: t("places") }]} />
      <p className="tm-overrubrik">{t("placesEyebrow")}</p>
      <h1>{t("placesTitle")}</h1>
      <p className="cat-ingress">{t("placesIntro")}</p>
      <ErrorLine text={error} />
      <div className="cat-kortet">
        <div>
          {places === null ? (
            <p className="cat-laddar">{t("loading")}</p>
          ) : (
            <ul className="cat-platser">
              {places.map((place) => (
                <PlaceCard key={place.id} ctx={ctx} place={place} vehicles={vehicles} onRename={onRename} onRemove={onRemove} />
              ))}
              <NewPlace ctx={ctx} onAdd={onAdd} />
            </ul>
          )}
        </div>
        <div className="cat-sidokolumn">
          <section className="tm-kort" aria-labelledby="utlanat-rubrik">
            <h2 id="utlanat-rubrik">{t("lentOut")}</h2>
            {lent.length === 0 ? (
              <p className="cat-under">{t("lentNone")}</p>
            ) : (
              <ul className="cat-utlanat">
                {lent.map((vehicle) => (
                  <li key={vehicle.id}>
                    <div>
                      <a href={vehiclePath(vehicle.id)} onClick={linkClick(navigate, vehiclePath(vehicle.id))}>
                        <b>{title(t, vehicle)}</b>
                      </a>
                      {vehicle.lending ? (
                        <span className="cat-under">{t("lentTo", { name: vehicle.lending.to, date: dateText(language, vehicle.lending.since) })}</span>
                      ) : null}
                    </div>
                    <button type="button" className="tm-knapp" aria-label={`${t("giveBack")}: ${title(t, vehicle)}`} onClick={() => onGiveBack?.(vehicle)}>
                      {t("giveBack")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <ForNew ctx={ctx} settings={settings ?? null} onSettings={onSettings} />
          <InId ctx={ctx} storage={storage ?? null} />
        </div>
      </div>
    </>
  );
}

export function PlacesPage({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Place | null>(null);
  const [settings, setSettings] = useState<OwnerSettings | null>(null);
  const [storage, setStorage] = useState<StorageUse | null>(null);
  const load = () => {
    api.settings().then(setSettings, () => setSettings(null));
    api.storage().then(setStorage, () => setStorage(null));
    api.places().then(setPlaces, (failure) => setError(problemText(t, failure)));
    api.vehicles().then((list) => setVehicles(list.vehicles), () => setVehicles([]));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  useEffect(load, []);
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      setError(null);
      await work();
      load();
      return true;
    } catch (failure) {
      setError(problemText(t, failure));
      return false;
    }
  };
  return (
    <>
      <PlacesView
        ctx={ctx}
        places={places}
        vehicles={vehicles}
        error={error}
        onAdd={(name) => attempt(() => api.addPlace(name))}
        onRename={(place, name) => attempt(() => api.renamePlace(place.id, name))}
        onRemove={setRemoving}
        onGiveBack={(vehicle) => void attempt(() => api.giveBack(vehicle.id, vehicle.version))}
        settings={settings}
        storage={storage}
        onSettings={(changed) => {
          setSettings(changed);
          void attempt(() => api.changeSettings(changed));
        }}
      />
      <Dialog open={removing !== null} title={t("removePlace")} onClose={() => setRemoving(null)}>
        <p>{removing ? t("removePlaceConfirm", { name: removing.name }) : ""}</p>
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={() => setRemoving(null)}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="tm-knapp cat-fara"
            onClick={async () => {
              const place = removing;
              setRemoving(null);
              if (place) await attempt(() => api.removePlace(place.id));
            }}
          >
            {t("removeYes")}
          </button>
        </div>
      </Dialog>
    </>
  );
}
