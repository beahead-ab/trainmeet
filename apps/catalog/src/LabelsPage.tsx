// Skriv ut QR-etiketter (#56, CAT-184): the owner chooses the vehicles and the size, and prints an
// A4 sheet of QR labels with the litt and the number under each code. The sheet is the page's own
// print view (catalog.css, @media print). The logic is in labels.ts. The wagon and loco cards are
// made in a card app: Catalog gives it a file with the vehicle (CAT-185).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, qrAddress, tellurianHref, type Vehicle } from "./api";
import { Crumbs, Dialog, ErrorLine, isOwner, problemText, title, type Ctx, type T } from "./common";
import { chosenFromAddress, LABEL_SIZES, labelPlan, labelText, makeLabels, perSheet, printWhenReady, qrLabel, withChanged, type LabelSize } from "./labels";
import { PATHS } from "./routes";

/** The sheet as it is printed: the labels in the list's order. A vehicle that gets its label
 * when the sheet is printed shows where it will be. */
export function LabelSheet({ t, vehicles, size, mark = "" }: { t: T; vehicles: Vehicle[]; size: LabelSize; mark?: string }) {
  return (
    <section className={`cat-ark cat-ark-${size}`} aria-label={t("labelsSheet")}>
      {vehicles.length === 0 ? <p className="cat-under cat-ark-tomt">{t("labelsSheetEmpty")}</p> : null}
      {vehicles.map((vehicle) => {
        const tag = qrLabel(vehicle);
        return (
          <figure key={vehicle.id} className="cat-qretikett">
            {tag ? (
              <img src={qrAddress(tag.uid)} alt={t("qrAlt", { address: tag.address })} />
            ) : (
              <span className="cat-qretikett-ny" role="img" aria-label={t("labelsNew")}>
                {t("labelsNew")}
              </span>
            )}
            <figcaption>
              {labelText(vehicle) || title(t, vehicle)}
              {mark ? <span className="cat-agarmarke">{mark}</span> : null}
            </figcaption>
          </figure>
        );
      })}
    </section>
  );
}

export type LabelsViewProps = {
  ctx: Ctx;
  vehicles: Vehicle[] | null;
  chosen: Set<string>;
  size: LabelSize;
  renew: boolean;
  /** The owner's mark, from the settings: a row of its own on every label. */
  mark?: string;
  /** The vehicle whose file goes to the card app; the first chosen one until the owner says another. */
  card?: string | null;
  /** The list of vehicles is unfolded when the page opens without any chosen. */
  startOpen?: boolean;
  busy?: boolean;
  error?: string | null;
  onChoose?: (id: string, on: boolean) => void;
  onChooseAll?: (on: boolean) => void;
  onSize?: (size: LabelSize) => void;
  onRenew?: (renew: boolean) => void;
  onPrint?: () => void;
  onCard?: (id: string) => void;
};

