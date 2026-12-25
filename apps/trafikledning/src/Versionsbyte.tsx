import { useState } from "react";
import { planChangeText } from "@trainmeet/design";
import { leaderSilent, publicationOf, weekdayLabels } from "@trainmeet/hubben";
import type { Now, PlanVersion, SwitchPreview, SwitchVersion, TakeOver } from "./api";
import { changeText, type ChangeNow, type Package } from "./changes";
import { t } from "./i18n";
import { Chip, Chips } from "./ui";

// Versionsbyte under träffen (TRAFIK-03, DRIFT-29, H4, H38, H66): Trafikledningen chooses when
// Drift goes over to a new version. The clock, where the trains stand and the open clearances
// go with it; each driftändring is kept unless let go, and one the planner took into the new
// version falls away. A train the version changes that is out makes the switch wait, unless
// it is forced through. And the lock (DRIFT-47): what was begun and never done.

const LOCKED: Record<string, string> = { get version() { return t("ett versionsbyte"); }, get jump() { return t("ett tidshopp"); }, get undo() { return t("Ångra"); }, get day() { return t("ett dygnsskifte"); } };

/** F5. Keep the comparison available after reloading Nu, including retained local changes. */
export function Rattelser({ now }: { now: Now }) {
  const rows = now.corrections ?? [];
  if (!rows.length) return null;
  return (
    <details className="kort rattelser" id="plan-corrections" key={now.version}>
      <summary>{t("Version {version} togs direkt · {v}", { version: now.version, v: rows.length === 1 ? t("ett rättat tågbesök") : t("{rows} rättade tågbesök", { rows: rows.length }) })}</summary>
      <p className="liten">{t("Ändringar i planen. Kvarvarande driftändringar gäller fortfarande.")}</p>
      <ul className="lista">
        {rows.map(row => (
          <li key={row.call}>
            <div className="vem">
              <b>{t("Tåg {train_number} · {place_name}", { train_number: row.train_number, place_name: row.place_name })}</b>
              <span>{planChangeText(row.before, row.after)}</span>
              <span className="liten">{weekdayLabels().filter(([key]) => row.days.includes(key)).map(([, day]) => day).join(", ")}</span>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Drift started locked: said, with Lås upp. */
export function Spärrad({ now, onUnlock, stale }: { now: Now; onUnlock?: () => void; stale?: boolean | undefined }) {
  if (!now.locked) return null;
  return (
    <section id="locked" className="kort varning" role="alert" aria-labelledby="locked-title">
      <h2 id="locked-title">{t("Drift är spärrad")}</h2>
      <p>{t("{v} påbörjades och blev aldrig klart.", { v: LOCKED[now.locked] ?? now.locked }).replace(/^./, (c) => c.toUpperCase())}</p>
      <p className="liten">{stale ? t("Vänta på kontakt med Hubben innan du låser upp.") : t("Kontrollera tågen och klareringarna nedan innan du låser upp. Du kan göra ett tidshopp efteråt om det behövs.")}</p>
      {!stale && <button id="unlock" type="button" className="primar" onClick={onUnlock}>
        {t("Lås upp")}
      </button>}
    </section>
  );
}

export type SwitchProps = {
  now: Now;
  pkg: Package | null;
  versions: PlanVersion[] | null;
  preview: SwitchPreview | null;
  onPreview?: (version: number | null, drop?: string[]) => void;
  onSwitch?: (request: SwitchVersion) => void;
  onForce?: () => void;
  onCallOff?: () => void;
};

/** The versions after the one that runs, newest last. One withdrawn is no version to switch to
 * (PLAN-18). */
export const newer = (versions: PlanVersion[] | null, running: number) => (versions ?? []).filter((v) => v.number > running && !v.withdrawn);

/** The version that runs is withdrawn in Planering: the meet goes on, with a warning (H68). */
export function Tillbakadragen({ now }: { now: Now }) {
  if (!now.withdrawn && !now.withdrawn_switch && !now.incompatible_switch) return null;
  return (
    <>
      {now.incompatible_switch && (
        <section id="incompatible-switch" className="kort varning" role="status" aria-labelledby="incompatible-title">
          <h2 id="incompatible-title">{t("Bytet till version {incompatible_switch} avbröts", { incompatible_switch: now.incompatible_switch })}</h2>
          <p>{t("En driftändring kunde inte följa med. Träffen fortsätter på version {version}. Granska bytet på nytt.", { version: now.version })}</p>
        </section>
      )}
      {now.withdrawn_switch && (
        <section id="withdrawn-switch" className="kort varning" role="status" aria-labelledby="withdrawn-switch-title">
          <h2 id="withdrawn-switch-title">{t("Bytet till version {withdrawn_switch} avbröts", { withdrawn_switch: now.withdrawn_switch })}</h2>
          <p>{t("Planeringen drog tillbaka versionen medan bytet väntade. Träffen fortsätter på version {version}.", { version: now.version })}</p>
        </section>
      )}
      {now.withdrawn && (
        <section id="withdrawn" className="kort varning" role="status" aria-labelledby="withdrawn-title">
          <h2 id="withdrawn-title">{t("Version {version} är tillbakadragen", { version: now.version })}</h2>
          <p>{t("Planeringen har dragit tillbaka versionen som körs. Träffen fortsätter på den, men den kan inte startas igen. Byt till en nyare version när det passar.")}</p>
        </section>
      )}
    </>
  );
}

/** Molnhubben följer Pi:n live (SYNK-04, SYNK-14): another hub leads the meet; this one shows
 * the same and decides nothing. How long since the leader was heard says if it is still there. */
type FollowProps = { now: Now; admin?: boolean; stale?: boolean; onTakeOver?: (choice: TakeOver) => void };

export function Följer({ now, admin, stale, onTakeOver }: FollowProps) {
  if (!now.leader) return null;
  const { hub_name: name, silent } = now.leader;
  const quiet = leaderSilent(now);
  const heard = silent < 5 ? t("Hörd nyss") : silent < 120 ? t("Hörd för {silent} s sedan", { silent }) : t("Hörd för {v} min sedan", { v: Math.round(silent / 60) });
  return (
    <section id="leader" className={"kort" + (quiet || stale ? " varning" : "")} role="status" aria-labelledby="leader-title">
      <h2 id="leader-title">{stale ? t("Senast kända läge") : quiet ? t("Kontakt saknas med {name}", { name }) : t("Följer {name} live", { name })}</h2>
      {stale ? <p>{t("{name} ledde träffen när sidan senast hade kontakt med Hubben.", { name })}</p> : (
        <p>{quiet ? t("Här visas det senast mottagna läget.") : t("{name} leder träffen, och den här hubben visar samma läge. Klockan, klareringarna och ändringarna sköts där.", { name })} {heard}.</p>
      )}
      {admin && quiet && !stale && (
        <TakeOverForm key={now.leader.heard} meet={now.name} leader={now.leader} onTakeOver={onTakeOver} />
      )}
    </section>
  );
}

// A new contact invalidates the name, even if Nu missed the interval between two outages.
function TakeOverForm({ meet, leader, onTakeOver }: {
  meet: string; leader: NonNullable<Now["leader"]>; onTakeOver?: FollowProps["onTakeOver"];
}) {
  const [typed, setTyped] = useState("");
  return (
    <div id="take-over">
      <p className="liten">{t("Kontrollera att {hub_name} inte längre leder trafiken innan du tar över. Klockan stannar där {hub_name} senast var. Du startar den igen. När {hub_name} kommer tillbaka följer den molnet. Det den gjorde under avbrottet läggs åt sidan.", { hub_name: leader.hub_name })}</p>
      <div className="rad">
        <label htmlFor="take-over-name" className="liten">{t("Skriv träffens namn")}</label>
        <input id="take-over-name" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" placeholder={meet} />
        <button id="take-over-button" type="button" className="fara" disabled={typed.trim().toLowerCase() !== meet.toLowerCase()}
          onClick={() => onTakeOver?.({ confirm: typed, heard: leader.heard })}>
          {t("Ta över i molnet")}
        </button>
      </div>
    </div>
  );
}

export const sameSelection = (checked: string[], selected: string[]) =>
  checked.length === selected.length && checked.every((id, i) => selected[i] === id);

/** Plain text from the planner. Only the current meet's authorized version list carries it. */
export function VersionNote({ version }: { version?: PlanVersion }) {
  const info = publicationOf(version);
  return info?.change_note ? (
    <div className="versionsnotis">
      <p className="versionsmeddelande">{info.change_note}</p>
      <p className="liten">{info.author} · {info.hub_name}</p>
    </div>
  ) : null;
}

export function Versionsbyte({ now, pkg, versions, preview, onPreview, onSwitch, onForce, onCallOff }: SwitchProps) {
  const [drop, setDrop] = useState<string[]>([]);
  // A follower can show the planner's note, never the switch actions.
  if (now.leader || now.locked) return null;
  const waiting = now.switch;
  const next = newer(versions, now.version ?? 1).at(-1);
  if (now.meet_id === "provbanan" && !waiting) return null;
  if (waiting && versions?.some((v) => v.number === waiting.version && v.withdrawn)) {
    return (
      <section id="switch" className="kort varning" aria-labelledby="switch-title">
        <h2 id="switch-title">{t("Version {version} är tillbakadragen", { version: waiting.version })}</h2>
        <p>{t("Bytet kan inte genomföras. Träffen fortsätter på nuvarande version.")}</p>
        <button id="switch-call-off" type="button" onClick={onCallOff}>{t("Avbryt bytet")}</button>
      </section>
    );
  }
  if (waiting) {
    return (
      <section id="switch" className="kort" aria-labelledby="switch-title">
        <h2 id="switch-title">{t("Byte till version {version} väntar", { version: waiting.version })}</h2>
        <VersionNote version={versions?.find(v => v.number === waiting.version)} />
        <p className="pamin">{t("Tåg {v} är ute och får ändringar i version {version}. Bytet görs när de är framme.", { v: (waiting.waits_for ?? []).join(", "), version: waiting.version })}</p>
        <div className="rad">
          <button id="switch-force" type="button" className="fara" onClick={onForce}>
            {t("Tvinga igenom")}
          </button>
          <button id="switch-call-off" type="button" onClick={onCallOff}>
            {t("Avbryt bytet")}
          </button>
        </div>
        <p className="liten">{t("Tvingar du igenom ställs tågen enligt den nya versionen direkt, fast de är ute.")}</p>
      </section>
    );
  }
  if (!next) return null;
  const open = preview?.version === next.number && preview.revision === now.switch_revision;
  const changes = ((now.changes ?? []) as ChangeNow[]).filter((change) => change.status !== "dropped");
  const included = new Set((preview?.changes ?? []).filter((c) => c.included).map((c) => c.change_id));
  const waits = preview?.waits_for ?? [];
  const checking = preview?.drop !== undefined && !sameSelection(preview.drop, drop);
  const problems = checking ? {} : (preview?.cannot_keep ?? {});
  const blocked = Object.keys(problems).length > 0;
  const choose = (id: string, release: boolean) => {
    if (drop.includes(id) === release) return;
    const chosen = release ? [...drop, id] : drop.filter((item) => item !== id);
    setDrop(chosen);
    // Older hubs do not recheck choices on preview.
    if (preview?.drop !== undefined) onPreview?.(next.number, chosen);
  };
  const send = (force: boolean) => {
    if (open && !checking && !blocked) onSwitch?.({ version: next.number, revision: preview.revision, waits_for: waits, drop, force });
  };
  return (
    <section id="switch" className="kort" aria-labelledby="switch-title">
      <div className="rad mellan">
        <h2 id="switch-title">{t("Version {number} finns", { number: next.number })}</h2>
        {!open && (
          <button id="switch-open" type="button" className="primar" onClick={() => (setDrop([]), onPreview?.(next.number))}>
            {t("Byt till version {number}", { number: next.number })}
          </button>
        )}
      </div>
      <VersionNote version={next} />
      <p className="liten">{t("Träffen kör version {version}. Klockan, tågens lägen och de öppna klareringarna följer med vid bytet.", { version: now.version })}</p>
      {open && (
        <>
          <h3>{t("Driftändringarna vid bytet")}</h3>
          <ul id="switch-changes" className="lista">
            {changes.length ? (
              changes.map((change) => (
                <li key={change.change_id}>
                  <div className="vem">
                    <b>{changeText(change.change, pkg, change)}</b>
                    {problems[change.change_id] ? (
                      <strong>{t("Går inte att behålla.")} {problems[change.change_id]}</strong>
                    ) : (
                      <span className="liten">{included.has(change.change_id) ? t("Med i version {number} · faller bort", { number: next.number }) : drop.includes(change.change_id) ? t("Släpps vid bytet") : checking ? t("Kontrolleras …") : t("Ligger kvar ovanpå den nya versionen")}</span>
                    )}
                  </div>
                  {!included.has(change.change_id) && (
                    <Chips label={t("Vid bytet")}>
                      <Chip label={t("Behåll")} pressed={!drop.includes(change.change_id)} onClick={() => choose(change.change_id, false)} />
                      <Chip label={t("Släpp")} pressed={drop.includes(change.change_id)} onClick={() => choose(change.change_id, true)} />
                    </Chips>
                  )}
                </li>
              ))
            ) : (
              <li className="tom">{t("Inga driftändringar.")}</li>
            )}
          </ul>
          {checking && <p role="status">{t("Kontrollerar dina val …")}</p>}
          {blocked && <p role="status" className="pamin">{t("Välj Släpp för det som ska tas bort. Välj Inte nu om du vill vänta med bytet.")}</p>}
          {waits.length > 0 && <p id="switch-waits" className="pamin">{t("Tåg {v} är ute och får ändringar i version {number}. Bytet väntar tills de är framme, om du inte tvingar igenom det.", { v: waits.join(", "), number: next.number })}</p>}
          <div className="rad">
            {waits.length ? (
              <>
                <button id="switch-go" type="button" className="primar" disabled={checking || blocked} onClick={() => send(false)}>
                  {t("Byt när tåg {v} är framme", { v: waits.join(", ") })}
                </button>
                <button id="switch-force-now" type="button" className="fara" disabled={checking || blocked} onClick={() => send(true)}>
                  {t("Tvinga igenom")}
                </button>
              </>
            ) : (
              <button id="switch-go" type="button" className="primar" disabled={checking || blocked} onClick={() => send(false)}>
                {t("Byt till version {number}", { number: next.number })}
              </button>
            )}
            <button type="button" onClick={() => onPreview?.(null)}>
              {t("Inte nu")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
