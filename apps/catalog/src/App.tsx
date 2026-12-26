import { AccountMenu, AppSwitcher, hostedLinks, BottomNav, Header, linkClick, type App as SwitcherApp, type Navigate } from "@trainmeet/design";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { api, EXPORT_HREF, idLoginHref, workIn, type Account, type AppKey, type CatalogVersion, type FleetChoice, type Session } from "./api";
import { storeLanguage, text, type Language, type TextKey } from "./i18n";
import { MeetsIcon, TapIcon, VehiclesIcon } from "./icons";
import { BatchPage } from "./BatchPage";
import { Dialog, isOwner, type Ctx } from "./common";
import { ImportPage } from "./ImportPage";
import { LabelsPage } from "./LabelsPage";
import { LendPage } from "./LendPage";
import { PhotoFlowPage } from "./PhotoFlow";
import { PlacesPage } from "./PlacesPage";
import { ProposalPage, PrototypePage, PrototypesPage, ReviewQueuePage } from "./PrototypesPage";
import { SearchPage } from "./SearchPage";
import { TagPage } from "./TagPage";
import { TapPage } from "./TapPage";
import { MeetsPage, TripPage } from "./TripsPage";
import { nextAfterLogin, PATHS, routeFor, tabOf, type Page, type Route } from "./routes";
import { VehicleCardPage } from "./VehicleCard";
import { VehicleFormPage } from "./VehicleForm";
import { VehiclesPage } from "./VehiclesPage";

export type T = (key: TextKey, vars?: Record<string, string | number>) => string;

/** The other TrainMeet apps, with links on the hosted installation. */
const PRODUCTS: Record<AppKey, string> = { hub: "HUB", tkl: "TKL", cad: "CAD", catalog: "CATALOG", driver: "LOKFÖRAREN", id: "ID" };

/** With the person's apps from ID, only those they have something in (KONTO-38, ID11). */
export function switcherApps(t: T, host: string, apps?: AppKey[] | null): SwitcherApp[] {
  const all = everyApp(t, host, apps?.includes("driver"));
  if (!apps?.length) return all;
  const shown = new Set(apps.map((app) => PRODUCTS[app]));
  return all.filter((app) => shown.has(app.product));
}

/** Hjälp och fel is TrainMeet ID's page, with this app, the page and the version (KONTO-06). */
export function helpHref(helpUrl: string, path: string, version: CatalogVersion | null | undefined): string {
  const built = version ? [version.version, version.commit?.slice(0, 7)].filter(Boolean).join(" · ") : "";
  return `${helpUrl}?${new URLSearchParams({ app: "catalog", sida: path, version: built })}`;
}

function everyApp(t: T, host: string, driver?: boolean): SwitcherApp[] {
  const at = hostedLinks(host);
  return [
    { product: "HUB", label: "TrainMeet Hub", what: t("appHub"), href: at("hub") },
    { product: "TKL", label: "TrainMeet TKL", what: t("appTkl"), href: at("tkl") },
    { product: "CAD", label: "TrainMeet CAD", what: t("appCad"), href: at("cad") },
    { product: "CATALOG", label: "TrainMeet Catalog", what: t("appCatalog") },
    { product: "TMBOX", label: "TMBox", what: t("appTmbox") },
    { product: "LOKFÖRAREN", label: "Lokföraren", what: t("appDriver"), href: driver ? at("driver") : undefined },
    { product: "ID", label: "TrainMeet ID", what: t("appId"), href: at("id") },
  ];
}

const TITLES: Record<Page, TextKey> = {
  vehicles: "vehicles",
  newVehicle: "newTitle",
  newPhoto: "photoTitle",
  newBatch: "batchTitle",
  batch: "batchTitle",
  labels: "labelsCrumb",
  importFiles: "importTitle",
  vehicle: "cardEyebrow",
  editVehicle: "edit",
  lend: "lendTitle",
  places: "places",
  meets: "meets",
  meet: "meetTitle",
  prototypes: "prototypes",
  prototype: "prototypes",
  newPrototype: "protoNewTitle",
  changePrototype: "protoChangeTitle",
  searchPrototype: "searchTitle",
  reviewQueue: "protoQueueTitle",
  tap: "tapTitle",
  login: "logIn",
  help: "help",
  tag: "tagTitle",
  missing: "notFound",
};

