// Fordon: the fleet with search, filters and moving several at once (CAT-65, CAT-72, CAT-73).
import { linkClick } from "@trainmeet/design";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ENGINES, KINDS, STATES, type Account, type BatchSummary, type Place, type Vehicle, type VehicleKind, type VehicleList, type VehicleState } from "./api";
import { BatchesSection } from "./BatchPage";
import { OffersPanel } from "./Transfer";
import { Dialog, ErrorLine, fleetSummary, isOwner, kindText, mayEdit, Menu, noInFleet, oneMeet, problemText, StatePill, subtitle, title, type Ctx } from "./common";
import type { TextKey } from "./i18n";
import { labelsPath, PATHS, vehiclePath } from "./routes";
import { SCALES } from "./VehicleForm";

type TagFilter = "all" | "yes" | "no";
const SHORTCUTS = ["all", "engines", "wagons"] as const;
type KindGroup = (typeof SHORTCUTS)[number] | VehicleKind;

/** The shortcuts and the five individual kinds use the same filter (CAT-54, CAT-65). */
export function kindsFor(group: KindGroup): VehicleKind[] {
  if (group === "all") return [];
  if (group === "engines") return ENGINES;
  if (group === "wagons") return ["freight_wagon", "passenger_coach"];
  return [group];
}

export function whereText(vehicle: Vehicle): string {
  if (vehicle.state === "lent") return vehicle.lending?.to ?? "";
  if (vehicle.state === "home") return vehicle.place_name ?? "";
  // At the meet: where it stands when the owner has said so, otherwise which meet.
  return vehicle.trip?.spot || vehicle.trip?.name || "";
}

// Keep just the identifying text when a filter hides the row. Tag details,
// notes and pictures stay out of the selection.
type VehicleName = Pick<Vehicle, "litt" | "number">;
type Selection = ReadonlyMap<string, VehicleName>;

export type VehiclesViewProps = {
  ctx: Ctx;
  account: Account;
  list: VehicleList | null;
  q: string;
  state: VehicleState | null;
  group: KindGroup;
  scale?: string;
  place?: string;
  tagged?: TagFilter;
  places?: Place[];
  selected: Selection;
  error: string | null;
  /** The meet the vehicles are at, remembered from the whole list when a filter hides them. */
  meet?: string | null;
  /** The batches with photos still to approve (CAT-147, CAT-153). */
  batches?: BatchSummary[] | null;
  /** Offers waiting for the person, on their own fleet (CAT-216). */
  offers?: ReactNode;
  onQ?: (q: string) => void;
  onState?: (state: VehicleState | null) => void;
  onGroup?: (group: KindGroup) => void;
  onScale?: (scale: string) => void;
  onPlace?: (place: string) => void;
  onTagged?: (tagged: TagFilter) => void;
  onSelect?: (id: string, name: VehicleName | null) => void;
  onClearSelection?: () => void;
  onMove?: () => void;
};

/** Only the owner sees kinds. Do not copy tag names or UIDs into the fleet list. */
function VehicleTags({ ctx, vehicle }: { ctx: Ctx; vehicle: Vehicle }) {
  const { t } = ctx;
  if (isOwner(ctx) && vehicle.tags?.length) {
    return vehicle.tags.map(tag => (
      <span key={tag.assignment} className={`cat-pill cat-pill-tagg-${tag.kind}`}>{t(`tagKind_${tag.kind}`)}</span>
    ));
  }
  return <span className="cat-pill">{vehicle.tagged ? t("tagged") : t("untagged")}</span>;
}

