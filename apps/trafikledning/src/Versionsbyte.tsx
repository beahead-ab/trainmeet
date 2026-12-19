import { useState } from "react";
import { planChangeText } from "@trainmeet/design";
import { leaderSilent, publicationOf, WEEKDAYS } from "@trainmeet/hubben";
import type { Now, PlanVersion, SwitchPreview, SwitchVersion, TakeOver } from "./api";
import { changeText, type ChangeNow, type Package } from "./changes";
import { Chip, Chips } from "./ui";

// Versionsbyte under träffen (TRAFIK-03, DRIFT-29, H4, H38, H66): Trafikledningen chooses when
// Drift goes over to a new version. The clock, where the trains stand and the open clearances
// go with it; each driftändring is kept unless let go, and one the planner took into the new
// version falls away. A train the version changes that is out makes the switch wait, unless
// it is forced through. And the lock (DRIFT-47): what was begun and never done.

const LOCKED: Record<string, string> = { version: "ett versionsbyte", jump: "ett tidshopp", undo: "Ångra", day: "ett dygnsskifte" };

/** F5. Keep the comparison available after reloading Nu, including retained local changes. */
export function Rattelser({ now }: { now: Now }) {
  const rows = now.corrections ?? [];
  if (!rows.length) return null;
  return (
    <details className="kort rattelser" id="plan-corrections" key={now.version}>
      <summary>Version {now.version} togs direkt · {rows.length === 1 ? "ett rättat tågbesök" : `${rows.length} rättade tågbesök`}</summary>
      <p className="liten">Ändringar i planen. Kvarvarande driftändringar gäller fortfarande.</p>
      <ul className="lista">
        {rows.map(row => (
          <li key={row.call}>
            <div className="vem">
              <b>Tåg {row.train_number} · {row.place_name}</b>
              <span>{planChangeText(row.before, row.after)}</span>
              <span className="liten">{WEEKDAYS.filter(([key]) => row.days.includes(key)).map(([, day]) => day).join(", ")}</span>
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
      <h2 id="locked-title">Drift är spärrad</h2>
      <p>{`${LOCKED[now.locked] ?? now.locked} påbörjades och blev aldrig klart.`.replace(/^./, (c) => c.toUpperCase())}</p>
      <p className="liten">{stale ? "Vänta på kontakt med Hubben innan du låser upp." : "Kontrollera tågen och klareringarna nedan innan du låser upp. Du kan göra ett tidshopp efteråt om det behövs."}</p>
      {!stale && <button id="unlock" type="button" className="primar" onClick={onUnlock}>
        Lås upp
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
          <h2 id="incompatible-title">{`Bytet till version ${now.incompatible_switch} avbröts`}</h2>
          <p>{`En driftändring kunde inte följa med. Träffen fortsätter på version ${now.version}. Granska bytet på nytt.`}</p>
        </section>
      )}
      {now.withdrawn_switch && (
        <section id="withdrawn-switch" className="kort varning" role="status" aria-labelledby="withdrawn-switch-title">
          <h2 id="withdrawn-switch-title">{`Bytet till version ${now.withdrawn_switch} avbröts`}</h2>
          <p>{`Planeringen drog tillbaka versionen medan bytet väntade. Träffen fortsätter på version ${now.version}.`}</p>
        </section>
      )}
      {now.withdrawn && (
        <section id="withdrawn" className="kort varning" role="status" aria-labelledby="withdrawn-title">
          <h2 id="withdrawn-title">{`Version ${now.version} är tillbakadragen`}</h2>
          <p>Planeringen har dragit tillbaka versionen som körs. Träffen fortsätter på den, men den kan inte startas igen. Byt till en nyare version när det passar.</p>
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
  const heard = silent < 5 ? "Hörd nyss" : silent < 120 ? `Hörd för ${silent} s sedan` : `Hörd för ${Math.round(silent / 60)} min sedan`;
  return (
    <section id="leader" className={"kort" + (quiet || stale ? " varning" : "")} role="status" aria-labelledby="leader-title">
      <h2 id="leader-title">{stale ? "Senast kända läge" : quiet ? `Kontakt saknas med ${name}` : `Följer ${name} live`}</h2>
      {stale ? <p>{`${name} ledde träffen när sidan senast hade kontakt med Hubben.`}</p> : (
        <p>{quiet ? "Här visas det senast mottagna läget." : `${name} leder träffen, och den här hubben visar samma läge. Klockan, klareringarna och ändringarna sköts där.`} {heard}.</p>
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
      <p className="liten">{`Kontrollera att ${leader.hub_name} inte längre leder trafiken innan du tar över. Klockan stannar där ${leader.hub_name} senast var. Du startar den igen. När ${leader.hub_name} kommer tillbaka följer den molnet. Det den gjorde under avbrottet läggs åt sidan.`}</p>
      <div className="rad">
        <label htmlFor="take-over-name" className="liten">Skriv träffens namn</label>
        <input id="take-over-name" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" placeholder={meet} />
        <button id="take-over-button" type="button" className="fara" disabled={typed.trim().toLowerCase() !== meet.toLowerCase()}
          onClick={() => onTakeOver?.({ confirm: typed, heard: leader.heard })}>
          Ta över i molnet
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
        <h2 id="switch-title">{`Version ${waiting.version} är tillbakadragen`}</h2>
        <p>Bytet kan inte genomföras. Träffen fortsätter på nuvarande version.</p>
        <button id="switch-call-off" type="button" onClick={onCallOff}>Avbryt bytet</button>
      </section>
    );
  }
  if (waiting) {
    return (
      <section id="switch" className="kort" aria-labelledby="switch-title">
        <h2 id="switch-title">{`Byte till version ${waiting.version} väntar`}</h2>
        <VersionNote version={versions?.find(v => v.number === waiting.version)} />
        <p className="pamin">{`Tåg ${(waiting.waits_for ?? []).join(", ")} är ute och får ändringar i version ${waiting.version}. Bytet görs när de är framme.`}</p>
        <div className="rad">
          <button id="switch-force" type="button" className="fara" onClick={onForce}>
            Tvinga igenom
          </button>
          <button id="switch-call-off" type="button" onClick={onCallOff}>
            Avbryt bytet
          </button>
        </div>
        <p className="liten">Tvingar du igenom ställs tågen enligt den nya versionen direkt, fast de är ute.</p>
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
        <h2 id="switch-title">{`Version ${next.number} finns`}</h2>
        {!open && (
          <button id="switch-open" type="button" className="primar" onClick={() => (setDrop([]), onPreview?.(next.number))}>
            {`Byt till version ${next.number}`}
          </button>
        )}
      </div>
      <VersionNote version={next} />
      <p className="liten">{`Träffen kör version ${now.version}. Klockan, tågens lägen och de öppna klareringarna följer med vid bytet.`}</p>
      {open && (
        <>
          <h3>Driftändringarna vid bytet</h3>
          <ul id="switch-changes" className="lista">
            {changes.length ? (
              changes.map((change) => (
                <li key={change.change_id}>
                  <div className="vem">
                    <b>{changeText(change.change, pkg, change)}</b>
                    {problems[change.change_id] ? (
                      <strong>Går inte att behålla. {problems[change.change_id]}</strong>
                    ) : (
                      <span className="liten">{included.has(change.change_id) ? `Med i version ${next.number} · faller bort` : drop.includes(change.change_id) ? "Släpps vid bytet" : checking ? "Kontrolleras …" : "Ligger kvar ovanpå den nya versionen"}</span>
                    )}
                  </div>
                  {!included.has(change.change_id) && (
                    <Chips label="Vid bytet">
                      <Chip label="Behåll" pressed={!drop.includes(change.change_id)} onClick={() => choose(change.change_id, false)} />
                      <Chip label="Släpp" pressed={drop.includes(change.change_id)} onClick={() => choose(change.change_id, true)} />
                    </Chips>
                  )}
                </li>
              ))
            ) : (
              <li className="tom">Inga driftändringar.</li>
            )}
          </ul>
          {checking && <p role="status">Kontrollerar dina val …</p>}
          {blocked && <p role="status" className="pamin">Välj Släpp för det som ska tas bort. Välj Inte nu om du vill vänta med bytet.</p>}
          {waits.length > 0 && <p id="switch-waits" className="pamin">{`Tåg ${waits.join(", ")} är ute och får ändringar i version ${next.number}. Bytet väntar tills de är framme, om du inte tvingar igenom det.`}</p>}
          <div className="rad">
            {waits.length ? (
              <>
                <button id="switch-go" type="button" className="primar" disabled={checking || blocked} onClick={() => send(false)}>
                  {`Byt när tåg ${waits.join(", ")} är framme`}
                </button>
                <button id="switch-force-now" type="button" className="fara" disabled={checking || blocked} onClick={() => send(true)}>
                  Tvinga igenom
                </button>
              </>
            ) : (
              <button id="switch-go" type="button" className="primar" disabled={checking || blocked} onClick={() => send(false)}>
                {`Byt till version ${next.number}`}
              </button>
            )}
            <button type="button" onClick={() => onPreview?.(null)}>
              Inte nu
            </button>
          </div>
        </>
      )}
    </section>
  );
}