export type ShellProps = {
  page: Page;
  id?: string;
  language: Language;
  host: string;
  session: Session | null;
  version: CatalogVersion | null;
  offline: boolean;
  checking?: boolean;
  logoutUnknown?: "id" | "trial";
  onCheckSession?: () => void;
  navigate?: Navigate;
  replace?: Navigate;
  onLanguage?: () => void;
  onLogOut?: () => void;
  onLogIn?: (account: Account) => Promise<boolean>;
  trialAccounts?: Account[] | null;
  /** The address's query, for the login page: ?next= and ?inloggning=fel. */
  search?: string;
  /** The page's address, for Hjälp och fel (KONTO-06). */
  path?: string;
  /** False shows the empty fleet without fetching (tests of the shell). */
  fleet?: boolean;
  /** The fleets the person can work in: their own first, then the shared ones (CAT-50). */
  fleets?: FleetChoice[] | null;
  /** The fleet the person works in now: null for their own (#49). */
  working?: string | null;
  /** Work in another fleet, on the same page (a tag in it was tapped). */
  onWorkIn?: (owner: string | null) => void;
  onRetryFleets?: () => void;
  /** Read the shared fleets again, with the ones known left until the answer has come. */
  onAskFleets?: () => void;
  onHold?: (unsaved: boolean) => void;
  /** Asked to leave a page where something is not saved: waits for Lämna or Stanna kvar. */
  leaving?: boolean;
  onLeave?: (yes: boolean) => void;
  /** The fleet one worked in until its sharing ended, for the line that says so. */
  ended?: string | null;
  /** Choose a fleet in the picker: its list opens. */
  onChooseFleet?: (owner: string | null) => void;
};

/** The fleet worked in now, if it is someone else's: shared with the person, or a club's. */
function otherFleet(props: ShellProps): FleetChoice | null {
  if (!props.working) return null;
  return props.fleets?.find((f) => f.owner === props.working) ?? null;
}

