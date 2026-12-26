// Fordonskortet: the core fields, the EVN, where it is, the history, and removing it
// (CAT-53, CAT-57–CAT-60, CAT-68, CAT-72, CAT-76, CAT-77), and the old fields from TrainCatalog
// (CAT-205).
import { linkClick } from "@trainmeet/design";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, qrAddress, tellurianHref, type PendingState, type Vehicle, type VehicleEvent, type VehicleTag } from "./api";
import { Crumbs, dateText, Dialog, ErrorLine, isOwner, kindText, mayEdit, noInFleet, problemText, StatePill, subtitle, timeText, title, whenText, type Ctx, type T } from "./common";
import { vehicleName } from "./names";
import { nfcSupported, writeAddress } from "./nfc";
import { PicturesSection } from "./Pictures";
import { TransferPanel } from "./Transfer";
import { PrototypeSection } from "./PrototypeBlock";
import { editPath, labelsPath, lendPath, PATHS } from "./routes";
import { MoveDialog } from "./VehiclesPage";

/** A field and its value. What is not filled in says so at the side, never as the value. */
function Row({ label, value, extra, mono, missing }: { label: string; value: string; extra?: ReactNode; mono?: boolean; missing?: string }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className={mono ? "tm-mono" : undefined}>{value}</td>
      <td className="cat-extra">{missing ? <span className="cat-under">{missing}</span> : extra}</td>
    </tr>
  );
}

export type EvnNote = "none" | "ok" | "wrong";

export function evnLine(t: T, vehicle: Vehicle): { value: string; note: string; kind: EvnNote } {
  const evn = vehicle.evn;
  if (!evn) return { value: "", note: t("evnNone"), kind: "none" };
  if (!evn.valid) return { value: evn.text, note: t("evnWrong", { check: evn.check }), kind: "wrong" };
  return { value: evn.text, note: evn.given === null ? t("evnComputed") : t("evnOk"), kind: "ok" };
}

const EVN_CLASS: Record<EvnNote, string> = { none: "cat-under", ok: "cat-ok", wrong: "cat-varning" };

export function eventText(t: T, event: VehicleEvent): string {
  return [stateEventText(t, event), event.meet_name].filter(Boolean).join(" · ");
}

/** The state and the place; the meet's name follows when the trip moved it (CAT-182). */
function stateEventText(t: T, event: VehicleEvent): string {
  if (event.state === "lent") return t("eventLent", { name: event.lent_to ?? "" });
  if (event.state === "home") return event.place_name ? t("eventHomeAt", { place: event.place_name }) : t("eventHome");
  return t(`state_${event.state}`);
}

/** The old fields' values from TrainCatalog, read-only, with the old labels (CAT-205). Only a
 * vehicle that came in the move has them. */