/** The page as it looks, from its state. Rendered in the tests without fetching. */
export function LabelsView(props: LabelsViewProps) {
  const { ctx, vehicles, chosen, size, renew } = props;
  const { t } = ctx;
  const id = useId();
  const plan = labelPlan(vehicles ?? [], chosen, renew);
  const count = plan.print.length;
  const ready = (vehicles ?? []).filter((vehicle) => vehicle.status === "ready");
  const card = ready.find((vehicle) => vehicle.id === props.card) ?? plan.print[0] ?? ready[0] ?? null;
  return (
    <>
      <Crumbs ctx={ctx} items={[{ href: PATHS.vehicles, label: t("vehicles") }, { label: t("labelsCrumb") }]} />
      <p className="tm-overrubrik">{t("labelsEyebrow")}</p>
      <h1>{t("labelsTitle")}</h1>
      <p className="cat-ingress">{t("labelsIntro")}</p>
      <ErrorLine text={props.error ?? null} />
      <div className="cat-kortet cat-utskriftsval">
        <section className="tm-kort cat-avsnitt" aria-labelledby={`${id}-qr`}>
          <div className="cat-kortrubrik">
            <h2 id={`${id}-qr`}>{t("labelsQr")}</h2>
          </div>
          <p>{t("labelsQrIntro")}</p>
          {vehicles === null ? (
            <p className="cat-laddar">{t("loading")}</p>
          ) : vehicles.length === 0 ? (
            <p className="cat-tom-lista">{t("fleetNone")}</p>
          ) : (
            <details className="cat-vik" open={props.startOpen}>
              <summary>{t("labelsVehicles", { n: count, of: ready.length })}</summary>
              <div className="cat-knappar">
                <button type="button" className="tm-knapp" onClick={() => props.onChooseAll?.(true)}>
                  {t("labelsAll")}
                </button>
                <button type="button" className="tm-knapp" onClick={() => props.onChooseAll?.(false)}>
                  {t("labelsNone")}
                </button>
              </div>
              <ul className="cat-etikettval">
                {vehicles.map((vehicle) => {
                  const draft = vehicle.status !== "ready";
                  const has = qrLabel(vehicle) !== null;
                  return (
                    <li key={vehicle.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={chosen.has(vehicle.id) && !draft}
                          disabled={draft}
                          onChange={(event) => props.onChoose?.(vehicle.id, event.target.checked)}
                        />
                        <b>{title(t, vehicle)}</b>
                        <span className="cat-under">{draft ? t("labelsDraft") : has ? (renew ? t("labelsRenewed") : t("labelsHasLabel")) : t("labelsGetsLabel")}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          <fieldset className="cat-val-lista">
            <legend>{t("labelsSize")}</legend>
            {LABEL_SIZES.map((choice) => (
              <label key={choice}>
                <input type="radio" name={`${id}-storlek`} checked={size === choice} onChange={() => props.onSize?.(choice)} />
                {t(choice === "small" ? "labelsSmall" : "labelsLarge", { n: perSheet(choice) })}
              </label>
            ))}
          </fieldset>
          <div className="cat-arkram">
            <LabelSheet t={t} vehicles={plan.print} size={size} mark={props.mark} />
          </div>
          <label className="cat-val-rad">
            <input type="checkbox" checked={renew} onChange={(event) => props.onRenew?.(event.target.checked)} />
            {t("labelsRenew")}
          </label>
          {renew ? <p className="cat-hjalp">{t("labelsRenewHelp")}</p> : null}
          <div className="cat-skrivut">
            <button type="button" className="tm-knapp primar" disabled={count === 0 || props.busy} onClick={props.onPrint}>
              {props.busy ? t("labelsMaking") : count === 1 ? t("labelsPrintOne") : t("labelsPrint", { n: count })}
            </button>
            <span className="cat-under">{t("labelsFree")}</span>
          </div>
          {count === 0 && vehicles?.length ? <p className="cat-hjalp">{t("labelsChooseFirst")}</p> : null}
          {plan.make.length ? <p className="cat-hjalp">{t("labelsWillMake", { n: plan.make.length })}</p> : null}
        </section>

        <div className="cat-sidokolumn">
          <section className="tm-kort cat-avsnitt cat-kortappen" aria-labelledby={`${id}-kort`}>
            <h2 id={`${id}-kort`}>{t("cardsTitle")}</h2>
            <p>{t("cardsIntro")}</p>
            <ol className="cat-stegen">
              <li>
                <h3>{t("cardsChoose")}</h3>
                <label className="cat-dold" htmlFor={`${id}-kortfordon`}>
                  {t("cardsVehicle")}
                </label>
                <select id={`${id}-kortfordon`} value={card?.id ?? ""} disabled={!card} onChange={(event) => props.onCard?.(event.target.value)}>
                  {ready.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>
                      {title(t, vehicle)}
                    </option>
                  ))}
                </select>
              </li>
              <li>
                <h3>{t("cardsFile")}</h3>
                <p>{t("cardsFileText")}</p>
                {card ? (
                  <a className="tm-knapp" href={tellurianHref(card.id)} download>
                    {t("cardsDownload")}
                  </a>
                ) : null}
              </li>
              <li>
                <h3>{t("cardsOpen")}</h3>
                <p>{t("cardsOpenText")}</p>
              </li>
            </ol>
            <p className="cat-hjalp">{t("cardsOne")}</p>
          </section>
        </div>
      </div>
    </>
  );
}

export function LabelsPage({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(() => chosenFromAddress(window.location.search));
  const [size, setSize] = useState<LabelSize>("small");
  const [renew, setRenew] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [mark, setMark] = useState("");
  const [card, setCard] = useState<string | null>(null);
  const [startOpen] = useState(() => chosenFromAddress(window.location.search).size === 0);
  const owner = isOwner(ctx);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!owner) return;
    api.vehicles().then((list) => setVehicles(list.vehicles), (failure) => setError(problemText(t, failure)));
    // Without the settings the labels are printed all the same, without the mark.
    api.settings().then((settings) => setMark(settings.label_mark ?? ""), () => undefined);
  }, [owner, t]);

  useEffect(() => {
    // The labels are made and on the sheet: print when their codes have come.
    if (round > 0) void printWhenReady(page.current?.querySelector(".cat-ark") ?? null);
  }, [round]);

  const print = useCallback(
    async (confirmed: boolean) => {
      if (!vehicles) return;
      const plan = labelPlan(vehicles, chosen, renew);
      if (plan.replace.length && !confirmed) {
        setAsking(true);
        return;
      }
      setBusy(true);
      setError(null);
      const done = await makeLabels(plan);
      setVehicles((now) => (now ? withChanged(now, done.made) : now));
      setBusy(false);
      if (done.error) {
        setError(problemText(t, done.error));
        return;
      }
      // Printed once; replacing again needs a new yes.
      setRenew(false);
      setRound((n) => n + 1);
    },
    [vehicles, chosen, renew, t],
  );

  if (!owner)
    return (
      <>
        <Crumbs ctx={ctx} items={[{ href: PATHS.vehicles, label: t("vehicles") }, { label: t("labelsCrumb") }]} />
        <h1>{t("labelsTitle")}</h1>
        <section className="tm-kort cat-tomt">
          <p className="cat-tomt-rubrik">{t("labelsOwnerOnly")}</p>
        </section>
      </>
    );

  const replacing = vehicles ? labelPlan(vehicles, chosen, renew).replace.length : 0;
  return (
    <div ref={page} className="cat-etikettsida">
      <LabelsView
        ctx={ctx}
        vehicles={vehicles}
        chosen={chosen}
        size={size}
        renew={renew}
        mark={mark}
        card={card}
        startOpen={startOpen}
        busy={busy}
        error={error}
        onChoose={(vehicle, on) =>
          setChosen((before) => {
            const next = new Set(before);
            if (on) next.add(vehicle);
            else next.delete(vehicle);
            return next;
          })
        }
        onChooseAll={(on) => setChosen(on ? new Set((vehicles ?? []).filter((v) => v.status === "ready").map((v) => v.id)) : new Set())}
        onSize={setSize}
        onRenew={setRenew}
        onPrint={() => void print(false)}
        onCard={setCard}
      />
      <Dialog open={asking} title={t("labelsReplaceTitle")} onClose={() => setAsking(false)}>
        <p>{t("labelsReplaceText", { n: replacing })}</p>
        <div className="cat-dialogknappar">
          <button type="button" className="tm-knapp" onClick={() => setAsking(false)}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="tm-knapp primar"
            onClick={() => {
              setAsking(false);
              void print(true);
            }}
          >
            {t("labelsReplaceYes")}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
