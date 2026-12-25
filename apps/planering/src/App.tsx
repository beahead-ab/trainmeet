import { useLanguage } from "@trainmeet/design";
import { tr } from "./i18n";
import { TokensUrl } from "@trainmeet/design";
import { Problem, Sidhuvud, useHub } from "@trainmeet/hubben";
import { useCallback, useEffect, useRef, useState } from "react";
import { planning, reviewConflict, type Check, type Deviation, type Draft, type DoubleTrackQuestion, type Home, type IdMeetChoice, type MeetSummary, type Proposal, type StationProposal, type Version } from "./api";
import { BanaPage } from "./Bana";
import { DataPage } from "./Data.tsx";
import { ForarnaPage } from "./Forarna";
import { KlockanPage } from "./Klockan";
import { GrafPage } from "./Graf.tsx";
import { TraffarPage } from "./Traffar";
import { ValjTraff } from "./ValjTraff";
import { VersionerPage, type DecisionNotice } from "./Versioner";

// Planering (PLAN-23) under the Hub's header: Träffar, and for each meet Data, Bana, Graf,
// Versioner (S6) and Förarna (PLAN-40, H77).

export type Route = { page: "traffar" } | { page: "data" | "bana" | "graf" | "versioner" | "forarna" | "klockan"; meet: string };

const MEET = /^\/planering\/([^/]+)(?:\/(data|bana|graf|versioner|forarna|klockan))?$/;

export function routeOf(path: string): Route {
  const found = path.replace(/\/+$/, "").match(MEET);
  if (!found?.[1]) return { page: "traffar" };
  const page = found[2] === "bana" || found[2] === "graf" || found[2] === "versioner" || found[2] === "forarna" || found[2] === "klockan" ? found[2] : "data";
  return { page, meet: decodeURIComponent(found[1]) };
}

/** The addresses this app draws itself; the rest (Drift, Provbanan) are other pages. */
export const isOwn = (path: string) => {
  const clean = path.replace(/\/+$/, "");
  return clean === "/planering" || MEET.test(clean);
};

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    document.body.classList.add("biblioteket");
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const route = routeOf(path);
  // History can go directly from one meet's Data to another. Even equal
  // station IDs and draft revisions must never share editors or responses.
  const key = route.page === "traffar" ? "list" : "meet:" + route.meet;
  return <PlanningHome key={key} route={route} setPath={setPath} />;
}

type PlanningProps = { route: Route; setPath: (path: string) => void };