/** Everything on the screen, from the state. No fetching here, so it can be rendered in tests. */
export function Shell(props: ShellProps) {
  const { page, language, host, session, version, offline, navigate } = props;
  // The same function until the language changes: the pages read again when it does.
  const t = useCallback<T>((key, vars) => text(language, key, vars), [language]);
  const account = session?.account ?? null;
  const tab = (target: keyof typeof PATHS, label: TextKey, icon?: ReactElement) => ({
    href: PATHS[target],
    label: t(label),
    current: tabOf(page) === target,
    icon,
  });

  return (
    <>
      <a className="tm-hoppa" href="#innehall">
        {t("skip")}
      </a>
      <Header
        product="CATALOG"
        productLabel={t("product")}
        place={host}
        home={PATHS.vehicles}
        navLabel={t("mainNav")}
        tabs={[tab("vehicles", "vehicles"), tab("meets", "meets"), tab("prototypes", "prototypes")]}
        navigate={navigate}
      >
        <AppSwitcher
          apps={switcherApps(t, host, session?.apps)}
          current="CATALOG"
          title={t("switcher")}
          sameAccount={t("sameAccount")}
          buttonLabel={t("switcherButton")}
          comingLabel={t("coming")}
        />
        {account ? (
          <AccountMenu
            name={account.name}
            initials={account.initials}
            detail={session?.login === "trial" ? t("trialDetail") : t("idDetail")}
            buttonLabel={t("accountButton", { name: account.name })}
          >
            {(close) => (
              <>
                {session?.tokens_url && session.tokens != null ? (
                  // Saldot i kontomenyn (TOKEN-01): Tokens in TrainMeet ID, where one buys more.
                  <a id="tokens" href={session.tokens_url}>
                    {t("tokens", { n: session.tokens.toLocaleString(language === "en" ? "en-GB" : "sv-SE") })}
                  </a>
                ) : null}
                {/* Kontoexport (CAT-188): everything in the person's own fleet, as one ZIP. */}
                <a id="hamta-allt" href={EXPORT_HREF} download onClick={() => close()}>
                  {t("exportAll")}
                </a>
                {session?.help_url ? (
                  <a href={helpHref(session.help_url, props.path ?? PATHS.vehicles, props.version)}>{t("help")}</a>
                ) : (
                  <a
                    href={PATHS.help}
                    onClick={(event) => {
                      linkClick(navigate, PATHS.help)(event);
                      close();
                    }}
                  >
                    {t("help")}
                  </a>
                )}
                <button
                  type="button"
                  className="neutral"
                  onClick={() => {
                    close();
                    props.onLogOut?.();
                  }}
                >
                  {t("logOut")}
                </button>
              </>
            )}
          </AccountMenu>
        ) : (
          <a className="tm-knapp" href={PATHS.login} onClick={linkClick(navigate, PATHS.login)}>
            {t("logIn")}
          </a>
        )}
      </Header>

      <main id="innehall" className="cat-sida" tabIndex={-1}>
        {offline ? (
          <div className="tm-kort cat-tomt cat-kontakt">
            <h1>{t("offline")}</h1>
            <p role="alert">{props.logoutUnknown === "id" ? t("logoutIdUnknown") : props.logoutUnknown ? t("logoutUnknown") : t("internet")}</p>
            {props.logoutUnknown && <p>{t("internet")}</p>}
            <button type="button" className="tm-knapp primar" aria-disabled={props.checking}
              onClick={props.checking ? undefined : props.onCheckSession}>
              {t("checkSession")}
            </button>
            <p role="status">{props.checking ? t("checkingSession") : ""}</p>
          </div>
        ) : session === null ? (
          <p className="cat-laddar">{t("loading")}</p>
        ) : (
          <>
            {otherFleet(props) ? (
              <p className="tm-kort cat-annans" role="status">
                <span>{t("inFleet", { title: otherFleet(props)?.title ?? "" })}</span>
                <button type="button" className="tm-knapp" onClick={() => props.onWorkIn?.(null)}>
                  {t("toOwnFleet")}
                </button>
              </p>
            ) : null}
            {props.ended && !otherFleet(props) ? (
              <p className="tm-kort cat-annans" role="status">
                <span>{t("fleetEnded", { title: props.ended })}</span>
              </p>
            ) : null}
            <PageContent {...props} t={t} account={account} />
            <Dialog open={props.leaving === true} title={t("leaveTitle")} onClose={() => props.onLeave?.(false)}>
              <p>{t("leaveText")}</p>
              <div className="cat-dialogknappar">
                <button type="button" className="tm-knapp" onClick={() => props.onLeave?.(true)}>
                  {t("leaveYes")}
                </button>
                <button type="button" className="tm-knapp primar" onClick={() => props.onLeave?.(false)}>
                  {t("leaveNo")}
                </button>
              </div>
            </Dialog>
          </>
        )}
      </main>

      <footer className="cat-fot">
        <span>
          {t("product")} · {t("version", { version: version?.version ?? "…" })}
          {version?.pr ? (
            <>
              {" · "}
              <a href={`https://github.com/beahead-ab/trainmeet/pull/${version.pr}`}>{t("change", { pr: version.pr })}</a>
            </>
          ) : version && !version.commit ? (
            ` · ${t("localBuild")}`
          ) : null}
          {version?.commit ? <span className="tm-mono"> · {version.commit.slice(0, 7)}</span> : null}
        </span>
        <button type="button" className="cat-sprak" lang={language === "sv" ? "en" : "sv"} aria-label={t("otherLanguageLabel")} onClick={props.onLanguage}>
          {t("otherLanguage")}
        </button>
      </footer>

      <BottomNav
        label={t("phoneNav")}
        items={[tab("vehicles", "vehicles", <VehiclesIcon />), tab("tap", "tap", <TapIcon />), tab("meets", "meets", <MeetsIcon />)]}
        navigate={navigate}
      />
    </>
  );
}

