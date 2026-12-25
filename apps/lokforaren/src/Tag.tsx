import type { Package } from "@trainmeet/hubben";
import { useLayoutEffect, useRef, type ChangeEvent } from "react";
import { LEVELS, refKey, trainsOf, type Level, type ServiceOffer } from "./api";
import { serviceSeconds, serviceTime } from "./clock";
import { wholeMinutes } from "./korplan";
import { paperStatusText, RejectedCard, runningPaper } from "./Papper";
import type { Lok, LokState } from "./store";
import { type Text } from "./text";
import { driverText } from "./trainText";
import { Bangardar, Fordon, ForstaLok } from "./OmTjansten";
import { Tidtabell } from "./Tidtabell";
import { mapPosition, Topologi, usePackage } from "./Topologi";
import { Icon, PageHead, Problem } from "./ui";

// Tåg (LOK-17, LOK-18, LOK-19, LOK-25, LOK-29, LOK-31, LOK-32, LOK-40; valj-tjanst.jpg,
// sok-nummer.jpg, valj-tag.jpg, ta-over.jpg): the services in start order with the driver's
// level first, a search on the paper's number, the camera for the paper's front, a service
// released on the line to take over, and one handed out by the dispatcher. On a meet without
// duties the services are the trains. A driver running after a paper that waits for
// Trafikledningen may still take a planned service instead (LF16).

const rank = (level: Level | null | undefined) => (level ? LEVELS.indexOf(level) : -1);

export function overLevel(offer: ServiceOffer, mine: Level | undefined): boolean {
  return Boolean(mine && offer.level && rank(offer.level) > rank(mine));
}

/** Minutes until the service starts on Drift's clock, or null. */
export function minutesTo(time: ServiceOffer["start"], now: number | null): number | null {
  const start = serviceSeconds(time);
  if (start === null || now === null) return null;
  return wholeMinutes(start - now);
}

export type Groups = { fits: ServiceOffer[]; released: ServiceOffer[]; rest: { start: string; offers: ServiceOffer[] }[] };

/** The list as the tab shows it: released on the line and free first (LOK-40), then the free
 * ones on the driver's level (LOK-32), then all the others in start order under their start
 * time, as the paper's front would be found (LOK-19). */
export function groupServices(offers: ServiceOffer[], prioritize = true): Groups {
  const released = offers.filter((o) => o.released_on_line && !o.taken && !o.done);
  const fits = prioritize ? offers.filter((o) => o.matches_level && !o.taken && !o.done && !released.includes(o)) : [];
  const others = offers.filter((o) => !released.includes(o) && !fits.includes(o));
  const startOf = (o: ServiceOffer) => serviceSeconds(o.start) ?? Number.MAX_SAFE_INTEGER;
  others.sort((a, b) => startOf(a) - startOf(b) || a.number.localeCompare(b.number, "sv", { numeric: true }));
  const rest: Groups["rest"] = [];
  for (const offer of others) {
    const start = serviceTime(offer.start) ?? "";
    const last = rest[rest.length - 1];
    if (last && last.start === start) last.offers.push(offer);
    else rest.push({ start, offers: [offer] });
  }
  return { fits, released, rest };
}

function Status({ offer, mine, text, trains }: { offer: ServiceOffer; mine: string | undefined; text: Text; trains: boolean }) {
  if (offer.driver && offer.driver === mine) return <span className="lok-status din">{text.yours}</span>;
  if (offer.done) return <span className="lok-status klar">{text.done}</span>;
  if (offer.taken) return <span className="lok-status tagen">{offer.driver_name ? text.drives(offer.driver_name) : text.someoneDrives}</span>;
  return (
    <span className="lok-status ledig">
      <span aria-hidden="true">●</span> {trains ? text.freeTrain : text.free}
    </span>
  );
}

/** A service in a list (valj-tjanst.jpg): its number, the way, the end, who drives and the
 * level. withStart: the start time first, as beside the paper (foto-saknas.jpg). */