// SYNK-16. Only the home can change the plan. A new generation also needs
// a fresh draft, rights, checks and versions, even after a trip there and back.
function PlanningHome(props: PlanningProps) {
  const meet = props.route.page === "traffar" ? null : props.route.meet;
  const [attempt, retry] = useState(0);
  const refresh = useCallback(() => retry(previous => previous + 1), []);
  const [state, setState] = useState<{ generation: number; home: Home | null } | null>(null);
  useEffect(() => {
    if (meet === null) return;
    let latest = 0;
    let timeout: number;
    const unavailable = () => setState(old => ({ generation: old?.generation ?? -1, home: null }));
    const read = () => {
      const request = ++latest;
      window.clearTimeout(timeout);
      timeout = window.setTimeout(unavailable, 4500);
      void planning.home(meet).then(
        home => {
          if (request !== latest) return;
          window.clearTimeout(timeout);
          if (home?.meet !== meet || !Number.isInteger(home.generation)) return unavailable();
          setState(old => old && old.generation > home.generation ? old : { generation: home.generation, home });
        },
        () => {
          if (request !== latest) return;
          window.clearTimeout(timeout);
          unavailable();
        },
      );
    };
    read();
    const timer = window.setInterval(read, 5000);
    window.addEventListener("focus", read);
    return () => {
      latest++;
      window.clearTimeout(timeout);
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [meet, attempt]);
  const generation = state?.generation ?? 0;
  const [editing, setEditing] = useState<number | null>(null);
  const pinned = editing ?? generation;
  const onPending = useCallback((pending: boolean) => setEditing(pending ? pinned : null), [pinned]);
  const changed = editing !== null && editing !== generation;
  return <PlanningSession refresh={refresh} key={pinned} {...props} home={state?.home ?? null} changed={changed} onPending={onPending} />;
}

function PlanningSession({ route, setPath, home, refresh, changed, onPending }: PlanningProps & {
  home: Home | null;
  refresh: () => void;
  changed: boolean;
  onPending: (pending: boolean) => void;
}) {
  // Visa i rutnätet opens Data with a block and a search from the address.
  // Välj träff åt Pi:n (F16): a Pi sent the browser here with ?koppla=pi.
  const asked = Object.fromEntries(new URLSearchParams(typeof window === "undefined" ? "" : window.location.search));
  const meet = route.page === "traffar" ? null : route.meet;
  const language = useLanguage();
  const hubState = useHub();
  // The tabs and the account controls can each wrap. Allow focus and anchor
  // navigation to use the space below the actual header, also after a meet change.
  useEffect(() => {
    const header = document.querySelector<HTMLElement>(".hubbhuvud");
    if (!header) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--planering-header", `${header.offsetHeight + 6}px`);
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty("--planering-header");
    };
  }, []);
  // Planering: the PIN holder plans every meet (H18); someone logged in with TrainMeet ID the
  // meets where ID makes them Administratör or Arrangör (PLAN-19, #78). Someone let in with a
  // one-time code runs the traffic only (H56).
  const { owner, say, fail: report } = hubState;
  const fail = useCallback((error: unknown) => {
    report(error);
    if (error instanceof Problem && (error.status === 409 || error.status === 412)) refresh();
  }, [refresh, report]);
  // An ID grant may disappear while the same person stays signed in.
  // Invalidate it on a refused action. A failed list read must never loop.
  const recheckRights = useCallback((error: unknown) => {
    if (!(error instanceof Problem) || error.status !== 403) return;
    setList(null);
    setChoices(null);
    setListRequest(n => n + 1);
  }, []);
  const actionFailed = useCallback((error: unknown) => {
    recheckRights(error);
    fail(error);
  }, [fail, recheckRights]);
  const act = (action: () => Promise<void>) => hubState.act(async () => {
    try {
      await action();
    } catch (error) {
      recheckRights(error);
      if (error instanceof Problem && (error.status === 409 || error.status === 412)) refresh();
      throw error;
    }
  });
  const loggedIn = hubState.info?.logged_in === true;
  const person = loggedIn && Boolean(hubState.info?.person);
  // A list obtained before the latest login change must not grant permissions.
  const scope = JSON.stringify([hubState.info?.logged_in, owner, hubState.info?.person]);
  const [ok, setOk] = useState(false);
  const [listRequest, setListRequest] = useState(0);
  const [listFailed, setListFailed] = useState(false);
  const [list, setList] = useState<{ scope: string; rows: MeetSummary[] } | null>(null);
  const [choices, setChoices] = useState<{ scope: string; rows: IdMeetChoice[] } | null>(null);
  const meets = list?.scope === scope ? list.rows : null;
  const idMeets = choices?.scope === scope ? choices.rows : null;
  // Publicera and Dra tillbaka have rights of their own (PLAN-19, PLAN-24): the Arrangör
  // publishes only with Får publicera at the meet, and only Administratör withdraws.
  const mine = !loggedIn || meet === null ? undefined : meets?.find((summary) => summary.meet.id === meet);
  const planner = owner || mine?.may_plan === true;
  const mayPublish = owner || mine?.may_publish === true;
  const mayWithdraw = owner || mine?.may_withdraw === true;
  const [draft, setDraft] = useState<Draft | null>(null);
  // A failed reread applies to the shared draft. Changing tabs must
  // not make the same old copy writable. A successful GET replaces it.
  const [unverified, setUnverified] = useState<Draft | null>(null);
  const stale = draft !== null && unverified === draft;
  const admin = planner && home?.here === true && !changed && !stale;
  const warning = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!stale || !warning.current) return;
    warning.current.focus({ preventScroll: true });
    warning.current.scrollIntoView({ block: "center" });
  }, [stale, route.page]);
  const [check, setCheck] = useState<Check | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [reviewedRevision, setReviewedRevision] = useState<number | null>(null);
  const reviewResult = useRef<HTMLParagraphElement>(null);
  // A second planner can save between GET draft and GET check (#733).
  // An absent result must not turn into a successful check with no findings.
  const mismatch = draft && check && check.revision !== draft.revision;
  const findings = draft && check && !mismatch ? check.findings ?? [] : null;
  const withCheck = route.page === "data" || route.page === "graf" || route.page === "versioner";
  const updated = withCheck && findings !== null && reviewedRevision === draft?.revision;
  useEffect(() => {
    // Restore keyboard focus after the retry button disappears. Do not
    // interrupt a planner who has already moved on to editing a cell.
    if (updated && document.activeElement === document.body) reviewResult.current?.focus();
  }, [updated, reviewedRevision]);
  useEffect(() => { setReviewedRevision(null); }, [route.page]);
  const [versions, setVersions] = useState<Version[] | null>(null);
  // A newer version (or a withdrawal) witnessed in Drift invalidates this
  // list, even if contact drops or the planner moves between tabs. Only a
  // fresh list can clear the discrepancy. Never replace an unfinished draft.
  const freshNow = hubState.nowStatus === "ready" && hubState.now
    && Number.isSafeInteger(hubState.now.version) && hubState.now.version > 0 ? hubState.now : null;
  const current = freshNow?.meet_id === meet ? freshNow : null;
  const listed = versions?.find(v => v.number === current?.version);
  const mismatchInDrift = !!(versions && current && (!listed || (current.withdrawn && !listed.withdrawn)));
  const [obsolete, setObsolete] = useState<Version[] | null>(null);
  useEffect(() => {
    if (mismatchInDrift) setObsolete(versions);
  }, [mismatchInDrift, versions]);
  const outdated = mismatchInDrift || (versions !== null && versions === obsolete);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [stations, setStations] = useState<StationProposal[] | "unavailable" | null>(null);
  const [changedOffer, setChangedOffer] = useState<string | null>(null);
  const [decisionNotice, setDecisionNotice] = useState<DecisionNotice | null>(null);
  const [busy, setBusy] = useState(false);

  const tell = useCallback(
    (text: string, good = false) => {
      say(text);
      setOk(good);
    },
    [say],
  );

  const lastRead = useRef(0);
  const readVersions = useCallback(
    async (id: string) => {
      const request = ++lastRead.current;
      setCheck(null);
      setCheckFailed(false);
      try {
        const [checked, listed, proposed] = await Promise.all([planning.check(id), planning.versions(id), planning.proposals(id)]);
        if (request !== lastRead.current) return;
        setCheck(checked);
        setVersions(listed);
        setProposals(proposed);
      } catch (error) {
        if (request !== lastRead.current) return;
        setCheckFailed(true);
        fail(error);
      }
    },
    [fail],
  );

  // Only an explicit choice fetches a different draft. Never replay a
  // decision. Data keeps local edits and checks their targets on refresh.
  const review = async () => {
    if (!meet || !draft || busy) return;
    const request = ++lastRead.current;
    setBusy(true);
    tell("");
    try {
      const fresh = await planning.draft(meet);
      if (request !== lastRead.current) return;
      setDraft(fresh);
      setReviewedRevision(fresh.revision);
      await readVersions(meet);
    } catch (error) {
      if (request === lastRead.current) fail(error);
    } finally {
      setBusy(false);
    }
  };

  // The list says which meets the one logged in may plan, so it is read on every page.
  useEffect(() => {
    let active = true;
    setList(null);
    setChoices(null);
    setListFailed(false);
    const failed = (error: unknown) => {
      if (!active) return;
      setListFailed(true);
      fail(error);
    };
    void planning.meets().then(rows => {
      if (active) setList({ scope, rows });
    }, failed);
    if (person && meet === null) {
      void planning.idMeets().then(rows => {
        if (active) setChoices({ scope, rows });
      }, failed);
    }
    return () => { active = false; };
  }, [scope, person, meet, fail, listRequest]);

  useEffect(() => {
    if (meet === null) return;
    let active = true;
    setDraft(null);
    setCheck(null);
    setVersions(null);
    setProposals(null);
    setChangedOffer(null);
    setDecisionNotice(null);
    void (async () => {
      try {
        const found = await planning.draft(meet);
        if (!active) return;
        setDraft(found);
        await readVersions(meet);
      } catch (error) {
        if (active) fail(error);
      }
    })();
    return () => { active = false; };
  }, [meet, readVersions, fail]);

  // H28. Read the outside only on Versioner and refresh it after a decision.
  useEffect(() => {
    setStations(null);
    if (!meet || route.page !== "versioner" || !versions) return;
    let active = true;
    void planning.stationProposals(meet).then(
      (items) => { if (active) setStations(items.filter((p) => p.meet === meet)); },
      (error) => {
        if (!active) return;
        // A Hub without H28 still serves the ordinary drift changes.
        setStations(error instanceof Problem && error.status === 404 ? [] : "unavailable");
      },
    );
    return () => { active = false; };
  }, [meet, route.page, versions]);

  // The hub name may arrive after the draft. Prefer the selected plan's title.
  useEffect(() => {
    if (draft) document.title = tr("{0} · Planering", draft.meet.name);
  }, [draft, hubState.info?.name, language]);

  const navigate = useCallback(
    (href: string) => {
      const target = new URL(href, window.location.origin);
      if (!isOwn(target.pathname)) {
        window.location.assign(href);
        return;
      }
      window.history.pushState(null, "", href);
      setPath(target.pathname);
      tell("");
      window.scrollTo(0, 0);
    },
    [tell, setPath],
  );

  const reloadList = () => {
    // Invalidate both answers. A meet in ID may now be linked to a plan.
    tell("");
    setList(null);
    setChoices(null);
    setListFailed(false);
    setListRequest(n => n + 1);
  };

  const onPublish = async (note: string) => {
    if (!admin || !mayPublish || !meet || !draft || busy || !check || outdated || check.revision !== draft.revision) return;
    setOk(false);
    setDecisionNotice(null);
    setBusy(true);
    let published: Version | null = null;
    await act(async () => {
      try {
        published = await planning.publish(meet, check.revision, note);
      } catch (error) {
        // The new version may already exist when its reply is lost. Refresh
        // history below, but never infer authorship from the next number.
        const reason = error instanceof Problem && (error.status === 0 || error.status >= 500)
          ? new Problem(tr("Publiceringen kunde inte bekräftas. Kontrollera vad som har publicerats innan du försöker igen."), error.status)
          : await reviewConflict(error, meet, setDraft);
        if (reason instanceof Problem) setDecisionNotice({ area: "publish", message: reason.message });
        throw reason;
      }
    });
    if (published) tell(tr("Version {0} är publicerad.", (published as Version).number), true);
    await readVersions(meet);
    setBusy(false);
  };

  // These choices all belong to a particular check. Never resubmit the
  // request against a newer draft, even if the same question remains.
  const decide = async (
    area: DecisionNotice["area"],
    save: (id: string, revision: number) => Promise<Draft | void>,
    success: string,
  ) => {
    if (!admin || busy || !meet || !draft || draft.meet.id !== meet || draft.revision !== check?.revision) return;
    setBusy(true);
    setOk(false);
    setChangedOffer(null);
    setDecisionNotice(null);
    let done = false;
    await act(async () => {
      try {
        const updated = await save(meet, draft.revision);
        if (updated) setDraft(updated);
        done = true;
      } catch (error) {
        const reason = await reviewConflict(error, meet, setDraft);
        if (reason instanceof Problem && (reason.status === 409 || reason.status === 412)) {
          setDecisionNotice({ area, message: reason.message });
        }
        throw reason;
      }
    });
    if (done) tell(success, true);
    await readVersions(meet);
    setBusy(false);
  };

  const onDoubleTrack = (question: DoubleTrackQuestion, double: boolean) => decide(
    "control",
    (id, revision) => planning.doubleTrack(id, question.section, { revision, double, fingerprint: question.fingerprint }),
    double ? tr("Sträckan är dubbelspårig i utkastet.") : tr("Sträckan förblir enkelspårig. Frågan kommer tillbaka om tågen på den ändras."),
  );

  const onLetStand = (deviation: Deviation, stand: boolean) => decide(
    "deviations",
    (id, revision) => stand ? planning.letStand(id, deviation, revision) : planning.takeBack(id, deviation, revision),
    stand ? tr("Avvikelsen står kvar. Den kommer tillbaka om tåget ändras där.") : tr("Avvikelsen är tillbaka att granska."),
  );

  const onAnswer = (proposal: string, take: boolean) => decide(
    "proposals",
    async (id, revision) => {
      if (take) return planning.take(id, proposal, revision);
      await planning.reject(id, proposal, revision);
    },
    take ? tr("Förslaget är med i utkastet till nästa version.") : tr("Förslaget är avslaget."),
  );

  // Dra tillbaka (PLAN-18): the version stays, but can no longer be run.
  const onWithdraw = async (number: number) => {
    if (!meet) return;
    setDecisionNotice(null);
    setBusy(true);
    let done = false;
    await act(async () => {
      await planning.withdraw(meet, number);
      done = true;
    });
    if (done) tell(tr("Version {0} är tillbakadragen. Den kan inte längre startas eller tas i drift.", number), true);
    await readVersions(meet);
    setBusy(false);
  };

  const onStation = async (proposal: StationProposal, take: boolean) => {
    if (!admin || busy || !draft || !meet || proposal.meet !== meet ||
        draft.meet.id !== meet || draft.revision !== check?.revision) return;
    setDecisionNotice(null);
    setBusy(true);
    let done = false;
    await act(async () => {
      try {
        if (take) setDraft(await planning.takeStation(meet, proposal.id, draft.revision));
        else await planning.rejectStation(meet, proposal.id, draft.revision);
        done = true;
        setChangedOffer(null);
      } catch (error) {
        throw await reviewConflict(error, meet, (fresh) => {
          setDraft(fresh);
          setChangedOffer(proposal.id);
        });
      }
    });
    if (done) tell(take
      ? tr("Stationen är kopplad i utkastet. Granska spåren i Data före publicering.")
      : tr("Stationsförslaget är avslaget."), true);
    await readVersions(meet);
    setBusy(false);
  };

  const message = (
    <p id="message" className={"meddelande" + (ok ? " ok" : "")} role="alert">
      {hubState.message}
    </p>
  );
  return (
    <TokensUrl.Provider value={hubState.info?.tokens_url ?? null}>
      <Sidhuvud language={language} selectLanguage {...hubState.header({ current: route.page === "traffar" ? "/planering" : `/planering/${encodeURIComponent(route.meet)}/${route.page}`, viewed: meet, navigate })} />
      <main id="innehall" className="planering">
        {meet && person && !owner && listFailed && (
          <section className="att-kolla" aria-label={tr("Behörighet för träffen")}>
            <p role="status">{tr("Det gick inte att kontrollera din behörighet för träffen. Du kan läsa under tiden.")}</p>
            <button type="button" onClick={reloadList}>{tr("Kontrollera behörigheten igen")}</button>
          </section>
        )}
        {stale && route.page !== "bana" && (
          <p id="unverified" ref={warning} tabIndex={-1} className="kort varning" role="status">
            {tr("Det gick inte att hämta utkastet efter ditt senaste försök. Du kan läsa den gamla kopian. Ladda om sidan för att se det aktuella underlaget.")}
          </p>
        )}
        {changed && <p className="kort varning" role="status">{tr("Träffens hem har ändrats. Dina osparade ändringar visas bara här. Anteckna dem innan du laddar om sidan.")}</p>}
        {meet && !home && <p role="status">{tr("Kontrollerar träffens hem. Du kan läsa under tiden.")}</p>}
        {meet && home && !home.here && <p className="kort varning" role="status">{tr("Träffens hem är")} {home.hub_name}{tr(". Här kan du läsa. Gör ändringar och publicera där.")}</p>}
        {draft && withCheck && (mismatch || checkFailed) && (
          <section className="att-kolla" id="check-review" aria-label={tr("Granska utkastet")}>
            <p role="status">
              {mismatch ? <><b>{tr("Utkastet har ändrats.")}</b> {tr("Du ser revision")} {draft.revision}{tr(". Trafikkontrollen gäller revision")} {check.revision}.</>
                : <><b>{tr("Trafikkontrollen saknas.")}</b> {tr("Det gick inte att läsa in alla uppgifter för revision")} {draft.revision}.</>}
              {route.page === "data" && admin && tr(" Dina osparade ändringar ligger kvar när du hämtar utkastet.")}
            </p>
            <button type="button" disabled={busy || changed} onClick={() => void review()}>{tr("Hämta utkast och kontroll")}</button>
          </section>
        )}
        {updated && (
          <p ref={reviewResult} id="check-reviewed" className="kort" tabIndex={-1} role="status">
            {tr("Granska revision")} {reviewedRevision}{tr(". Trafikkontrollen gäller nu samma utkast.")}
          </p>
        )}
        {route.page === "traffar" && asked.koppla === "pi" && <ValjTraff withId={hubState.info?.id_login ?? false} />}
        {route.page === "traffar" && <TraffarPage key={scope} admin={owner} person={person} idMeets={idMeets}
          meets={meets} now={freshNow} navigate={navigate} failed={listFailed} reload={reloadList} onFail={actionFailed} />}
        {route.page === "data" && (
          <DataPage
            onPending={onPending}
            admin={admin}
            meet={route.meet}
            draft={draft}
            onUnavailable={() => setUnverified(draft)}
            initialBlocks={asked.block ? asked.block.split(",") : undefined}
            initialSearch={asked.sok ?? undefined}
            initialFinding={asked.block === "calls" && asked.fynd ? { id: asked.fynd, revision: asked.revision } : undefined}
            findings={findings}
            lineVisits={findings ? check?.line_visits : undefined}
            versions={versions}
            onDraft={(next) => {
              setDraft(next);
              void readVersions(route.meet);
            }}
            onTell={tell}
            onFail={actionFailed}
          />
        )}
        {route.page === "bana" && message}
        {route.page === "bana" && (
          <BanaPage
            stale={stale}
            onUnavailable={() => setUnverified(draft)}
            refreshHome={refresh}
            admin={admin}
            meet={route.meet}
            draft={draft}
            onDraft={(next) => {
              setDraft(next);
              void readVersions(route.meet);
            }}
            onTell={tell}
            onFail={actionFailed}
          />
        )}
        {route.page === "graf" && (
          <GrafPage draft={draft} findings={findings} revision={asked.revision} findingId={asked.fynd}
            lineVisits={findings ? check?.line_visits : undefined} />
        )}
        {route.page === "klockan" && (
          <KlockanPage
            language={language}
            admin={admin}
            meet={route.meet}
            draft={draft}
            onDraft={(next) => {
              setDraft(next);
              void readVersions(route.meet);
            }}
            onTell={tell}
            onFail={actionFailed}
          />
        )}
        {route.page === "forarna" && (
          <ForarnaPage
            language={language}
            stale={stale}
            onPending={onPending}
            onUnavailable={() => setUnverified(draft)}
            admin={admin}
            meet={route.meet}
            draft={draft}
            onDraft={(next) => {
              setDraft(next);
              void readVersions(route.meet);
            }}
            onTell={tell}
            onFail={actionFailed}
          />
        )}
        {route.page === "versioner" && (
          <VersionerPage
            admin={admin}
            key={JSON.stringify([scope, planner, mayPublish, mayWithdraw, home?.here])}
            home={home}
            planner={planner}
            mayReclaim={owner}
            onSyncError={actionFailed}
            mayPublish={admin && mayPublish}
            mayWithdraw={admin && mayWithdraw}
            meet={route.meet}
            now={current}
            lastKnown={hubState.nowStatus === "stale" ? hubState.now : null}
            dispatcher={hubState.admin && !!current}
            outdated={outdated}
            onOutdated={setObsolete}
            onReview={() => void review()}
            draft={draft}
            check={check}
            versions={versions}
            busy={busy}
            onPublish={note => void onPublish(note)}
            proposals={proposals}
            stations={stations}
            changedOffer={changedOffer}
            decisionNotice={decisionNotice}
            onStation={(proposal, take) => void onStation(proposal, take)}
            onTake={(id) => void onAnswer(id, true)}
            onReject={(id) => void onAnswer(id, false)}
            onWithdraw={(number) => void onWithdraw(number)}
            onDoubleTrack={(question, double) => void onDoubleTrack(question, double)}
            onLetStand={(deviation) => void onLetStand(deviation, true)}
            onTakeBack={(deviation) => void onLetStand(deviation, false)}
          />
        )}
        {route.page !== "bana" && message}
      </main>
    </TokensUrl.Provider>
  );
}