/** One fleet at a time (CAT-50): the person's own, or one shared with them. */
function FleetPicker(props: ShellProps & { t: T }) {
  const { t, fleets } = props;
  if (!fleets || fleets.length < 2) return null;
  return (
    <div className="cat-vagnparksval">
      <label htmlFor="vagnpark">{t("chooseFleet")}</label>
      <select id="vagnpark" value={props.working ?? fleets[0]?.owner ?? ""} onChange={(event) => props.onChooseFleet?.(event.target.value === fleets[0]?.owner ? null : event.target.value)}>
        {fleets.map((choice) => (
          <option key={choice.owner} value={choice.owner}>
            {choice.title}
          </option>
        ))}
      </select>
    </div>
  );
}

function Empty({ title, detail }: { title: string; detail?: string }) {
  return (
    <section className="tm-kort cat-tomt">
      <p className="cat-tomt-rubrik">{title}</p>
      {detail ? <p>{detail}</p> : null}
    </section>
  );
}

function PageContent(props: ShellProps & { t: T; account: Account | null }) {
  const { page, t, account, navigate, id, language } = props;
  const loginLink = (
    <a className="tm-knapp primar" href={PATHS.login} onClick={linkClick(navigate, PATHS.login)}>
      {t("logIn")}
    </a>
  );
  const other = otherFleet(props);
  const ctx: Ctx = {
    t,
    language,
    navigate,
    replace: props.replace,
    // Until the fleets are known, someone else's fleet is only looked at.
    right: props.working ? (other?.right ?? "view") : "owner",
    fleetTitle: other?.title,
    shareUrl: props.working ? (other?.share_url ?? null) : (props.session?.share_url ?? null),
    workIn: props.onWorkIn,
    hold: props.onHold,
    askFleets: props.working ? props.onAskFleets : undefined,
    fleets: props.fleets,
    tokens: props.session?.tokens ?? null,
    tokensUrl: props.session?.tokens_url ?? null,
  };
  const fleetPages: Page[] = ["newVehicle", "newPhoto", "newBatch", "batch", "labels", "importFiles", "vehicle", "editVehicle", "lend", "places", "meets", "meet"];
  if (fleetPages.includes(page) && !account) {
    return (
      <section className="tm-kort cat-tomt">
        <p className="cat-tomt-rubrik">{t("loginForFleet")}</p>
        {loginLink}
      </section>
    );
  }
  if (page === "vehicles" && account && props.fleet !== false)
    return (
      <>
        <FleetPicker {...props} t={t} />
        <VehiclesPage key={props.working ?? "egen"} ctx={ctx} account={account} />
      </>
    );
  switch (page) {
    case "newVehicle":
      return <VehicleFormPage ctx={ctx} />;
    case "newPhoto":
      return <PhotoFlowPage key={props.working ?? "egen"} ctx={ctx} />;
    case "newBatch":
    case "batch":
      // A new batch gets the address of its own once its photos are sent, and opens from there
      // (CAT-147): with ?fanns= when some of them were drafts already (CAT-149).
      return <BatchPage key={`${props.working ?? "egen"}-${id ?? "ny"}`} ctx={ctx} id={id} />;
    case "labels":
      // Skriv ut QR-etiketter (CAT-184): the tags are the owner's (CAT-46).
      return <LabelsPage key={props.working ?? "egen"} ctx={ctx} />;
    case "importFiles":
      // Importera från Tellurian (CAT-186): each file a draft that the owner approves.
      return <ImportPage key={props.working ?? "egen"} ctx={ctx} />;
    case "vehicle":
      return <VehicleCardPage key={id} ctx={ctx} id={id ?? ""} />;
    case "editVehicle":
      return <VehicleFormPage key={id} ctx={ctx} id={id} />;
    case "lend":
      return <LendPage ctx={ctx} id={id ?? ""} />;
    case "places":
      return <PlacesPage ctx={ctx} />;
    case "tag":
      return <TagPage key={id} ctx={ctx} uid={id ?? ""} account={account} retryFleets={props.onRetryFleets} />;
    case "vehicles":
      return (
        <>
          {account ? <p className="tm-overrubrik">{t("fleetOf", { name: account.name })}</p> : null}
          <h1>{t("vehicles")}</h1>
          {account ? (
            <Empty title={t("fleetEmpty")} detail={t("fleetEmptyDetail")} />
          ) : (
            <section className="tm-kort cat-tomt">
              <p className="cat-tomt-rubrik">{t("fleetLoggedOut")}</p>
              {loginLink}
            </section>
          )}
        </>
      );
    case "meets":
    case "meet":
      // The meets are the owner's own, and the trip moves the vehicles (CAT-174, CAT-182).
      if (!isOwner(ctx))
        return (
          <>
            <h1>{t("meets")}</h1>
            <Empty title={t("meetsOwnerOnly")} />
          </>
        );
      return page === "meets" ? (
        <MeetsPage key={props.working ?? "egen"} ctx={ctx} />
      ) : (
        <TripPage key={id} ctx={ctx} id={id ?? ""} simulated={props.session?.simulated_tags ?? false} />
      );
    case "prototypes":
    case "prototype":
    case "newPrototype":
    case "changePrototype":
    case "searchPrototype":
    case "reviewQueue":
      // Förebildskatalogen (#53): shared by everyone who is logged in (CAT-155).
      if (!account)
        return (
          <section className="tm-kort cat-tomt">
            <p className="cat-tomt-rubrik">{t("protoLoginFirst")}</p>
            {loginLink}
          </section>
        );
      if (page === "prototype") return <PrototypePage key={id} ctx={ctx} id={id ?? ""} />;
      if (page === "newPrototype") return <ProposalPage ctx={ctx} />;
      if (page === "changePrototype") return <ProposalPage key={id} ctx={ctx} id={id ?? ""} />;
      if (page === "searchPrototype") return <SearchPage key={id ?? "ny"} ctx={ctx} id={id} />;
      if (page === "reviewQueue") return <ReviewQueuePage ctx={ctx} />;
      return <PrototypesPage ctx={ctx} />;
    case "tap":
      return <TapPage ctx={ctx} account={account} simulated={props.session?.simulated_tags ?? false} />;
    case "help":
      return (
        <>
          <h1>{t("help")}</h1>
          <p>{t("internet")}</p>
          {props.session?.help_url ? (
            <p>
              <a className="tm-knapp primar" href={helpHref(props.session.help_url, PATHS.help, props.version)}>
                {t("helpInId")}
              </a>
            </p>
          ) : (
            <Empty title={t("helpText")} />
          )}
        </>
      );
    case "login":
      return <LoginPage {...props} />;
    case "missing":
      return (
        <>
          <h1>{t("notFound")}</h1>
          <p>
            <a href={PATHS.vehicles} onClick={linkClick(navigate, PATHS.vehicles)}>
              {t("toVehicles")}
            </a>
          </p>
        </>
      );
  }
}

