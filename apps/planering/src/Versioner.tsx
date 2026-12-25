import { changeText, dayName, leaderSilent, type Now, type Weekday } from "@trainmeet/hubben";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { planning, type Check, type Deviation, type Draft, type DoubleTrackQuestion, type Finding, type Follower, type Home, type LinkCode, type Proposal, type StationProposal, type Version } from "./api";
import { days } from "./data";
import { DAY_FULL, firstOccurrence, lines, marksOf, trafficDays } from "./graf";
import { when } from "./text";
import { Differences, useComparison } from "./Versionsjamforelse";
import { usePublications, VersionDetails } from "./Versionshistorik";
import { languageHeaders, LOCALE, t } from "./i18n";

// Versioner (S6): the traffic check, Publicera for the administrator, the proposals from Drift
// with Ta med and Avslå (PLAN-03, 4.4), and the versions, which never change and are never
// removed. Kör i Drift opens Byt träff with the version (TRAFIK-29). Dra tillbaka (PLAN-18,
// F21) keeps the version but it can no longer be started or switched to; a meet that runs it
// goes on, with a warning in Nu (H68).

export type DecisionNotice = { area: "control" | "proposals" | "deviations" | "publish"; message: string };

function ReviewDecision({ message, revision, publication }: { message: string; revision?: number; publication?: boolean }) {
  const panel = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <p ref={panel} id="review-decision" className="att-kolla" tabIndex={-1}>
      <b>{message}</b>{" "}
      {revision === undefined ? t("Ladda om sidan för att kontrollera utkastet.") : t("Trafikkontrollen gäller nu revision {revision}.", { revision })}
      {publication && <>{" "}<a href="#versioner-rubrik">{t("Granska versionslistan")}</a></>}
    </p>
  );
}

export type VersionerProps = {
  home?: Home | null;
  planner?: boolean;
  mayReclaim?: boolean;
  onSyncError?: (error: unknown) => void;
  admin: boolean;
  /** Publicera (PLAN-24): the Arrangör only with Får publicera at the meet. Default: admin. */
  mayPublish?: boolean;
  /** Dra tillbaka (PLAN-24): only Administratör. Default: admin. */
  mayWithdraw?: boolean;
  meet: string;
  now?: Pick<Now, "meet_id" | "version" | "leader" | "withdrawn"> | null;
  dispatcher?: boolean;
  lastKnown?: VersionerProps["now"];
  outdated?: boolean;
  onOutdated?: (list: Version[]) => void;
  onReview?: () => void;
  draft: Draft | null;
  check: Check | null;
  versions: Version[] | null;
  busy?: boolean;
  onPublish?: (note: string) => void;
  /** Förslag från Drift, newest first. */
  proposals?: Proposal[] | null;
  stations?: StationProposal[] | "unavailable" | null;
  changedOffer?: string | null;
  decisionNotice?: DecisionNotice | null;
  onStation?: (proposal: StationProposal, take: boolean) => void;
  onTake?: (id: string) => void;
  onReject?: (id: string) => void;
  onWithdraw?: (number: number) => void;
  /** Dubbelspårsfrågan (PLAN-35): Ja or Nej for a single-track section. */
  onDoubleTrack?: (question: DoubleTrackQuestion, double: boolean) => void;
  /** Rimlighetskontrollen (PLAN-36): Låt stå and Ta tillbaka. */
  onLetStand?: (deviation: Deviation) => void;
  onTakeBack?: (deviation: Deviation) => void;
};

function findingText({ code, message }: Finding) {
  // The text is part of the frozen package. Keep its bytes and checksum intact.
  if (code === "unanswered_questions" && message === "1 fråga från importen är obesvarade.") return t("1 fråga från importen är obesvarad.");
  if (code === "unsure_facts" && message === "1 uppgift är osäkra, inte bekräftade.") return t("1 uppgift är osäker, inte bekräftad.");
  return message;
}

function Counts({ check }: { check: Check }) {
  const errors = check.blocking?.length ?? 0;
  const conflicts = (check.findings ?? []).filter(finding => finding.severity === "conflict").length;
  const observations = (check.findings ?? []).filter(finding => finding.severity === "observation").length;
  return (
    <div id="fyndantal">
      <span><b className={errors ? "fel" : "bra"}>{errors}</b>{t("strukturfel")}</span>
      <span><b className={conflicts ? "varning" : undefined}>{conflicts}</b>{conflicts === 1 ? t("konflikt") : t("konflikter")}</span>
      <span><b>{observations}</b>{observations === 1 ? t("iakttagelse") : t("iakttagelser")}</span>
    </div>
  );
}

function Contents({ draft, title = true }: { draft: Draft; title?: boolean }) {
  const pkg = draft.package;
  if (!pkg) return null;
  const groups = [
    [t("Tåg"), pkg.trains],
    [t("Driftplatser"), pkg.places],
    [t("Sträckor"), pkg.sections],
    [t("Köruppdrag"), pkg.duties],
  ] as const;
  return (
    <div className="versionsinnehall">
      {title && <h3>{t("Utkastets innehåll")}</h3>}
      <dl>
        {groups.map(([label, items]) => items && (
          <div key={label}><dt>{label}</dt><dd>{items.length}</dd></div>
        ))}
      </dl>
    </div>
  );
}