export function Row({ lok, state, offer, now, text, withStart = false, onChoose }: { lok: Lok; state: LokState; offer: ServiceOffer; now: number | null; text: Text; withStart?: boolean; onChoose?: (offer: ServiceOffer) => void }) {
  const trains = offer.service.kind === "train";
  const me = state.me?.driver;
  const over = overLevel(offer, me?.level);
  const minutes = minutesTo(offer.start, now);
  const detail = trains
    ? `${serviceTime(offer.start) ?? ""}${minutes !== null && minutes > 0 ? ` · ${text.inMinutes(minutes)}` : ""}`
    : [text.until(serviceTime(offer.end) ?? "–"), offer.operator, over && text.overLevel].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" className={`lok-tjanst${offer.taken || offer.done ? " upptagen" : ""}`} onClick={() => (onChoose ? onChoose(offer) : lok.select(offer))}>
        <span className="lok-nummer tm-mono">{offer.number}</span>
        <span className="lok-vag">
          <b>
            {withStart && !trains && serviceTime(offer.start) ? `${serviceTime(offer.start)} · ` : ""}
            {offer.start.place_name} → {offer.end.place_name}
          </b>
          <span className={over ? "over" : undefined}>{detail}</span>
        </span>
        <span className="lok-hoger">
          <Status offer={offer} mine={me?.id} text={text} trains={trains} />
          {offer.level && <span className={`lok-niva niva-${offer.level}`}>{text.levels[offer.level]}</span>}
          {trains && offer.operator && <span className="lok-niva">{offer.operator}</span>}
        </span>
      </button>
    </li>
  );
}

/** The paper's front in the app, to compare with the paper (LOK-19, sok-nummer.jpg). */
export function Front({ offer, text, paper, now }: { offer: ServiceOffer; text: Text; paper: string | null; now: number | null }) {
  const trains = offer.service.kind === "train";
  const minutes = minutesTo(offer.start, now);
  return (
    <div className="lok-framsida">
      {offer.paper && <span className="lok-papper">{text.afterPaper}</span>}
      <span className="lok-framsida-ord">{trains ? text.train : text.service}</span>
      <span className="lok-framsida-nummer tm-mono">{offer.number}</span>
      {paper && paper !== offer.number && <span className="lok-pa-papper">{text.onPaper(paper)}</span>}
      <p>
        {text.startsLine} <b className="tm-mono">{serviceTime(offer.start) ?? "–"}</b> {text.at} <b>{offer.start.place_name}</b>
      </p>
      <p>
        {text.endsLine} <b className="tm-mono">{serviceTime(offer.end) ?? "–"}</b> {text.at} <b>{offer.end.place_name}</b>
      </p>
      <p className="lok-framsida-bolag">
        {[offer.operator, trainsOf(offer).length && !trains ? text.trains(trainsOf(offer).join(", ")) : null, minutes !== null && minutes > 0 ? text.beginsIn(minutes) : null].filter(Boolean).join(" · ")}
      </p>
      {offer.level && <p className={`lok-svarighet niva-${offer.level}`}>{text.difficulty(text.levels[offer.level])}</p>}
    </div>
  );
}

/** Från trafikledningen (LOK-30, valj-tag.jpg): the service handed out, to take or not now. */
export function GivenCard({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  const by = lok.givenBy();
  const offer = state.me?.service;
  if (!by || !offer) return null;
  const text = driverText(state);
  const minutes = minutesTo(offer.start, now);
  const trains = offer.service.kind === "train";
  return (
    <section className="lok-utdelad" aria-label={text.givenBy[by]}>
      <p className="lok-overrubrik">{text.givenBy[by]}</p>
      <div className="lok-utdelad-rad">
        <b>{[trains ? text.trainNumber(offer.number) : text.serviceNumber(offer.number), offer.operator].filter(Boolean).join(" · ")}</b>
        <b className="tm-mono">{serviceTime(offer.start)}</b>
      </div>
      <p>
        {offer.start.place_name} → {offer.end.place_name}
        {minutes !== null ? ` · ${text.beginsIn(minutes)}` : ""}
      </p>
      <div className="lok-knappar">
        <button type="button" className="lok-knapp primar" onClick={() => lok.acknowledge()}>
          {trains ? text.takeTrain : text.takeIt}
        </button>
        <button type="button" className="lok-knapp" disabled={state.busy} onClick={() => void lok.release()}>
          {text.notNow}
        </button>
      </div>
    </section>
  );
}

/** The camera beside the search (valj-tjanst.jpg): the paper's front and its pages, to the page
 * that shows the price before anything is read (LOK-18, LOK-29). */
function Camera({ lok, state, text }: { lok: Lok; state: LokState; text: Text }) {
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    lok.navigate("papper");
    if (files.length) void lok.addPages(files);
  };
  return (
    <label className={`lok-kamera${state.me?.service ? " av" : ""}`} title={text.photoFront}>
      {Icon.camera}
      <span className="lok-dold">{text.photoFront}</span>
      <input className="lok-dold" type="file" accept="image/*" capture="environment" multiple disabled={Boolean(state.me?.service) || state.busy} onChange={choose} />
    </label>
  );
}