function LoginPage({ t, session, account, trialAccounts, onLogIn, search = "", language }: ShellProps & { t: T; account: Account | null }) {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (session?.login !== "trial") {
    // TrainMeet ID (#66): the browser goes to ID and comes back logged in, or with ?inloggning=fel.
    const cameBackFailed = new URLSearchParams(search).get("inloggning") === "fel";
    return (
      <>
        <h1>{t("logIn")}</h1>
        <section className="tm-kort cat-inloggning">
          {cameBackFailed ? (
            <p className="cat-fel" role="alert">
              {t("loginFailed")}
            </p>
          ) : null}
          {account ? <p>{t("loggedInAs", { name: account.name })}</p> : null}
          <p>{t("loginIdIntro")}</p>
          <a className="tm-knapp primar" href={idLoginHref(nextAfterLogin(search), language)}>
            {t("loginWithId")}
          </a>
        </section>
      </>
    );
  }
  return (
    <>
      <h1>{t("logIn")}</h1>
      <section className="tm-kort">
        <p>{t("loginTrialIntro")}</p>
        {account ? <p>{t("loggedInAs", { name: account.name })}</p> : null}
        <ul className="cat-provkonton">
          {(trialAccounts ?? []).map((trial) => (
            <li key={trial.id}>
              <button
                type="button"
                className={trial.id === account?.id ? "tm-knapp primar" : "tm-knapp"}
                disabled={busy}
                aria-pressed={trial.id === account?.id}
                onClick={async () => {
                  setBusy(true);
                  setFailed(false);
                  const ok = (await onLogIn?.(trial)) ?? false;
                  setBusy(false);
                  setFailed(!ok);
                }}
              >
                <span className="tm-konto" aria-hidden="true">
                  {trial.initials}
                </span>
                {trial.name}
              </button>
            </li>
          ))}
        </ul>
        {failed ? (
          <p className="cat-fel" role="alert">
            {t("loginFailed")}
          </p>
        ) : null}
      </section>
    </>
  );
}