/** The fleet as it looks, from its state. Rendered in the tests without fetching. */
export function VehiclesView(props: VehiclesViewProps) {
  const { ctx, account, list, q, state, group, selected } = props;
  const scale = props.scale ?? "";
  const place = props.place ?? "";
  const tagged = props.tagged ?? "all";
  const places = props.places ?? [];
  const { t, language, navigate } = ctx;
  const [more, setMore] = useState(kindsFor(group).length === 1 || scale !== "" || place !== "" || tagged !== "all");
  const groupName = group === "all" ? t("kindAll") : group === "engines" ? t("allEngines")
    : group === "wagons" ? t("allWagons") : kindText(t, group);
  const total = list?.total ?? 0;
  const searching = q.trim() !== "" || group !== "all" || state !== null || scale !== "" || place !== "" || tagged !== "all";
  // The thumbnails get a column only when some vehicle in the list has a picture (CAT-125).
  const pictured = list?.vehicles.some((vehicle) => vehicle.picture) ?? false;
  const owner = isOwner(ctx);
  const search = useRef<HTMLInputElement>(null);
  const visible = new Set(list?.vehicles.map(vehicle => vehicle.id));
  const hidden = [...selected].filter(([id]) => !visible.has(id));
  const labels = labelsPath([...selected.keys()]);
  // The ways to add. Med foto is the owner's own (CAT-46), and Lägg till flera reads up to 30
  // photos in a queue (CAT-147); someone who edits leaves photos for the owner, without AI
  // (CAT-153). Each file is a draft that the owner approves, as the photos (CAT-186).
  const ways: [string, TextKey][] = owner
    ? [
        [PATHS.newPhoto, "addWithPhoto"],
        [PATHS.newBatch, "addSeveral"],
        [PATHS.newVehicle, "addByHand"],
        [PATHS.importFiles, "importTitle"],
      ]
    : [
        [PATHS.newVehicle, "addByHand"],
        [PATHS.newBatch, "leaveToOwner"],
        [PATHS.importFiles, "importTitle"],
      ];
  return (
    <>
      <div className="cat-rubrikrad">
        <div>
          <p className="tm-overrubrik">{ctx.fleetTitle ?? t("fleetOf", { name: account.name })}</p>
          <h1>{t("vehicles")}</h1>
          {list ? <p className="cat-ingress">{fleetSummary(t, language, list, props.meet ?? oneMeet(list.vehicles))}</p> : null}
        </div>
        <div className="cat-knappar">
          {owner ? (
            <a className="tm-knapp" href={PATHS.places} onClick={linkClick(navigate, PATHS.places)}>
              {t("places")}
            </a>
          ) : null}
          {owner ? (
            // The QR labels are the owner's, as the tags are (CAT-46, CAT-184).
            <a className="tm-knapp" href={PATHS.labels} onClick={linkClick(navigate, PATHS.labels)}>
              {t("printLabels")}
            </a>
          ) : null}
          {mayEdit(ctx) ? (
            <Menu label={t("addVehicle")} className="tm-knapp primar cat-huvudknapp">
              {ways.map(([path, label]) => (
                <li key={path}>
                  <a href={path} onClick={linkClick(navigate, path)}>
                    {t(label)}
                  </a>
                </li>
              ))}
            </Menu>
          ) : null}
        </div>
      </div>

      {props.offers}
      <BatchesSection ctx={ctx} batches={props.batches} />

      <section className="tm-kort cat-lista cat-vagnpark" aria-label={t("vehicles")}>
        <div className="cat-verktyg">
          <input
            ref={search}
            className="cat-sok"
            type="search"
            value={q}
            aria-label={t("search")}
            placeholder={t("searchHint")}
            onChange={(event) => props.onQ?.(event.target.value)}
          />
          <div className="cat-chips" role="group" aria-label={t("stateFilter")}>
            <button type="button" className="cat-chip" aria-pressed={state === null} onClick={() => props.onState?.(null)}>
              {t("chipAll")} <span className="cat-antal">{total}</span>
            </button>
            {STATES.map((s) => (
              <button key={s} type="button" className="cat-chip" aria-pressed={state === s} onClick={() => props.onState?.(s)}>
                {t(`chip_${s}`)} <span className="cat-antal">{list?.counts[s] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="cat-segment" role="group" aria-label={t("kindFilter")}>
            {SHORTCUTS.map((g) => (
              <button key={g} type="button" aria-pressed={group === g} onClick={() => props.onGroup?.(g)}>
                {t(g === "all" ? "kindAll" : g === "engines" ? "kindEngines" : "kindWagons")}
              </button>
            ))}
          </div>
          <button type="button" className="cat-chip cat-fler" aria-expanded={more} aria-controls="fler-filter" onClick={() => setMore(!more)}>
            {t("moreFilters")}{!more && group !== "all" ? " · " + groupName : ""}
          </button>
          <div id="fler-filter" className="cat-filterrad" hidden={!more}>
            <label className="cat-dold" htmlFor="filter-slag">{t("kindFilter")}</label>
            <select id="filter-slag" className="cat-filter" value={group}
              onChange={(event) => props.onGroup?.(event.target.value as KindGroup)}>
              <option value="all">{t("kindAll")}</option>
              <option value="engines">{t("allEngines")}</option>
              <option value="wagons">{t("allWagons")}</option>
              {KINDS.map(kind => <option key={kind} value={kind}>{kindText(t, kind)}</option>)}
            </select>
            <label className="cat-dold" htmlFor="filter-skala">{t("scaleFilter")}</label>
            <select id="filter-skala" className="cat-filter" aria-label={t("scaleFilter")} value={scale} onChange={(event) => props.onScale?.(event.target.value)}>
              <option value="">{t("scaleAll")}</option>
              {SCALES.map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
            <label className="cat-dold" htmlFor="filter-plats">{t("placeFilter")}</label>
            <select id="filter-plats" className="cat-filter" aria-label={t("placeFilter")} value={place} onChange={(event) => props.onPlace?.(event.target.value)}>
              <option value="">{t("placeAll")}</option>
              <option value="none">{t("noPlace")}</option>
              {places.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
            <label className="cat-dold" htmlFor="filter-tagg">{t("tagFilter")}</label>
            <select id="filter-tagg" className="cat-filter" aria-label={t("tagFilter")} value={tagged} onChange={(event) => props.onTagged?.(event.target.value as TagFilter)}>
              <option value="all">{t("tagAll")}</option>
              <option value="yes">{t("tagYes")}</option>
              <option value="no">{t("tagNo")}</option>
            </select>
          </div>
        </div>

        {owner && selected.size > 0 ? (
          <div className="cat-urval">
            {hidden.length > 0 && (
              <div className="cat-dolda-val">
                <span role="status">{hidden.length === 1 ? t("hiddenSelectionOne") : t("hiddenSelection", { n: hidden.length })}</span>
                {hidden.map(([id, vehicle]) => (
                  <button type="button" key={id} className="tm-knapp" onClick={() => {
                    props.onSelect?.(id, null);
                    search.current?.focus();
                  }}>
                    {t("deselectVehicle", { name: title(t, vehicle) })}
                  </button>
                ))}
              </div>
            )}
            <button type="button" className="tm-knapp" onClick={props.onMove}>
              {selected.size === 1 ? t("moveSelectedOne") : t("moveSelected", { n: selected.size })}
            </button>
            <a className="tm-knapp" href={labels} onClick={linkClick(navigate, labels)}>
              {selected.size === 1 ? t("labelsSelectedOne") : t("labelsSelected", { n: selected.size })}
            </a>
            <button type="button" className="tm-knapp" onClick={props.onClearSelection}>{t("clearSelection")}</button>
          </div>
        ) : null}

        <ErrorLine text={props.error} />

        {list === null ? (
          <p className="cat-laddar">{t("loading")}</p>
        ) : list.vehicles.length === 0 ? (
          <p className="cat-tom-lista">{searching ? t("noMatch") : t("fleetNone")}</p>
        ) : (
          <table className="cat-tabell">
            <thead>
              <tr>
                <th className="cat-val">
                  <span className="cat-dold">{t("move")}</span>
                </th>
                {pictured ? <th className="cat-bildcell">{t("colPicture")}</th> : null}
                <th>{t("colVehicle")}</th>
                <th className="cat-evn">{t("colEvn")}</th>
                <th>{t("colWhere")}</th>
                <th className="cat-taggcell">{t("colTag")}</th>
              </tr>
            </thead>
            <tbody>
              {list.vehicles.map((vehicle) => (
                <tr key={vehicle.id}>
                  <td className="cat-val">
                    {isOwner(ctx) ? (
                      <input
                        type="checkbox"
                        checked={selected.has(vehicle.id)}
                        aria-label={t("selectVehicle", { name: title(t, vehicle) })}
                        onChange={(event) => props.onSelect?.(vehicle.id, event.target.checked ? { litt: vehicle.litt, number: vehicle.number } : null)}
                      />
                    ) : null}
                  </td>
                  {pictured ? (
                    <td className="cat-bildcell">
                      {vehicle.picture ? (
                        // The name beside it is the link and says what it is: this one is for the finger and the mouse.
                        <a href={vehiclePath(vehicle.id)} onClick={linkClick(navigate, vehiclePath(vehicle.id))} tabIndex={-1} aria-hidden="true">
                          <img className="cat-listbild" src={vehicle.picture.thumb_url} alt="" width={72} height={48} loading="lazy" decoding="async" />
                        </a>
                      ) : null}
                    </td>
                  ) : null}
                  <td className="cat-fordonscell">
                    <a className="cat-fordon" href={vehiclePath(vehicle.id)} onClick={linkClick(navigate, vehiclePath(vehicle.id))}>
                      <b>{title(t, vehicle)}</b>
                      {vehicle.status === "draft" ? <span className="cat-pill">{t("draft")}</span> : null}
                    </a>
                    <span className="cat-under">{subtitle(t, vehicle)}</span>
                  </td>
                  <td className="cat-evn tm-mono">{vehicle.evn?.text ?? ""}</td>
                  <td className="cat-platscell">
                    {vehicle.state === "home" ? (
                      <span className="cat-hemma">
                        {vehicle.place_name ? <span className="cat-hemmaord">{t("state_home")} · </span> : t("state_home")}
                        {vehicle.place_name}
                      </span>
                    ) : (
                      <div className="cat-var">
                        <StatePill t={t} state={vehicle.state} />
                        <span>{whereText(vehicle)}</span>
                      </div>
                    )}
                  </td>
                  <td className="cat-taggcell">
                    <div className="cat-var"><VehicleTags ctx={ctx} vehicle={vehicle} /></div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

/** Choose a place to move one or several vehicles to (CAT-73). */
export function MoveDialog({
  ctx,
  open,
  selected,
  onClose,
  onMove,
}: {
  ctx: Ctx;
  open: boolean;
  selected?: Selection;
  onClose: () => void;
  onMove: (place: string | null) => Promise<void>;
}) {
  const { t } = ctx;
  const [busy, setBusy] = useState(false);
  const choose = async (place: string | null) => {
    setBusy(true);
    await onMove(place);
    setBusy(false);
  };
  return (
    <Dialog open={open} title={t("moveTitle")} onClose={onClose}>
      {open && isOwner(ctx) && selected && (
        <ul className="cat-valda-fordon" aria-label={t("selectionTitle")}>
          {[...selected].map(([id, vehicle]) => <li key={id}>{title(t, vehicle)}</li>)}
        </ul>
      )}
      {open && <PlaceChoices ctx={ctx} busy={busy} choose={choose} />}
      <div className="cat-dialogknappar">
        <button type="button" className="tm-knapp" onClick={onClose}>
          {t("cancel")}
        </button>
      </div>
    </Dialog>
  );
}

/** Each opening has its own list. A slow answer from a dismissed dialog
 * must not replace the new choices, even for the same fleet. */
function PlaceChoices({ ctx: { t }, busy, choose }: {
  ctx: Ctx;
  busy: boolean;
  choose: (place: string | null) => void;
}) {
  const [places, setPlaces] = useState<Place[] | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    api.places().then(
      list => { if (current) setPlaces(list); },
      () => { if (current) setPlaces("failed"); },
    );
    return () => { current = false; };
  }, [attempt]);

  if (places === null) return <p role="status">{t("loadingPlaces")}</p>;
  if (places === "failed") return (
    <>
      <p className="cat-fel" role="alert">{t("placesUnavailable")}</p>
      <button type="button" className="tm-knapp" onClick={() => {
        setPlaces(null);
        setAttempt(n => n + 1);
      }}>{t("retryPlaces")}</button>
    </>
  );
  return (
    <ul className="cat-platsval">
      {places.map((place) => (
        <li key={place.id}>
          <button type="button" className="tm-knapp" disabled={busy} onClick={() => choose(place.id)}>
            {place.name}
          </button>
        </li>
      ))}
      <li>
        <button type="button" className="tm-knapp" disabled={busy} onClick={() => choose(null)}>
          {t("noPlace")}
        </button>
      </li>
    </ul>
  );
}

export function VehiclesPage({ ctx, account }: { ctx: Ctx; account: Account }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState<VehicleState | null>(null);
  const [group, setGroup] = useState<KindGroup>("all");
  const [scale, setScale] = useState("");
  const [place, setPlace] = useState("");
  const [tagged, setTagged] = useState<TagFilter>("all");
  const [places, setPlaces] = useState<Place[]>([]);
  const [list, setList] = useState<VehicleList | null>(null);
  const [selected, setSelected] = useState<Selection>(new Map());
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [batches, setBatches] = useState<BatchSummary[] | null>(null);
  const [meet, setMeet] = useState<string | null>(null);
  const editing = mayEdit(ctx);

  useEffect(() => {
    // The batches still to approve: someone who looks has none (CAT-153).
    if (editing) api.batches().then(setBatches, () => setBatches(null));
  }, [editing]);

  useEffect(() => {
    api.places().then(setPlaces, () => setPlaces([]));
  }, [round]);

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      api.vehicles({
        q,
        state,
        kinds: kindsFor(group),
        scale,
        place,
        tagged: tagged === "all" ? null : tagged === "yes",
      }).then(
        (found) => {
          if (!current) return;
          setList(found);
          setError(null);
          // A filter hides vehicles, not where they are.
          if (found.vehicles.length === found.total) setMeet(oneMeet(found.vehicles));
        },
        (failure) => {
          if (!current) return;
          setError(problemText(ctx.t, failure));
          noInFleet(ctx, failure);
        },
      );
    }, 200);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, state, group, scale, place, tagged, round, ctx.t]);

  return (
    <>
      <VehiclesView
        ctx={ctx}
        account={account}
        list={list}
        q={q}
        state={state}
        group={group}
        scale={scale}
        place={place}
        tagged={tagged}
        places={places}
        selected={selected}
        error={error}
        batches={batches}
        meet={meet}
        offers={ctx.fleetTitle ? null : <OffersPanel ctx={ctx} onChanged={() => setRound((n) => n + 1)} />}
        onQ={setQ}
        onState={setState}
        onGroup={setGroup}
        onScale={setScale}
        onPlace={setPlace}
        onTagged={setTagged}
        onClearSelection={() => setSelected(new Map())}
        onSelect={(id, name) =>
          setSelected((before) => {
            const next = new Map(before);
            if (name) next.set(id, name);
            else next.delete(id);
            return next;
          })
        }
        onMove={() => setMoving(true)}
      />
      <MoveDialog
        ctx={ctx}
        open={moving}
        selected={selected}
        onClose={() => setMoving(false)}
        onMove={async (place) => {
          try {
            await api.move([...selected.keys()], place);
            setSelected(new Map());
            setMoving(false);
            setRound((n) => n + 1);
          } catch (failure) {
            setMoving(false);
            setError(problemText(ctx.t, failure));
          }
        }}
      />
    </>
  );
}