/** LF4. Filters use the full list and place IDs. A filter never sends a
 * request, changes the driver's level or hides a train waiting on the line. */
function ServiceFilters({ lok, state, offers, trains }: { lok: Lok; state: LokState; offers: ServiceOffer[]; trains: boolean }) {
  const text = driverText(state);
  const filters = state.serviceFilters;
  const starts = new Map<number, string>();
  for (const { start } of offers) {
    const at = serviceSeconds(start);
    if (at !== null) starts.set(at, serviceTime(start)!);
  }
  const times = [...starts.keys()].sort((a,b) => a - b).map(t => starts.get(t)!);
  const stations = [...new Map(offers.map(o => [o.start.place, o.start.place_name])).entries()]
    .sort((a,b) => a[1].localeCompare(b[1], state.language));
  const level = LEVELS.find(l => l === filters.level);
  const active = [
    filters.from && `${text.startFrom} ${filters.from}`,
    stations.find(([id]) => id === filters.station)?.[1],
    level ? text.levels[level] : filters.level === "all" ? text.allByTime : null,
  ].filter(Boolean);
  if (offers.length < 2 && !active.length) return null;
  return (
    <div className="lok-filter">
      <div className="lok-filter-val">
        <select aria-label={text.startFrom} value={filters.from ?? ""}
          onChange={event => lok.filterServices({ ...filters, from:event.target.value })}>
          <option value="">{text.startFrom}</option>
          {times.map(time => <option key={time} value={time}>{time}</option>)}
        </select>
        <select aria-label={text.startStation} value={filters.station ?? ""}
          onChange={event => lok.filterServices({ ...filters, station:event.target.value })}>
          <option value="">{text.anyStation}</option>
          {stations.map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {!trains && (
          <select aria-label={text.levelFilter} title={filters.level ? text.levelFilter : text.myLevelFirst} value={filters.level ?? ""}
            onChange={event => lok.filterServices({ ...filters, level:event.target.value as typeof filters.level })}>
            <option value="">{text.levelFilter}</option>
            <option value="all">{text.allLevels}</option>
            {LEVELS.map(key => <option key={key} value={key}>{text.levels[key]}</option>)}
          </select>
        )}
      </div>
      {active.length > 0 && (
        <div className="lok-filter-svar">
          <span>{active.join(" · ")}</span>
          <button type="button" className="lok-lank" onClick={() => lok.filterServices({})}>{text.resetFilters}</button>
        </div>
      )}
    </div>
  );
}

function currentHandover(offer: ServiceOffer, state: LokState) {
  const revision = state.services?.revision;
  if (!offer.released_on_line || offer.done || !state.me?.settings.reality || revision == null || revision < state.me.revision) return null;
  return offer.handover;
}

function Handover({ details, text, showTrain }: { details: ServiceOffer["handover"]; text: Text; showTrain?: boolean }) {
  if (!details) return null;
  const stops = details.next_stops.map(stop => [stop.place_name, serviceTime(stop)].filter(Boolean).join(" "));
  return (
    <div className="lok-byte">
      <p>
        {showTrain && <b>{text.trainNumber(details.train_number)} · </b>}
        {text.between(details.from_name, details.to_name)}
        {details.released_at && ` ${text.releasedAt(details.released_at)}`}
      </p>
      {!!stops.length && <p>{text.plannedStops} · {stops.join(" · ")}</p>}
    </div>
  );
}

export function TagTab({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  const text = driverText(state);
  const query = state.query;
  const offers = state.services?.services ?? [];
  const trains = state.services?.kind === "train";
  const mine = state.me?.service;
  const paper = runningPaper(state);
  const blocked = !lok.mayTake();
  const searching = query.trim() !== "";
  const pending = searching && (!state.services || state.services.pending) && !state.problem;
  const exact = searching ? offers.find((o) => o.exact) : undefined;
  const filters = state.serviceFilters;
  const selected = filters.from && offers.find(o => serviceTime(o.start) === filters.from);
  const from = selected ? serviceSeconds(selected.start) : null;
  const filtered = !searching && Boolean(filters.from || filters.level || filters.station);
  const visible = offers.filter(o => o !== exact && (!filtered || (
    (from === null || (serviceSeconds(o.start) ?? -1) >= from) &&
    (!filters.station || o.start.place === filters.station) &&
    (!filters.level || filters.level === "all" || o.level === filters.level)
  )));
  const groups = groupServices(visible, !filters.level);
  const pinned = filtered ? groupServices(offers).released : groups.released;
  const level = state.me?.driver.level;
  const search = (value: string) => {
    void lok.loadServices(value);
  };
  const lookByStart = () => {
    lok.paperHint(trains ? null : query.trim());
    search("");
  };
  return (
    <main className="lok-sida" id="innehall">
      <PageHead title={trains ? text.chooseTrain : text.chooseService} sub={trains ? text.noDuties : (state.meetName ?? "")} />
      {!(searching && exact) && <Problem text={state.problem} />}
      <GivenCard lok={lok} state={state} now={now} />
      <RejectedCard lok={lok} state={state} />
      {mine && !lok.givenBy() && (
        <section className="lok-min-tjanst">
          <p className="lok-overrubrik">
            {text.yourService}
            {paper ? ` · ${text.afterPaper}` : ""}
          </p>
          <div className="lok-utdelad-rad">
            <b>{mine.service.kind === "train" ? text.trainNumber(mine.number) : text.serviceNumber(mine.number)}</b>
            <span className="tm-mono">{serviceTime(mine.start)}</span>
          </div>
          <p>
            {mine.start.place_name} → {mine.end.place_name}
            {paper ? ` · ${paperStatusText(paper, text)}` : ""}
          </p>
          <button type="button" className="lok-knapp primar" onClick={() => lok.navigate("korplan")}>
            {text.toKorplan}
          </button>
        </section>
      )}
      {pinned.map((offer) => {
        const active = currentHandover(offer, state);
        const numbers = active ? [active.train_number] : trainsOf(offer);
        return (
          <section key={refKey(offer.service)} className="lok-utan-forare">
            <p className="lok-overrubrik">{text.standsWithout}</p>
            <div className="lok-utdelad-rad">
              <b>
                {trains ? text.trainNumber(offer.number) : text.serviceNumber(offer.number)}
                {!trains && numbers.length ? ` · ${text.trains(numbers.join(", "))}` : ""}
              </b>
              {offer.level && <span className={`lok-niva niva-${offer.level}`}>{text.levels[offer.level]}</span>}
            </div>
            {active ? (
              <>
                <Handover details={active} text={text} />
                <p>{text.endsLine} {serviceTime(offer.end) ?? "–"} {text.at} {offer.end.place_name}</p>
              </>
            ) : (
              <p>{offer.start.place_name} → {offer.end.place_name}{offer.end.time && ` · ${text.until(serviceTime(offer.end) ?? "–")}`}</p>
            )}
            <button type="button" className="lok-knapp primar" disabled={state.busy || blocked} onClick={() => void lok.claim(offer, state.paper)}>
              {text.takeOver}
            </button>
          </section>
        );
      })}
      <div className="lok-sok">
        <label className="lok-sokfalt">
          {Icon.search}
          <span className="lok-dold">{trains ? text.searchTrain : text.searchService}</span>
          <input type="search" inputMode="numeric" value={query} placeholder={trains ? text.searchTrain : text.searchService} onChange={(event) => search(event.target.value)} />
        </label>
        {!trains && <Camera lok={lok} state={state} text={text} />}
      </div>
      {!searching && <ServiceFilters lok={lok} state={state} offers={offers} trains={trains} />}
      {filtered && visible.length === 0 && <p className="lok-not" role="status">{text.noFiltered}</p>}
      {state.paper && !trains && !searching && (
        <p className="lok-upplysning">
          {text.paperChip(state.paper)} · {text.wrongNumber}{" "}
          <button type="button" className="lok-lank" onClick={() => lok.paperHint(null)}>
            {text.close}
          </button>
        </p>
      )}
      {searching && exact && (
        <section className="lok-nummertraff" aria-label={text.hitOnNumber(query.trim())}>
          <h2 className="lok-avsnitt">{text.hitOnNumber(query.trim())}</h2>
          {exact.done && <p className="lok-upplysning" role="status">{text.done}</p>}
          <Front offer={exact} text={text} paper={null} now={now} />
          <Handover details={currentHandover(exact, state)} text={text} showTrain={!trains} />
          {!trains && <p className="lok-varning">
            {Icon.warning}
            <span>
              <b>{text.compare}</b> {text.compareNote}
            </span>
          </p>}
          <Problem text={state.problem} />
          <div className="lok-knappar staplade">
            {!exact.done && (
              <button type="button" className="lok-knapp primar stor" disabled={state.busy || exact.taken || blocked} onClick={() => void lok.claim(exact)}>
                {exact.taken ? (exact.driver_name ? text.drives(exact.driver_name) : text.someoneDrives) : exact.released_on_line ? text.takeOver : trains ? text.takeTrain : text.thatsMine}
              </button>
            )}
            <button type="button" className="lok-knapp stor" onClick={lookByStart}>
              {trains ? text.showTrains : text.notIt}
            </button>
          </div>
        </section>
      )}
      {searching && !exact && state.services && !state.services.pending && (
        <p className="lok-upplysning">
          {trains ? text.noTrainHit(query.trim()) : text.noHit(query.trim())}{" "}
          <button type="button" className="lok-lank" onClick={lookByStart}>
            {trains ? text.showTrains : text.notIt}
          </button>
          {!trains && !mine && (
            <>
              {" "}
              <button type="button" className="lok-lank" onClick={() => lok.navigate("papper")}>
                {text.notFound}
              </button>
            </>
          )}
        </p>
      )}
      {groups.fits.length > 0 && level && (
        <section>
          <h2 className="lok-avsnitt">{text.fitsLevel(text.levels[level])}</h2>
          <ul className="lok-lista">
            {groups.fits.map((offer) => (
              <Row key={refKey(offer.service)} lok={lok} state={state} offer={offer} now={now} text={text} withStart />
            ))}
          </ul>
        </section>
      )}
      {groups.rest.length > 0 && (
        <section>
          <h2 className="lok-avsnitt">
            {exact ? text.otherMatches : filtered
              ? `${text.showing} ${visible.length} / ${offers.length}`
              : offers.length === 1 ? (trains ? text.train : text.service) : (trains ? text.allTrains(offers.length) : text.allServices(offers.length))}
          </h2>
          <div className="lok-lista-ram">
            {groups.rest.map((group) => (
              <div key={group.start}>
                {!trains && <h3 className="lok-start">{text.startsAt(group.start || "–")}</h3>}
                <ul className="lok-lista">
                  {group.offers.map((offer) => (
                    <Row key={refKey(offer.service)} lok={lok} state={state} offer={offer} now={now} text={text} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
      {pending ? <p className="lok-not" role="status">{text.searching}</p> : (
        <p className="lok-not">{trains ? text.trainsOnly : text.wrongNumber}</p>
      )}
      {!trains && !mine && !pending && (
        <button type="button" className="lok-knapp stor" onClick={() => lok.navigate("papper")}>
          {Icon.camera} {text.notFound}
        </button>
      )}
    </main>
  );
}

/** Tjänstens kort (taget.jpg, om-taget.jpg): the front, the vehicles and turns, the line
 * (LOK-28), the yards, the instructions, and Ta tjänsten. */
export function TjanstKort({ lok, state, now, initialPackage }: { lok: Lok; state: LokState; now: number | null; initialPackage?: Package | null }) {
  const text = driverText(state, state.selected?.service.kind);
  const fetched = usePackage(state.me?.driver.id, state.me?.planRevision);
  const pkg = initialPackage !== undefined ? initialPackage : fetched;
  const offer = state.selected ?? state.me?.service ?? null;
  const map = state.route === "banan";
  const main = useRef<HTMLElement>(null);
  const read = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLElement>(null);
  const previous = useRef(map);
  useLayoutEffect(() => {
    if (map === previous.current) return;
    previous.current = map;
    main.current?.querySelector<HTMLButtonElement>(map ? ".lok-tillbaka" : ".lok-till-banan")?.focus();
  }, [map]);
  if (!offer) {
    return (
      <main className="lok-sida" id="innehall">
        <PageHead title={text.chooseService} back onBack={() => lok.navigate("tag")} backLabel={text.back} />
      </main>
    );
  }
  const trains = offer.service.kind === "train";
  const me = state.me;
  const isMine = Boolean(me?.service && refKey(me.service.service) === refKey(offer.service));
  const paper = isMine ? lok.paperOf(offer) : state.paper;
  const takenByOther = offer.taken && !isMine;
  const hasOriginal = offer.service.kind === "duty" &&
    Boolean(pkg?.duties?.find(duty => duty.id === offer.service.id)?.original_sha256);
  // Instead of the paper that waits for Trafikledningen (LF16): the paper is let go.
  const instead = !isMine && me?.service?.paper === "waiting";
  const back = () => lok.navigate(isMine ? "korplan" : instead || state.comparison ? "papper" : "tag");
  const mode = lok.clock.mode();
  const position = pkg && !state.planUnavailable && (mode === "running" || mode === "stopped") &&
    lok.clock.gameDay() === me?.clock.game_day ? mapPosition(pkg, offer, me, state.korplan) : null;
  const line = <Topologi pkg={pkg} offer={offer} text={text} position={position} standalone={map}
    mapRevision={map && !state.planUnavailable && (mode === "running" || mode === "stopped") ? me?.planRevision : null} />;
  if (map) {
    return (
      <main ref={main} className="lok-sida lok-banan" id="innehall">
        <PageHead title={text.layout} sub={state.meetName} back onBack={() => lok.navigate("tjanst")} backLabel={text.back} />
        {pkg ? (
          <div className="lok-bankort">
            {line}
            <Bangardar pkg={pkg} text={text} />
          </div>
        ) : <p role="status">{text.loadingLayout}</p>}
      </main>
    );
  }
  return (
    <main ref={main} className="lok-sida lok-tjanstekort" id="innehall">
      <PageHead
        title={trains ? text.trainNumber(offer.number) : text.serviceNumber(offer.number)}
        aside={<button type="button" className="lok-knapp lok-till-banan" onClick={() => lok.navigate("banan")}>{text.layout}</button>}
        sub={[!trains && trainsOf(offer).length ? text.trains(trainsOf(offer).join(", ")) : null, offer.operator].filter(Boolean).join(" · ")}
        back
        onBack={back}
        backLabel={text.back}
      />
      <Problem text={state.problem} />
      <div className="lok-tjanstval">
        <Front offer={offer} text={text} paper={paper} now={now} />
        <ForstaLok pkg={pkg} offer={offer} text={text} />
        <ul className="lok-lankar">
          <li>
            <button type="button" onClick={() => lok.navigate("instruktioner")}>
              <span className="lok-rod">{Icon.warning}</span>
              <span>{text.readInstructions}</span>
              {Icon.chevron}
            </button>
          </li>
          <li>
            <button type="button" ref={read} aria-controls="lok-hela" onClick={() => {
              details.current?.focus({ preventScroll: true });
              details.current?.scrollIntoView({ block: "start" });
            }}>
              {Icon.korplan}
              <span>{text.readAll}</span>
              {Icon.chevron}
            </button>
          </li>
          {isMine && me?.assignment && hasOriginal && (
              <li>
                <a href={"/api/drift/1/drivers/original.pdf?assignment=" + encodeURIComponent(me.assignment)} download="koruppdrag.pdf">
                  {Icon.paper}
                  <span>{text.originalPdf}</span>
                  {Icon.chevron}
                </a>
              </li>
            )}
        </ul>
        <div className="lok-knappar">
          {isMine ? (
            <button type="button" className="lok-knapp primar stor" onClick={() => lok.navigate("korplan")}>
              {text.toKorplan}
            </button>
          ) : offer.done ? (
            <p className="lok-upplysning">{text.done}</p>
          ) : takenByOther ? (
            <p className="lok-upplysning">{offer.driver_name ? text.drives(offer.driver_name) : text.taken}</p>
          ) : (
            <button type="button" className="lok-knapp primar stor" disabled={state.busy || !lok.mayTake()} onClick={() => void lok.claim(offer, state.paper)}>
              {instead ? text.takeInstead : offer.released_on_line ? text.takeOver : trains ? text.takeTrain : text.takeIt}
            </button>
          )}
          <button type="button" className="lok-knapp stor" onClick={back}>
            {text.back}
          </button>
        </div>
        {instead && <p className="lok-not">{offer.done || takenByOther ? text.paperStatus.waiting : text.paperGoes}</p>}
      </div>
      <section ref={details} className="lok-hela" id="lok-hela" aria-label={text.readAll} tabIndex={-1}>
        {!pkg && me?.driver.id && <p className="lok-upplysning" role="status">{text.loadingPlan}</p>}
        {hasOriginal && !isMine && !takenByOther && !offer.done && !state.planUnavailable && (
          <p className="lok-not">{text.originalAfterClaim}</p>
        )}
        <Fordon pkg={pkg} offer={offer} text={text} />
        <Tidtabell pkg={pkg} offer={offer} paper={isMine ? me?.paper : null} text={text} />
        {line}
        <Bangardar pkg={pkg} text={text} />
        <button type="button" className="lok-knapp stor" onClick={() => {
          read.current?.focus({ preventScroll: true });
          window.scrollTo(0, 0);
        }}>{text.backToCard}</button>
      </section>
    </main>
  );
}