/** The web app: reads the version and the session, and follows the address. */
export function App({ initialLanguage }: { initialLanguage: Language }) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [route, setRoute] = useState<Route>(() => routeFor(window.location.pathname + window.location.search));
  const page = route.page;
  const [session, setSession] = useState<Session | null>(null);
  // Undefined while loading, null after a failed read. A tag must check all pending fleets.
  const [fleets, setFleets] = useState<FleetChoice[] | null>();
  const [fleetAttempt, setFleetAttempt] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [version, setVersion] = useState<CatalogVersion | null>(null);
  const [trialAccounts, setTrialAccounts] = useState<Account[] | null>(null);
  const [problem, setProblem] = useState<"connection" | "trial" | "id" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const moved = useRef(false);

  // What is written on the page and not saved, and where one is on the way to meanwhile.
  const unsaved = useRef(false);
  const here = useRef(window.location.pathname + window.location.search);
  const [leavingTo, setLeavingTo] = useState<string | null>(null);
  const hold = useCallback((on: boolean) => {
    unsaved.current = on;
  }, []);

  const navigate = useCallback((href: string) => {
    if (unsaved.current) {
      setLeavingTo(href);
      return;
    }
    here.current = href;
    setEnded(null);
    window.history.pushState(null, "", href);
    moved.current = true;
    setRoute(routeFor(href));
  }, []);

  const replace = useCallback((href: string) => {
    here.current = href;
    window.history.replaceState(null, "", href);
    setRoute(routeFor(href));
  }, []);

  useEffect(() => {
    const onPop = () => {
      const to = window.location.pathname + window.location.search;
      if (unsaved.current && to !== here.current) {
        // The browser's own Back has already changed the address: put it back, and ask.
        window.history.pushState(null, "", here.current);
        setLeavingTo(to);
        return;
      }
      here.current = to;
      setEnded(null);
      setRoute(routeFor(to));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    // CAT-41. Only read on retry, even when the previous request was a logout
    // whose reply was lost. Never repeat a write or display a cached account.
    let active = true;
    const request = new AbortController();
    const timer = window.setTimeout(() => request.abort(), 15_000);
    Promise.all([api.version(request.signal), api.session(request.signal)])
      .then(([v, s]) => {
        if (!active) return;
        if (!v?.version || !s?.login) throw new Error("Missing session or version");
        setVersion(v);
        setSession(s);
        setProblem(null);
        if (attempt && document.activeElement?.closest("#innehall")) {
          document.querySelector<HTMLElement>("#innehall")?.focus();
        }
      })
      .catch(() => {
        if (active) setProblem(previous => previous ?? "connection");
      })
      .finally(() => {
        clearTimeout(timer);
        request.abort();
        if (active) setChecking(false);
      });
    return () => {
      active = false;
      clearTimeout(timer);
      request.abort();
    };
  }, [attempt]);

  useEffect(() => {
    if (page === "login" && session?.login === "trial" && trialAccounts === null) {
      api.trialAccounts().then(setTrialAccounts, () => setTrialAccounts([]));
    }
  }, [page, session, trialAccounts]);

  const workingNow = useRef<string | null>(null);
  const known = useRef<FleetChoice[]>([]);
  const switchFleet = useCallback((owner: string | null) => {
    workIn(owner);
    workingNow.current = owner;
    setWorking(owner);
  }, []);

  const chooseFleet = useCallback(
    (owner: string | null) => {
      switchFleet(owner);
      navigate(PATHS.vehicles);
    },
    [navigate, switchFleet],
  );

  useEffect(() => {
    // The fleets shared with the person, from ID through Catalog (CAT-50). Without an answer
    // only the own: a fleet no longer shared is left at once (CAT-48).
    if (!session?.account) {
      setFleets(undefined);
      return;
    }
    const request = new AbortController();
    const timer = window.setTimeout(() => request.abort(), 15_000);
    let active = true;
    const keep = (found: FleetChoice[] | null) => {
      window.clearTimeout(timer);
      if (!active) return;
      setFleets(found);
      const now = workingNow.current;
      if (now && !found?.some((f) => f.owner === now)) {
        // Only an answer says that the sharing has ended: ID may just be out of reach.
        if (found) setEnded(known.current.find((f) => f.owner === now)?.title ?? null);
        switchFleet(null);
      }
      if (found) known.current = found;
    };
    api.fleets(request.signal).then(keep, () => keep(null));
    return () => {
      active = false;
      window.clearTimeout(timer);
      request.abort();
    };
  }, [session, switchFleet, fleetAttempt]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = `${text(language, TITLES[page])} · TrainMeet Catalog`;
  }, [language, page]);

  useEffect(() => {
    // After moving to another page, the screen reader starts at its heading (WCAG 2.4.3).
    if (moved.current) document.querySelector<HTMLElement>("#innehall")?.focus();
  }, [route]);

  return (
    <Shell
      page={page}
      id={route.id}
      language={language}
      host={window.location.host}
      session={session}
      version={version}
      offline={problem !== null}
      logoutUnknown={problem === "id" || problem === "trial" ? problem : undefined}
      checking={checking}
      onCheckSession={() => {
        setChecking(true);
        setAttempt(n => n + 1);
      }}
      navigate={navigate}
      replace={replace}
      trialAccounts={trialAccounts}
      search={window.location.search}
      path={window.location.pathname}
      fleets={fleets}
      working={working}
      onWorkIn={switchFleet}
      onRetryFleets={() => {
        setFleets(undefined);
        setFleetAttempt(n => n + 1);
      }}
      onHold={hold}
      leaving={leavingTo !== null}
      onLeave={(yes) => {
        setLeavingTo(null);
        if (!yes || leavingTo === null) return;
        unsaved.current = false;
        navigate(leavingTo);
      }}
      onAskFleets={() => setFleetAttempt(n => n + 1)}
      ended={ended}
      onChooseFleet={chooseFleet}
      onLanguage={() => {
        const next: Language = language === "sv" ? "en" : "sv";
        setLanguage(next);
        storeLanguage(next);
      }}
      onLogOut={() => {
        setSession(null);
        setFleets(null);
        switchFleet(null);
        const request = new AbortController();
        const timer = window.setTimeout(() => request.abort(), 15_000);
        api.logOut(request.signal).then((after) => {
          // Logged in with ID: ID logs out too, and sends the browser back here (KONTO-01).
          if (after.logout_url) window.location.assign(after.logout_url);
          else setSession(after);
        }, () => setProblem(session?.login ?? "connection")).finally(() => clearTimeout(timer));
      }}
      onLogIn={async (account) => {
        try {
          setSession(await api.trialLogIn({ account: account.id }));
          navigate(nextAfterLogin(window.location.search));
          return true;
        } catch {
          return false;
        }
      }}
    />
  );
}