function VersionStatus({ version, last, known, silent, outdated }: {
  version: Version;
  last?: number;
  known: VersionerProps["now"];
  silent: boolean;
  outdated: boolean;
}) {
  const active = known?.version === version.number;
  const withdrawn = version.withdrawn || (active && known.withdrawn);
  return (
    <td role="cell" className="versionslage">
      <span aria-hidden="true">Status</span>
      {active && (silent ? <span className="planlage tyst">{t("Senast bekräftad")}</span> :
        <span className="planlage drift">{known.leader ? t("Körs på {hub_name}", { hub_name: known.leader.hub_name }) : t("I Drift här")}</span>)}
      {withdrawn && <span className="planlage tillbaka">
        {version.withdrawn ? t("Tillbakadragen {when}", { when: when(version.withdrawn) }) : t("Tillbakadragen")}
      </span>}
      {!active && !withdrawn && (outdated ? "—" : version.number === last
        ? <span className="planlage publicerad">{t("Senast publicerad")}</span>
        : <span className="planlage">{t("Tidigare")}</span>)}
    </td>
  );
}

export function VersionerPage({ admin, home, planner = admin, mayReclaim = false, onSyncError, mayPublish = admin, mayWithdraw = admin, meet, now, lastKnown, dispatcher = false, outdated = false, onOutdated, onReview, draft, check, versions, busy = false, onPublish, proposals = null, stations = [], changedOffer, decisionNotice, onStation, onTake, onReject, onWithdraw, onDoubleTrack, onLetStand, onTakeBack }: VersionerProps) {
  const [asking, setAsking] = useState<number | null>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (outdated) setAsking(null);
    else if (asking !== null) confirm.current?.focus();
  }, [asking, outdated]);
  // The latest publication is not necessarily in Drift. A follower only
  // knows the last version reported by its leader.
  const local = now?.meet_id === meet ? now : null;
  const previous = lastKnown?.meet_id === meet ? lastKnown : null;
  const privileged = planner || dispatcher;
  const { history, reported } = usePublications(meet, versions, privileged, planner && !local && !previous, onOutdated);
  const current = local ?? reported;
  const listed = versions?.find(v => v.number === current?.version);
  const next = versions === null || outdated ? null : (versions.at(-1)?.number ?? 0) + 1;
  const planned = Boolean(draft?.package);
  const reviewed = draft?.revision !== undefined && check?.revision === draft.revision;
  const notice = (area: DecisionNotice["area"]) => !busy && decisionNotice?.area === area
    ? <ReviewDecision message={decisionNotice.message} revision={reviewed ? check.revision : undefined} publication={area === "publish"} /> : null;
  const known = current ?? previous;
  const base = !outdated && planned && reviewed && known
    ? versions?.find(v => v.number === known.version) : undefined;
  const comparison = useComparison(meet, base, draft?.revision);
  const silent = !current || leaderSilent(current);
  const result = reviewed ? check : null;
  const findings = result?.findings ?? [];
  const targets = useMemo(() => {
    const pkg = draft?.package;
    if (!pkg?.meet || !result?.findings?.length) return [];
    const sheets = lines(pkg), week = trafficDays(pkg);
    return marksOf(pkg, result.findings).map(mark => firstOccurrence(mark, sheets, week));
  }, [draft?.package, result]);
  const blocking = result?.blocking ?? [];
  const questions = result?.double_track ?? [];
  const missing = (draft?.taken ?? []).filter((item) => item.applied === false);
  return (
    <div className="versionssida">
      <div className="sidrubrik">
        <h1>{t("Versioner")}</h1>
        {draft && <span className="under">{t("{name} · utkastets revision {revision}", { name: draft.meet.name, revision: draft.revision })}</span>}
        {current && <span className="aktiv-version">
          {current.leader ? t("Senaste besked från ledaren · v{version} · {hub_name} · {when}", { version: current.version, hub_name: current.leader.hub_name, when: when(current.leader.heard) }) : t("I Drift här · v{version}", { version: current.version })}
          {(current.withdrawn || listed?.withdrawn) && t(" · Tillbakadragen")}
        </span>}
        {planned && <a className="exportval" href="#export-from">{t("Ladda ner paketet")}</a>}
      </div>
      {outdated && <div className="att-kolla">
        <p role="status">{t("Drift har visat en uppgift som saknas i listan. Hämta och granska underlaget igen.")}</p>
        <button type="button" disabled={busy} onClick={onReview}>{t("Hämta versioner och utkast")}</button>
      </div>}
      {home?.here && (
        <section className="kort versionshem" aria-labelledby="hem-rubrik">
          <div>
            <h2 id="hem-rubrik">{t("Träffens hem")}</h2>
            <b>{home.hub_name}</b>
          </div>
          <p>{t("Här planeras träffen och här publiceras versionerna. En ansluten Pi kan följa dem.")}</p>
          {planned && <a href="#pi-rubrik">{t("Pi:n på träffen")}</a>}
        </section>
      )}
      <nav className="versionslankar" aria-label={t("På sidan Versioner")}>
        <a href="#nasta-rubrik">{t("Nästa version")}</a>
        <a href="#forslag-rubrik">{t("Förslag")}</a>
        <a href="#versioner-rubrik">{t("Versioner")}</a>
      </nav>
      <div className="versionsval">
        <section className="kort kontroll" aria-labelledby="kontroll-rubrik">
          <h2 id="kontroll-rubrik">{t("Trafikkontroll")}</h2>
          {notice("control")}
          {planned && reviewed && check && <Counts check={check} />}
          {planned && blocking.length > 0 && (
            <ul id="blocking" className="fynd">
              {blocking.map((text) => (
                <li key={text}>
                  <span className="pill conflict">{t("Stoppar")}</span>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          )}
          {planned && questions.length > 0 && (
            <ul id="double-track" className="fynd">
              {questions.map((question) => (
                <li key={question.section}>
                  <span className="pill question">{t("Fråga")}</span>
                  <span>{question.message}</span>
                  {admin && (
                    <span className="rad svar">
                      <button type="button" disabled={busy || !reviewed} onClick={() => onDoubleTrack?.(question, true)}>
                        {t("Ja, dubbelspår")}
                      </button>
                      <button type="button" disabled={busy || !reviewed} onClick={() => onDoubleTrack?.(question, false)}>
                        {t("Nej")}
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ul id="findings" className="fynd">
            {!result ? (
              <li className="tom">{t("Trafikkontroll saknas för den här revisionen.")}</li>
            ) : !planned ? (
              <li className="tom">{t("Lägg till underlag under Data först.")}</li>
            ) : findings.length ? (
              findings.map((finding, i) => {
                const target = targets[i];
                return <li key={finding.id}>
                  <span className={`pill ${finding.severity}`}>{finding.severity === "conflict" ? t("Konflikt") : t("Iakttagelse")}</span>
                  <span>
                    {findingText(finding)}
                    {target && (
                      <a className="till-graf" href={`/planering/${encodeURIComponent(meet)}/graf?revision=${result.revision}&fynd=${encodeURIComponent(finding.id)}`}>
                        {t("Visa i Graf · {v} {time}", { v: dayName(target.day as Weekday), time: target.time })}
                      </a>
                    )}
                  </span>
                </li>;
              })
            ) : (
              <li className="tom">{t("Inga fynd.")}</li>
            )}
          </ul>
          {planned && reviewed && <p className="liten">{t("Fynden följer med versionen. Bara strukturfel stoppar publiceringen.")}</p>}
          {planned && Boolean(result?.deviations?.length) && <a className="till-rimlighet" href="#rimlighet-rubrik">{t("Se rimlighetskontrollen")}</a>}
        </section>
        <section className="kort nasta" aria-labelledby="nasta-rubrik">
          <h2 tabIndex={-1} id="nasta-rubrik">{t("Nästa version")}</h2>
          {draft && reported && !outdated && <div className="jamfor-rubrik jamfor-traff">
            <strong>{draft.meet.name}</strong>
            {!silent && <span className="liten">{reported.leader.hub_name}</span>}
          </div>}
          {outdated ? <p>{t("Kontrollera versionslistan först.")}</p> : next === null ? (
            <p className="liten">{t("Hämtar versionerna …")}</p>
          ) : (
            <div className="versionsnummer">
              <b>v{next}</b>
              <div>
                {base && <h3>{silent ? t("Jämfört med v{number} · senast bekräftad", { number: base.number }) :
                  t("Jämfört med v{number} som körs", { number: base.number })}</h3>}
                <span className="liten">{versions?.length ? t("Senast publicerad var version {number}.", { number: versions.at(-1)?.number ?? "" }) : t("Första publiceringen")}</span>
              </div>
            </div>
          )}
          {base && known && draft ? (
            <>
              {silent && <div className="jamfor-rubrik tyst">
                {known.leader && <span>{known.leader.hub_name} · {when(known.leader.heard)}</span>}
                <span>{current ? t("Kontakten med ledaren är bruten.") : t("Sidan har tappat kontakten med Hubben.")}</span>
              </div>}
              <Differences result={comparison} review={onReview} busy={busy} />
              <details className="utkastets-antal">
                <summary>{t("Utkastets innehåll")}</summary>
                <Contents draft={draft} title={false} />
              </details>
            </>
          ) : draft && (
            <>
              {planned && reviewed && !outdated && versions && versions.length > 0 &&
                <p className="liten">{t("Ingen körning är bekräftad för träffen. Det finns ingen driftversion att jämföra med.")}</p>}
              <Contents draft={draft} />
            </>
          )}
          {missing.length > 0 && (
            <div id="omitted-changes">
              <p><b>{t("Driftändringar som saknas i utkastet")}</b></p>
              <p className="liten">{t("De här förslagen togs med tidigare men gick inte att lägga in i det nya underlaget. Kontrollera dem före publicering.")}</p>
              <ul className="fynd">
                {missing.map(({ id, change }) => (
                  <li key={id}>
                    <span className="pill observation">{t("Ingår inte")}</span>
                    <span>{changeText(change, null, proposals?.find((p) => p.id === id))}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {notice("publish")}
          {admin && !mayPublish && (
            <p className="liten" id="publish-right">
              {t("Du planerar träffen men publicerar den inte. Klubbens administratör ger rätten att publicera i TrainMeet ID.")}
            </p>
          )}
          {mayPublish && planned && next !== null && (
            <div className="versionsnotis">
              <label htmlFor="change-note">{t("Vad har ändrats?")} <span className="liten">{t("Frivilligt")}</span></label>
              <textarea key={JSON.stringify([meet, draft?.revision, next])} id="change-note" ref={note}
                maxLength={500} rows={2} disabled={busy || !reviewed || comparison.mismatch}
                aria-describedby="note-help" />
              <span className="liten" id="note-help">{t("Visas för trafikledningen i Nu. Högst 500 tecken.")}</span>
            </div>
          )}
          {mayPublish && (
            <div className="rad">
              <button id="publish" type="button" className="primar" aria-describedby={missing.length ? "omitted-changes" : undefined} disabled={!planned || !reviewed || busy || next === null || blocking.length > 0 || comparison.mismatch} onClick={() => onPublish?.(note.current?.value ?? "")}>
                {next === null ? t("Publicera") : t("Publicera version {next}", { next })}
              </button>
              <span className="liten" id="publish-text">
                {outdated || !planned || !check ? "" : !reviewed ? t("Kontrollen gäller ett annat utkast. Hämta utkastet och granska igen.") :
                  blocking.length ? t("Rätta det som stoppar först.") : t("Utkastets revision {revision} fryses som en ny version. Den ändras aldrig.", { revision: check.revision })}
              </span>
            </div>
          )}
        </section>
        <Forslag notice={notice("proposals")} admin={admin} draft={draft} next={next} proposals={proposals} busy={busy}
          stations={stations} onStation={onStation} changedOffer={changedOffer} reviewed={reviewed} onTake={onTake} onReject={onReject} />
      </div>
      <section className="kort lista-kort" aria-labelledby="versioner-rubrik">
        <h2 tabIndex={-1} id="versioner-rubrik">{t("Versioner")}</h2>
        <p className="liten">{t("En version ändras aldrig och tas aldrig bort. En tillbakadragen version kan inte startas eller väljas vid byte. En träff som redan kör den fortsätter med en varning i Nu.")}</p>
        <table className="tabell" role="table" aria-labelledby="versioner-rubrik">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">Version</th>
              <th role="columnheader">{t("Publicerad")}</th>
              {privileged && <>
                <th role="columnheader">{t("Av")}</th>
                <th role="columnheader">{t("Var")}</th>
              </>}
              <th role="columnheader">Status</th>
              <th role="columnheader">{t("Underlag")}</th>
              <th role="columnheader">
                <span className="osynlig">{t("Kör")}</span>
              </th>
            </tr>
          </thead>
          <tbody id="versions" role="rowgroup">
            {versions && versions.length ? (
              versions
                .slice()
                .reverse()
                .map((version) => {
                  const info = history?.get(version);
                  const withdrawn = version.withdrawn || (known?.version === version.number && known.withdrawn);
                  return (
                    <Fragment key={version.number}>
                      <tr role="row" className={withdrawn ? "tillbakadragen" : undefined}>
                        <td role="rowheader">
                          <b>{`Version ${version.number}`}</b>
                        </td>
                        <td role="cell"><span aria-hidden="true">{t("Publicerad")}</span>{when(version.published)}</td>
                        {privileged && <>
                          <td role="cell" className="utgivare"><span aria-hidden="true">{t("Av")}</span>{info?.author ?? "—"}</td>
                          <td role="cell" className="utgivare"><span aria-hidden="true">{t("Var")}</span>{info?.hub_name ?? "—"}</td>
                        </>}
                        <VersionStatus version={version} last={versions.at(-1)?.number} known={known} silent={silent} outdated={outdated} />
                        <td role="cell"><VersionDetails version={version} info={info} /></td>
                        <td role="cell">
                          {withdrawn ? null : outdated ? (
                            <span className="liten">{t("Kontrollera listan")}</span>
                          ) : (
                            <span className="rad">
                              <a href={`/drift?traff=${encodeURIComponent(meet)}&version=${version.number}#ny-traff`}>{t("Kör i Drift →")}</a>
                              {mayWithdraw && (
                                <button type="button" className="fara" aria-expanded={asking === version.number} aria-controls={`withdraw-${version.number}`} disabled={busy} onClick={event => {
                                  trigger.current = event.currentTarget;
                                  setAsking(asking === version.number ? null : version.number);
                                }}>
                                  {t("Dra tillbaka")}
                                </button>
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                      {mayWithdraw && asking === version.number && !withdrawn && !outdated && (
                        <tr id={`withdraw-${version.number}`} className="bekrafta" role="row">
                          <td colSpan={privileged ? 7 : 5} role="cell">
                            <p tabIndex={-1} ref={confirm}>{t("Version {number} kan sedan inte startas eller tas i drift. Den finns kvar, och en träff som redan kör den fortsätter, med en varning i Nu.", { number: version.number })}</p>
                            <span className="rad">
                              <button type="button" className="fara" id="withdraw-confirm" disabled={busy} onClick={() => (setAsking(null), onWithdraw?.(version.number))}>
                                {t("Dra tillbaka version {number}", { number: version.number })}
                              </button>
                              <button type="button" onClick={() => { setAsking(null); trigger.current?.focus(); }}>
                                {t("Avbryt")}
                              </button>
                            </span>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
            ) : (
              <tr role="row">
                <td colSpan={privileged ? 7 : 5} role="cell" className="tom">
                  {outdated ? t("Kontrollera versionslistan.") : versions ? t("Ingen version är publicerad än.") : t("Hämtar versionerna …")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      {planned && <Rimlighet notice={notice("deviations")} admin={admin} meet={meet} deviations={result?.deviations ?? null} busy={busy || !reviewed} onLetStand={onLetStand} onTakeBack={onTakeBack} />}
      {planned && <Exportera key={meet} admin={planner} meet={meet} versions={versions ?? []} />}
      {planned && home !== null && <KopplaPi admin={admin} meet={meet} home={home} mayReclaim={mayReclaim} onSyncError={onSyncError} />}
    </div>
  );
}

const clock = (at: string) => new Date(at).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });

/** Koppla en Pi (SYNK-02, H11, F16): the Pi logs in and chooses the meet under Den här hubben →
 * Molnet (ValjTraff), or, as the reserve, gives a six-digit code from here. The Pi then fetches
 * each version the moment it is published; it always calls out. */
export function KopplaPi({ admin, meet, initial, home, mayReclaim = false, onSyncError }: { admin: boolean; mayReclaim?: boolean; meet: string; initial?: Follower[]; home?: Home; onSyncError?: (error: unknown) => void }) {
  const [followers, setFollowers] = useState<Follower[] | null>(initial ?? null);
  const [code, setCode] = useState<LinkCode | null>(null);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (initial) return;
    const read = () => {
      void planning.followers(meet).then(setFollowers, () => undefined);
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => window.clearInterval(timer);
  }, [meet, initial]);
  const ask = async () => {
    setSaid("");
    try {
      setCode(await planning.linkCode(meet));
    } catch (error) {
      onSyncError?.(error);
      setSaid(error instanceof Error ? error.message : t("Det gick inte."));
    }
  };
  const revoke = async (follower: Follower) => {
    try {
      await planning.revoke(meet, follower.hub_id);
      setFollowers((before) => (before ?? []).filter((f) => f.hub_id !== follower.hub_id));
      setSaid(t("{hub_name} följer inte längre träffen.", { hub_name: follower.hub_name }));
    } catch (error) {
      onSyncError?.(error);
      setSaid(error instanceof Error ? error.message : t("Det gick inte."));
    }
  };
  const reclaim = async () => {
    setAsking(false);
    try {
      await planning.reclaim(meet);
      setSaid(t("Hämtar träffens uppgifter på nytt."));
    } catch (error) {
      onSyncError?.(error);
      setSaid(error instanceof Error ? error.message : t("Det gick inte."));
    }
  };
  if (home && !home.here) {
    return (
      <section id="pi" className="kort varning" aria-labelledby="pi-rubrik">
        <h2 tabIndex={-1} id="pi-rubrik">{t("Träffens hem är {hub_name}", { hub_name: home.hub_name })}</h2>
        <p className="liten">{t("{hub_name} tog hem träffen{v}. Där planeras och publiceras den nu, och den här hubben följer versionerna. Här kan du titta, inte ändra.", { hub_name: home.hub_name, v: home.since ? ` ${when(home.since)}` : "" })}</p>
        {mayReclaim && (
          <div className="rad">
            {asking ? (
              <>
                <button id="reclaim-confirm" type="button" className="fara" onClick={() => void reclaim()}>
                  {t("Ta tillbaka hem hit")}
                </button>
                <button type="button" onClick={() => setAsking(false)}>
                  {t("Avbryt")}
                </button>
                <span className="liten">{t("Det {hub_name} har ändrat och inte lämnat tillbaka blir kvar där.", { hub_name: home.hub_name })}</span>
              </>
            ) : (
              <button id="reclaim" type="button" onClick={() => setAsking(true)}>
                {t("Ta tillbaka hem hit …")}
              </button>
            )}
            <span className="liten" role="status">
              {said}
            </span>
          </div>
        )}
      </section>
    );
  }
  return (
    <section id="pi" className="kort" aria-labelledby="pi-rubrik">
      <h2 tabIndex={-1} id="pi-rubrik">{t("Pi:n på träffen")}</h2>
      <p className="liten">{t("En Pi följer träffen och hämtar varje version när den publiceras. Koppla den på Pi:n under kugghjulet → Den här hubben → Molnet: Logga in och välj träff, och välj den här. Går det inte, ge Pi:n en kod härifrån; den gäller en gång i 15 minuter. Före träffen tar Pi:n hem träffen med en knapp, och lämnar tillbaka den efteråt.")}</p>
      {followers && followers.length > 0 ? (
        <ul id="followers" className="fynd">
          {followers.map((follower) => (
            <li key={follower.hub_id}>
              <span className="pill sure">{t("Följer")}</span>
              <span>
                {t("{hub_name} · Hubben {software} · hörd {v}", { hub_name: follower.hub_name, software: follower.software, v: follower.heard ? when(follower.heard) : t("aldrig") })}
                {follower.same_build === false && (
                  <span className="liten varning" data-olika-versioner> {t("Pi:n och molnet kör olika versioner av TrainMeet. De ska köra samma under en träff. Uppdatera innan träffen startar.")}</span>
                )}
              </span>
              {admin && (
                <button type="button" onClick={() => void revoke(follower)}>
                  {t("Koppla bort")}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="liten" id="followers">
          {followers ? t("Ingen Pi följer träffen än.") : t("Hämtar …")}
        </p>
      )}
      {admin && (
        <div className="rad">
          <button id="link-code" type="button" onClick={() => void ask()}>
            {t("Ge en kod")}
          </button>
          <span className="liten" role="status" id="link-said">
            {code ? (
              <>
                {t("Koden är")}{" "}
                <b className="kod" id="link-code-digits">{code.code}</b>
                {t(" och gäller till {clock}.", { clock: clock(code.expires) })}
              </>
            ) : (
              said
            )}
          </span>
        </div>
      )}
    </section>
  );
}

/** Show an empty plan or a lost connection here. Discard a late archive if
 * the user picked a different meet or version while the hub was printing. */
function Korpapper({ url }: { url: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProblem("");
    try {
      const response = await fetch(url, { headers: languageHeaders(), signal: controller.signal, cache: "no-store" });
      if (response.status === 409) {
        const error = await response.json();
        if (typeof error.detail === "string") {
          setProblem(error.detail);
          return;
        }
      }
      if (!response.ok || response.headers.get("content-type") !== "application/zip") throw new Error();
      const file = await response.blob();
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = /filename="([\w.-]+\.zip)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "koruppdrag.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (!controller.signal.aborted) setProblem(t("Det gick inte att hämta körpappren. Försök igen."));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <li>
      <a href={url} download aria-disabled={busy} onClick={(event) => {
        event.preventDefault();
        void download();
      }}>
        {busy ? t("Skapar körpapper …") : t("Körpapper som PDF")}
      </a>
      <span className="liten">{t("En PDF per tjänst i en ZIP-fil")}</span>
      {problem && <span role="alert">{problem}</span>}
    </li>
  );
}

/** Exportera (PLAN-07): the draft or a version, as files. The graph is printed from Graf. */
function Exportera({ admin, meet, versions }: { admin: boolean; meet: string; versions: Version[] }) {
  const [from, setFrom] = useState("");
  const base = `/api/planering/1/meets/${encodeURIComponent(meet)}/export`;
  const query = from ? `?version=${from}` : "";
  const files: [string, string, string][] = [
    ["stationstidtabeller", t("Stationstidtabeller"), t("varje driftplats börjar på en ny sida när du skriver ut eller sparar som PDF")],
    ["tidtabell", t("Hela tidtabellen"), t("CSV för ett kalkylprogram, en rad per tågbesök")],
    ["koruppdrag", t("Köruppdragen"), t("CSV, varje del av varje köruppdrag")],
    ["paket", t("Paketets JSON"), t("så som Drift läser det")],
  ];
  return (
    <section className="kort" aria-labelledby="export-rubrik">
      <h2 id="export-rubrik">{t("Exportera")}</h2>
      <p className="liten">{t("Filerna laddas ner. Grafen skriver du ut från Graf.")}</p>
      <label className="valj">
        {t("Från")}{" "}
        <select id="export-from" value={from} onChange={(event) => setFrom(event.target.value)}>
          <option value="">{t("Utkastet")}</option>
          {versions
            .slice()
            .reverse()
            .map((version) => (
              <option key={version.number} value={String(version.number)}>
                {`Version ${version.number}`}
              </option>
            ))}
        </select>
      </label>
      <ul id="exports" className="export">
        <Korpapper key={from} url={`${base}/koruppdrag-pdf${query}`} />
        {files.map(([what, label, note]) => (
          <li key={what}>
            <a href={`${base}/${what}${query}`} download>
              {label}
            </a>
            <span className="liten">{note}</span>
          </li>
        ))}
        {admin && (
          <li>
            <a href={`${base}/underlag`} download>
              {t("Underlaget som ZIP")}
            </a>
            <span className="liten">{t("utkastets originalfiler oavsett vald version, bara för den som får planera")}</span>
          </li>
        )}
      </ul>
    </section>
  );
}

const how = (proposal: Proposal | StationProposal) => t("Trafikledningen · {when} · körde version {version}", { when: when(proposal.made), version: proposal.version });

/** Rimlighetskontrollen (PLAN-36): each train against the other trains. Advice, not rules: it
 * never stops publishing. Rätta in the grid, or Låt stå; Ta tillbaka undoes it. */
function Rimlighet({ notice, admin, meet, deviations, busy, onLetStand, onTakeBack }: { notice: ReactNode; admin: boolean; meet: string; deviations: Deviation[] | null; busy: boolean; onLetStand?: (deviation: Deviation) => void; onTakeBack?: (deviation: Deviation) => void }) {
  const open = (deviations ?? []).filter((deviation) => !deviation.let_stand);
  const left = (deviations ?? []).filter((deviation) => deviation.let_stand);
  const grid = (deviation: Deviation) => `/planering/${encodeURIComponent(meet)}/data?block=calls&sok=${encodeURIComponent(deviation.train_number)}`;
  const item = (deviation: Deviation, action: ReactNode) => (
    <li key={deviation.id}>
      <span className="pill observation">{deviation.title}</span>
      <span>
        {deviation.message}
        <strong className="rimlig-dag">{` · ${deviation.days.length === 1 ? DAY_FULL[deviation.days[0]!] : days(deviation.days)}`}</strong>
      </span>
      <span className="rad svar">
        <a href={grid(deviation)}>{t("Visa i rutnätet")}</a>
        {admin && action}
      </span>
    </li>
  );
  return (
    <section className="kort" aria-labelledby="rimlighet-rubrik">
      <h2 tabIndex={-1} id="rimlighet-rubrik">
        {t("Rimlighet")} <span className="liten">{deviations ? t("· {open} att granska", { open: open.length }) : ""}</span>
      </h2>
      {notice}
      <p className="liten">{t("Vi jämför gångtider och uppehåll med andra tåg på samma sträcka eller plats, dag för dag. Lika utfall visas ihop.{v} Råden hindrar aldrig publicering och följer inte med versionen.", { v: admin && deviations?.length ? t(" Låt stå gäller dagarna på raden.") : "" })}</p>
      <ul id="deviations" className="fynd">
        {deviations === null ? (
          <li className="tom">{t("Rimlighetskontroll saknas för den här revisionen.")}</li>
        ) : open.length ? (
          open.map((deviation) =>
            item(
              deviation,
              <button type="button" disabled={busy} onClick={() => onLetStand?.(deviation)}>
                {t("Låt stå")}
              </button>,
            ),
          )
        ) : (
          <li className="tom">{t("Inget ovanligt.")}</li>
        )}
      </ul>
      {left.length > 0 && (
        <details id="let-stand">
          <summary>{left.length === 1 ? t("1 lämnad som den är") : t("{left} lämnade som de är", { left: left.length })}</summary>
          <ul className="fynd">
            {left.map((deviation) =>
              item(
                deviation,
                <button type="button" disabled={busy} onClick={() => onTakeBack?.(deviation)}>
                  {t("Ta tillbaka")}
                </button>,
              ),
            )}
          </ul>
        </details>
      )}
    </section>
  );
}

function StationDetails({ proposal, draft, updated }: { proposal: StationProposal; draft: Draft | null; updated: boolean }) {
  const { outside, place_name, place_code } = proposal;
  const place = draft?.package?.places?.find((p) => p.id === proposal.place);
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!updated) return;
    review.current?.focus({ preventScroll: true });
    review.current?.scrollIntoView({ block: "center" });
  }, [updated, draft?.revision]);
  const what = outside.name === place_name ? t("stationen") : outside.name;
  return (
    <div className="stationsforslag">
      <b>{t("Koppla {what} till {place_name} ({place_code})", { what, place_name, place_code })}</b>
      <div className="liten">{how(proposal)}</div>
      <details>
        <summary>{t("Visa stationens utsida")}</summary>
        <p>Station {outside.name}</p>
        <p><b>{t("Spår")}</b> {outside.tracks.map((t) => t.label).join(", ")}</p>
        <p><b>{t("Utfarter")}</b> {outside.exits.map((e) =>
          `${e.name || e.id} (${e.side === "left" ? t("vänster") : t("höger")})`).join(", ")}</p>
        {!!outside.parts?.length && <p><b>{t("Egna driftplatser")}</b> {outside.parts.map((part) => part.name).join(", ")}</p>}
        <p>{t("Välj Ta med för att koppla stationen i utkastet. Granska spårnamnen i Data innan du publicerar.")}</p>
      </details>
      {updated && (
        <div className="nytt-underlag" ref={review} role="status" tabIndex={-1}>
          <b>{t("Utkastet har ändrats")}</b>
          <p>{t("Granska revision")} {draft?.revision} {t("och välj igen.")}</p>
          {place ? (
            <>
              <p>{place.name} ({place.code}) · {place.phone ? t("leknummer ") + place.phone : t("inget leknummer")}</p>
              {!!place.tracks?.length && <p>{t("Spår {v}", { v: place.tracks.map((t) => t.name).join(", ") })}</p>}
              <p>{place.station ? t("Kopplad till ") + place.station.outside.name : t("Ingen station kopplad")}</p>
              <a href={`/planering/${encodeURIComponent(proposal.meet)}/data?block=places&sok=${encodeURIComponent(place.name)}`}>
                {t("Granska {name} i Data", { name: place.name })}
              </a>
            </>
          ) : <p>{t("Driftplatsen saknas i det nya utkastet.")}</p>}
        </div>
      )}
    </div>
  );
}

type ForslagProps = Pick<VersionerProps, "draft" | "admin" | "onStation" | "changedOffer" | "onTake" | "onReject"> & {
  next: number | null;
  proposals: Proposal[] | null;
  stations: StationProposal[] | "unavailable" | null;
  busy: boolean;
  reviewed: boolean;
  notice: ReactNode;
};

/** Förslag från Drift (PLAN-03, PLAN-16). A station shares the list with changes,
 * but only its own decision can add a station to the draft. */
function Forslag({ notice, admin, draft, next, proposals, stations, reviewed, busy, changedOffer, onStation, onTake, onReject }: ForslagProps) {
  const all = [
    ...(proposals ?? []).map((proposal) => ({ kind: "change" as const, proposal })),
    ...(Array.isArray(stations) ? stations : []).map((proposal) => ({ kind: "station" as const, proposal })),
  ];
  const waiting = all.filter(({ proposal }) => proposal.status === "waiting")
    .sort((a, b) => Date.parse(b.proposal.made) - Date.parse(a.proposal.made));
  const count = (status: Proposal["status"]) => all.filter(({ proposal }) => proposal.status === status).length;
  const loaded = proposals !== null && Array.isArray(stations);
  // For Ta med only. A replacement draft can assign an earlier train or
  // station id to something else. Display the labels that came from Drift.
  const pkg = draft?.package ?? null;
  return (
    <section id="forslag" className="kort" aria-labelledby="forslag-rubrik">
      <h2 tabIndex={-1} id="forslag-rubrik">
        {t("Förslag från Drift")}{" "}
        <span id="proposal-count" className="liten">
          {loaded ? t("· {waiting} väntar", { waiting: waiting.length }) : ""}
        </span>
      </h2>
      {notice}
      {proposals === null && <p className="liten" role="status">{t("Hämtar driftändringarna …")}</p>}
      {stations === null && <p className="liten" role="status">{t("Hämtar stationsförslagen …")}</p>}
      {stations === "unavailable" && (
        <p className="varning" role="status">{t("Kunde inte hämta stationsförslagen. Ladda om sidan för att försöka igen.")}</p>
      )}
      <ul id="proposals" className="fynd">
        {waiting.length ? (
          waiting.map(({ kind, proposal }) => kind === "station" ? (
            <li key={"station:" + proposal.id} className="stationsrad">
              <span className="pill observation">{t("Väntar")}</span>
              <StationDetails proposal={proposal} draft={draft} updated={changedOffer === proposal.id && reviewed && !busy} />
              {admin && (
                <span className="rad">
                  <button type="button" className="primar" disabled={busy || !reviewed || !pkg || next === null}
                    onClick={() => onStation?.(proposal, true)}>
                    {next === null ? t("Ta med") : t("Ta med i version {next}", { next })}
                  </button>
                  <button type="button" disabled={busy || !reviewed} onClick={() => onStation?.(proposal, false)}>
                    {t("Avslå")}
                  </button>
                </span>
              )}
            </li>
          ) : (
            <li key={proposal.id}>
              <span className="pill observation">{t("Väntar")}</span>
              <span>
                <b>{changeText(proposal.change, null, proposal)}</b>
                <br />
                <span className="liten">{how(proposal)}</span>
              </span>
              {admin && (
                <span className="rad">
                  <button type="button" className="primar" disabled={busy || !reviewed || !pkg || next === null} onClick={() => onTake?.(proposal.id)}>
                    {next === null ? t("Ta med") : t("Ta med i version {next}", { next })}
                  </button>
                  <button type="button" disabled={busy || !reviewed} onClick={() => onReject?.(proposal.id)}>
                    {t("Avslå")}
                  </button>
                </span>
              )}
            </li>
          ))
        ) : loaded && (
          <li className="tom">{t("Inga förslag väntar.")}</li>
        )}
      </ul>
      <p className="liten">{t("Driftändringarna görs i Nu och gäller direkt. Väntande förslag ingår ännu inte i utkastet.")}</p>
      {loaded && all.length > waiting.length && (
        <p id="proposal-history" className="liten">
          {[
            t("Tidigare beslut"),
            `${count("taken")} ${count("taken") === 1 ? t("medtaget") : t("medtagna")}`,
            `${count("rejected")} ${count("rejected") === 1 ? t("avslaget") : t("avslagna")}`,
            count("withdrawn") ? `${count("withdrawn")} ${count("withdrawn") === 1 ? t("återtaget") : t("återtagna")} i Drift` : "",
          ].filter(Boolean).join(" · ")}
        </p>
      )}
      {!admin && waiting.length > 0 && <p className="liten">{t("För att ta med eller avslå behöver du planera i träffens hem.")}</p>}
    </section>
  );
}