export function LegacySection({ t, vehicle }: { t: T; vehicle: Vehicle }) {
  const entries = Object.entries(vehicle.legacy ?? {});
  if (entries.length === 0) return null;
  return (
    <section className="tm-kort" aria-labelledby="gamla-rubrik">
      <h2 id="gamla-rubrik">{t("legacyTitle")}</h2>
      <p className="cat-under">{t("legacyHelp")}</p>
      <table className="cat-falttabell">
        <tbody>
          {entries.map(([label, value]) => (
            <Row key={label} label={label} value={value} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The tags on the card: kind, name, address and when linked, with Ersätt and Koppla bort (CAT-97). */
export function TagSection({
  ctx,
  vehicle,
  pending,
  onWait,
  onStopWaiting,
  onUnlink,
  onNewLabel,
}: {
  ctx: Ctx;
  vehicle: Vehicle;
  pending: PendingState["pending"];
  onWait?: (replace: VehicleTag | null) => void;
  onStopWaiting?: () => void;
  onUnlink?: (tag: VehicleTag) => void;
  onNewLabel?: (replace: VehicleTag | null) => void;
}) {
  const { t, language } = ctx;
  const tags = vehicle.tags ?? [];
  const nfc = tags.find((tag) => tag.kind !== "qr") ?? null;
  const qr = tags.find((tag) => tag.kind === "qr") ?? null;
  const waiting = pending?.vehicle_id === vehicle.id;
  const ready = vehicle.status === "ready";
  return (
    <section className="tm-kort cat-taggen" aria-labelledby="taggen-rubrik">
      <h2 id="taggen-rubrik">{t("tagSection")}</h2>
      {tags.length === 0 ? <p className="cat-under">{t("noTag")}</p> : null}
      {tags.map((tag) => (
        <div key={tag.assignment} className="cat-tagg">
          <span className={`cat-pill cat-pill-tagg-${tag.kind}`}>{t(`tagKind_${tag.kind}`)}</span>
          <p>
            <b>{tag.name}</b> <span className="cat-under">{t("linkedAt", { date: dateText(language, tag.linked_at) })}</span>
          </p>
          <p className="tm-mono cat-adress">{tag.address.replace(/^https:\/\//, "")}</p>
          {tag.kind === "qr" ? (
            <details className="cat-vik">
              <summary>{t("showQr")}</summary>
              <img className="cat-qr" src={qrAddress(tag.uid)} alt={t("qrAlt", { address: tag.address })} width={132} height={132} />
            </details>
          ) : null}
          <div className="cat-knappar">
            {tag.kind === "qr" ? (
              <button type="button" className="tm-knapp" onClick={() => onNewLabel?.(tag)}>
                {t("replaceLabel")}
              </button>
            ) : (
              <button type="button" className="tm-knapp" onClick={() => onWait?.(tag)}>
                {t("replaceTag")}
              </button>
            )}
            <button type="button" className="tm-knapp" onClick={() => onUnlink?.(tag)}>
              {t("unlinkTag")}
            </button>
          </div>
        </div>
      ))}
      {waiting ? (
        <div className="cat-vantar" role="status">
          <p>{t("waitingFor", { name: title(t, vehicle) })}</p>
          <button type="button" className="tm-knapp" onClick={onStopWaiting}>
            {t("stopWaiting")}
          </button>
        </div>
      ) : null}
      {!ready ? (
        <p className="cat-under">{t("draftNoTag")}</p>
      ) : (
        <div className="cat-knappar">
          {!nfc && !waiting ? (
            <button type="button" className="tm-knapp primar" onClick={() => onWait?.(null)}>
              {t("linkTag")}
            </button>
          ) : null}
          {!qr ? (
            <button type="button" className="tm-knapp" onClick={() => onNewLabel?.(null)}>
              {t("newLabel")}
            </button>
          ) : (
            <a className="tm-knapp" href={labelsPath([vehicle.id])} onClick={linkClick(ctx.navigate, labelsPath([vehicle.id]))}>
              {t("labelsPrintThis")}
            </a>
          )}
          {/* A file for the card app, with the EVN split (CAT-185): the owner's. */}
          <a className="tm-knapp" href={tellurianHref(vehicle.id)} download>
            {t("tellurianExport")}
          </a>
        </div>
      )}
    </section>
  );
}

/** Android writes the address on the tag when it is linked, so an iPhone can tap it too (CAT-118). */
export function WritePanel({ t, address, state, onWrite }: { t: T; address: string; state: "ready" | "done" | "failed"; onWrite?: () => void }) {
  return (
    <section className="tm-kort cat-avsnitt cat-skriv" aria-labelledby="skriv-rubrik" aria-live="polite">
      <h2 id="skriv-rubrik">{t("writeTitle")}</h2>
      {state === "done" ? (
        <p role="status">{t("writeDone")}</p>
      ) : (
        <>
          <p>{t("writeIntro")}</p>
          <p className="tm-mono cat-adress">{address.replace(/^https:\/\//, "")}</p>
          <button type="button" className="tm-knapp primar" onClick={onWrite}>
            {t("writeButton")}
          </button>
          {state === "failed" ? <p className="cat-fel">{t("writeFailed")}</p> : null}
        </>
      )}
    </section>
  );
}

/** Någon sa till: where others saw the vehicle, without who said it (CAT-113). */
export function Notices({ ctx, vehicle, onClear }: { ctx: Ctx; vehicle: Vehicle; onClear?: (id: string) => void }) {
  const { t, language } = ctx;
  const notices = vehicle.notices ?? [];
  if (notices.length === 0) return null;
  return (
    <section className="tm-kort cat-avsnitt cat-besked" aria-labelledby="besked-rubrik">
      <h2 id="besked-rubrik">{t("noticesTitle")}</h2>
      <ul className="cat-handelser">
        {notices.map((notice) => (
          <li key={notice.id}>
            <span>
              «{notice.text}» <time className="cat-under" dateTime={notice.at}>{timeText(language, notice.at)}</time>
            </span>
            <button type="button" className="tm-knapp" aria-label={`${t("noticeRemove")}: ${notice.text}`} onClick={() => onClear?.(notice.id)}>
              {t("removeYes")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** DCC, only for what has a decoder (CAT-66): the address as on the hand controller, and what each
 * function does. */
export function DccSection({ t, vehicle }: { t: T; vehicle: Vehicle }) {
  if (vehicle.kind !== "locomotive" && vehicle.kind !== "multiple_unit") return null;
  const functions = vehicle.functions ?? [];
  return (
    <section className="tm-kort cat-dcckort" aria-labelledby="dcc-rubrik">
      <div className="cat-kortrubrik">
        <h2 id="dcc-rubrik">{t("dccTitle")}</h2>
        <span className="cat-under cat-dccvem">{t("dccOnly")}</span>
      </div>
      {vehicle.dcc_address ? (
        <p>
          <strong className="tm-mono cat-dccadress">{vehicle.dcc_address}</strong> <span className="cat-under">{t("fDcc")}</span>
        </p>
      ) : (
        <p className="cat-under">{t("dccMissing")}</p>
      )}
      {functions.length > 0 ? (
        <ul className="cat-dccfunktioner" aria-label={t("fFunctions")}>
          {functions.map((f) => (
            <li key={f.number}>
              <b className="tm-mono">F{f.number}</b> {f.name}
            </li>
          ))}
        </ul>
      ) : (
        <p className="cat-under">{t("dccNoFunctions")}</p>
      )}
    </section>
  );
}

/** Where the vehicle is, first on the phone and at the top of the side column (CAT-72): the meet
 * and the place there, the borrower, or the place at home. */
export function WhereSection({ ctx, vehicle, now, onMove, onGiveBack }: { ctx: Ctx; vehicle: Vehicle; now?: Date; onMove?: () => void; onGiveBack?: () => void }) {
  const { t, language, navigate } = ctx;
  const { state, trip, lending } = vehicle;
  const away = state === "at_meet" || state === "packed";
  const heading =
    state === "home"
      ? vehicle.place_name
        ? t("homeAt", { place: vehicle.place_name })
        : t("homeNoPlace")
      : state === "lent" && lending
        ? lending.to
        : trip
          ? [trip.name, trip.spot].filter(Boolean).join(" · ")
          : t(`state_${state}`);
  const when = trip ? whenText(t, language, trip.at, now) : "";
  const said = [
    state === "lent" && lending ? t("lentTo", { name: lending.to, date: dateText(language, lending.since) }) : null,
    state === "lent" && lending?.until ? t("lentUntil", { date: dateText(language, lending.until) }) : null,
    away && trip ? (state === "packed" ? t("packedAt", { when }) : t("tickedInAt", { how: t(trip.tapped ? "tappedIn" : "pressedIn"), when })) : null,
    state !== "home" && vehicle.place_name ? t("livesIn", { place: vehicle.place_name }) : null,
  ].filter(Boolean);
  return (
    <section className={`tm-kort cat-laget cat-laget-${state}`} aria-labelledby="laget-rubrik">
      <StatePill t={t} state={state} />
      <h2 id="laget-rubrik">{heading}</h2>
      {said.length > 0 ? <p>{said.join(" ")}</p> : null}
      {isOwner(ctx) ? (
        <div className="cat-knappar">
          <button type="button" className="tm-knapp cat-bara-dator" onClick={onMove}>
            {t("move")}
          </button>
          {state === "lent" ? (
            <button type="button" className="tm-knapp" onClick={onGiveBack}>
              {t("giveBack")}
            </button>
          ) : state === "home" && vehicle.status === "ready" ? (
            <a className="tm-knapp" href={lendPath(vehicle.id)} onClick={linkClick(navigate, lendPath(vehicle.id))}>
              {t("lend")}
            </a>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export type CardViewProps = {
  ctx: Ctx;
  vehicle: Vehicle;
  events: VehicleEvent[];
  error: string | null;
  /** The time the texts are read against, for the tests. */
  now?: Date;
  pending?: PendingState["pending"];
  onMove?: () => void;
  onGiveBack?: () => void;
  onRemove?: () => void;
  onWait?: (replace: VehicleTag | null) => void;
  onStopWaiting?: () => void;
  onUnlink?: (tag: VehicleTag) => void;
  onNewLabel?: (replace: VehicleTag | null) => void;
  onClearNotice?: (id: string) => void;
  writing?: { address: string; state: "ready" | "done" | "failed" } | null;
  onWrite?: () => void;
  /** Bilderna, above the card: PicturesSection, or PicturesView in the tests (CAT-05). */
  pictures?: ReactNode;
  /** Förebilden, below the card: the type data as a block of their own (#53, CAT-160). */
  prototype?: ReactNode;
  /** Överlåtelse, for the owner (CAT-216). */
  transfer?: ReactNode;
};

export function CardView(props: CardViewProps) {
  const { ctx, vehicle, events, error, onMove, onGiveBack, onRemove } = props;
  const { t, language, navigate } = ctx;
  const name = title(t, vehicle);
  const evn = evnLine(t, vehicle);
  const model = [vehicle.maker, vehicle.article_number].filter(Boolean).join(" · ");
  const engine = vehicle.kind === "locomotive" || vehicle.kind === "multiple_unit";
  // The name is enough when the whole number stands in the EVN row; otherwise as it is painted.
  const painted = `${vehicle.litt ?? ""} ${vehicle.number ?? ""}`.trim();
  const whole = vehicle.evn?.valid && vehicle.evn.given !== null;
  const missing = (value: string | null | undefined) => (value ? undefined : t("notFilled"));
  const change = mayEdit(ctx) ? (
    <a className="tm-knapp" href={editPath(vehicle.id)} onClick={linkClick(navigate, editPath(vehicle.id))}>
      {t("edit")}
    </a>
  ) : null;
  return (
    <>
      <Crumbs ctx={ctx} items={[{ href: PATHS.vehicles, label: t("vehicles") }, { label: name }]} />
      <p className="tm-overrubrik">{[t("cardEyebrow"), engine ? kindText(t, vehicle.kind) : null].filter(Boolean).join(" · ")}</p>
      <h1>
        {name} {vehicle.status === "draft" ? <span className="cat-pill">{t("draft")}</span> : null}
      </h1>
      <p className="cat-ingress">{subtitle(t, vehicle)}</p>
      <ErrorLine text={error} />
      {props.writing ? <WritePanel t={t} address={props.writing.address} state={props.writing.state} onWrite={props.onWrite} /> : null}
      <div className="cat-kortet">
        <div className="cat-huvudkolumn">
          {props.pictures}
          <section className="tm-kort cat-falten" aria-labelledby="kortet-rubrik">
            <div className="cat-kortrubrik">
              <h2 id="kortet-rubrik">{t("card")}</h2>
              <div className="cat-bara-dator">{change}</div>
            </div>
            <table className="cat-falttabell">
              <tbody>
                <Row label={t("fKind")} value={kindText(t, vehicle.kind)} missing={missing(vehicle.kind)} />
                <Row label={t("fLittNumber")} value={whole ? vehicleName(vehicle) : painted} missing={missing(painted)} />
                <Row
                  label={t("fEvn")}
                  value={evn.value}
                  mono
                  extra={
                    <span className={EVN_CLASS[evn.kind]}>
                      {evn.kind === "ok" ? "✓ " : ""}
                      {evn.note}
                    </span>
                  }
                />
                <Row label={t("fOperator")} value={vehicle.operator ?? ""} missing={missing(vehicle.operator)} />
                <Row label={t("fEpoch")} value={vehicle.epoch ?? ""} missing={missing(vehicle.epoch)} />
                <Row label={t("fScale")} value={vehicle.scale ?? ""} missing={missing(vehicle.scale)} />
                <Row label={t("fModel")} value={model || t("fModelWhat")} missing={missing(model)} />
                <Row label={t("fNote")} value={vehicle.note ?? ""} missing={missing(vehicle.note)} />
              </tbody>
            </table>
          </section>
          <LegacySection t={t} vehicle={vehicle} />
        </div>

        <div className="cat-sidokolumn">
          <Notices ctx={ctx} vehicle={vehicle} onClear={props.onClearNotice} />
          <WhereSection ctx={ctx} vehicle={vehicle} now={props.now} onMove={onMove} onGiveBack={onGiveBack} />
          <DccSection t={t} vehicle={vehicle} />
          {props.prototype}

          {isOwner(ctx) ? (
            <>
              <TagSection
                ctx={ctx}
                vehicle={vehicle}
                pending={props.pending ?? null}
                onWait={props.onWait}
                onStopWaiting={props.onStopWaiting}
                onUnlink={props.onUnlink}
                onNewLabel={props.onNewLabel}
              />

              <section className="tm-kort" aria-labelledby="handelser-rubrik">
                <h2 id="handelser-rubrik">{t("history")}</h2>
                {events.length === 0 ? (
                  <p className="cat-under">{t("historyEmpty")}</p>
                ) : (
                  <ol className="cat-handelser">
                    {events.map((event, index) => (
                      <li key={index}>
                        <span>{eventText(t, event)}</span>
                        <time className="cat-under" dateTime={event.at}>
                          {timeText(language, event.at)}
                        </time>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {props.transfer}
              <button type="button" className="tm-knapp cat-fara" onClick={onRemove}>
                {t("remove")}
              </button>
            </>
          ) : vehicle.tagged ? (
            <section className="tm-kort">
              <h2>{t("tagTitle")}</h2>
              <p className="cat-under">{t("hasTag")}</p>
            </section>
          ) : null}
        </div>
      </div>
      {mayEdit(ctx) ? (
        // On the phone the two things one does with the card in the other hand.
        <div className="cat-bottenknappar">
          {isOwner(ctx) ? (
            <button type="button" className="tm-knapp primar" onClick={onMove}>
              {t("move")}
            </button>
          ) : null}
          {change}
        </div>
      ) : null}
    </>
  );
}

export function VehicleCardPage({ ctx, id }: { ctx: Ctx; id: string }) {
  const { t } = ctx;
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [events, setEvents] = useState<VehicleEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState<PendingState["pending"]>(null);
  const [unlinking, setUnlinking] = useState<VehicleTag | null>(null);
  // ?skriv=<uid>: just linked on Android, so offer to write the address on the tag (CAT-118).
  const [writeUid] = useState(() => (nfcSupported() ? new URLSearchParams(window.location.search).get("skriv") : null));
  const [written, setWritten] = useState<"ready" | "done" | "failed">("ready");

  const load = () => {
    api.vehicle(id).then(setVehicle, (failure) => {
      setError(problemText(t, failure));
      noInFleet(ctx, failure);
    });
    if (isOwner(ctx)) api.events(id).then(setEvents, () => setEvents([]));
    api.pending().then((state) => setPending(state.pending), () => setPending(null));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads only id
  useEffect(load, [id]);

  if (!vehicle) return error ? <ErrorLine text={error} /> : <p className="cat-laddar">{t("loading")}</p>;
  const act = async (work: () => Promise<unknown>) => {
    try {
      setError(null);
      await work();
    } catch (failure) {
      setError(problemText(t, failure));
      noInFleet(ctx, failure);
      if (failure instanceof ApiError && (failure.code === "changed" || failure.code === "tag_changed")) load();
      return;
    }
    load();
  };
  return (
    <>
      <CardView
        ctx={ctx}
        vehicle={vehicle}
        events={events}
        error={error}
        onMove={() => setMoving(true)}
        onGiveBack={() => act(() => api.giveBack(vehicle.id, vehicle.version))}
        onRemove={() => setRemoving(true)}
        pending={pending}
        onWait={(replace) => act(() => api.waitForTag(vehicle.id, replace?.assignment ?? null))}
        onStopWaiting={() => act(() => api.stopWaiting())}
        onUnlink={setUnlinking}
        onNewLabel={(replace) => act(() => api.newLabel(vehicle.id, replace?.assignment ?? null))}
        onClearNotice={(notice) => act(() => api.clearNotice(vehicle.id, notice))}
        pictures={<PicturesSection ctx={ctx} vehicle={vehicle} />}
        prototype={<PrototypeSection ctx={ctx} vehicle={vehicle} onChanged={setVehicle} />}
        transfer={isOwner(ctx) ? <TransferPanel ctx={ctx} vehicle={vehicle} onChanged={load} /> : null}
        writing={(() => {
          const tag = writeUid ? (vehicle.tags ?? []).find((each) => each.uid === writeUid.toLowerCase().replace(/[:-]/g, "")) : undefined;
          return tag ? { address: tag.address, state: written } : null;
        })()}
        onWrite={async () => {
          const tag = (vehicle.tags ?? []).find((each) => each.uid === (writeUid ?? "").toLowerCase().replace(/[:-]/g, ""));
          if (!tag) return;
          try {
            await writeAddress(tag.address);
            setWritten("done");
          } catch {
            setWritten("failed");
          }
        }}
      />
      <Dialog open={unlinking !== null} title={t("unlinkTag")} onClose={() => setUnlinking(null)}>
        <p>{unlinking ? t("unlinkConfirm", { tag: unlinking.name, name: title(t, vehicle) }) : ""}</p>
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={() => setUnlinking(null)}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="tm-knapp primar"
            onClick={async () => {
              const tag = unlinking;
              setUnlinking(null);
              if (tag) await act(() => api.unlink(vehicle.id, tag.assignment));
            }}
          >
            {t("unlinkTag")}
          </button>
        </div>
      </Dialog>
      <MoveDialog
        ctx={ctx}
        open={moving}
        onClose={() => setMoving(false)}
        onMove={async (place) => {
          setMoving(false);
          await act(() => api.move([vehicle.id], place));
        }}
      />
      <Dialog open={removing} title={t("remove")} onClose={() => setRemoving(false)}>
        <p>{t("removeConfirm", { name: title(t, vehicle) })}</p>
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={() => setRemoving(false)}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="tm-knapp cat-fara"
            onClick={async () => {
              setRemoving(false);
              try {
                await api.removeVehicle(vehicle.id, vehicle.version);
                ctx.navigate?.(PATHS.vehicles);
              } catch (failure) {
                setError(problemText(t, failure));
              }
            }}
          >
            {t("removeYes")}
          </button>
        </div>
      </Dialog>
    </>
  );
}
