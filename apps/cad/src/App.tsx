import { libraryName } from "./display";
import { LanguageChoice, useLanguage } from "@trainmeet/design";
import { tr } from "./i18n";
// TrainMeet CAD's web app: the header and the pages from the state (Shell), and the state from
// CAD's API (App). Shell fetches nothing, so the tests can render it.
import { AccountMenu, AppSwitcher, hostedLinks, Header, linkClick, TokensUrl, type App as SwitcherApp, type Navigate } from "@trainmeet/design";
import { useCallback, useEffect, useRef, useState } from "react";
import { LatestRead } from "./latestRead";
import {
  api,
  ApiError,
  idLoginHref,
  SCALES,
  type Account,
  type AppKey,
  type CadVersion,
  type DrawingView,
  type EditOp,
  type Library,
  type LockMeasures,
  type LockProposal,
  type Module,
  type ModuleChange,
  type ModuleEvent,
  type ModuleList,
  type NewModule,
  type NewProfile,
  type PhotoConsent,
  type PhotoJob,
  type PhotoStart,
  type ProfileList,
  type Scale,
  type Session,
  type StorageUse,
  type Visibility,
} from "./api";
import { Assemblies } from "./Anlaggningar";
import { AnyRailPage } from "./AnyRail";
import { push, redo, startEditor, undo, type Editor } from "./editor";
import { ExportPage } from "./Export";
import { samePhoto, withMeasurement, type MeasureChoice } from "./fotomatt";
import { PhotoPage, SketchPage, UploadPage } from "./Foto";
import type { Point } from "./geometry";
import { landscapeApi, type Landscape } from "./landskapapi";
import { LasMatt } from "./LasMatt";
import { LibraryPage } from "./Library";
import { MobileApp } from "./Mobil";
import { MobileHandoffPanel } from "./Mobilkod";
import { ModuleForm, type Owner } from "./ModuleForm";
import { ModulePage } from "./ModulePage";
import { NewModulePage } from "./NewModule";
import { ProfilesPage } from "./Profiles";
import { Ritningen } from "./Ritningen";
import { drawingPath, isMobilePath, modulePath, PATHS, photoPath, routeFor, tabOf, type Route } from "./routes";

const PRODUCTS: Record<AppKey, string> = { hub: "HUB", tkl: "TKL", cad: "CAD", catalog: "CATALOG", driver: "LOKFÖRAREN", id: "ID" };

/** Hjälp och fel is TrainMeet ID's page, with this app, the page and the version (KONTO-06, ID9). */
export function helpHref(helpUrl: string, path: string, version: CadVersion | null | undefined): string {
  const built = version ? [version.version, version.commit?.slice(0, 7)].filter(Boolean).join(" · ") : "";
  return `${helpUrl}?${new URLSearchParams({ app: "cad", sida: path, version: built })}`;
}

/** Every TrainMeet app, with links on the hosted installation. */
export function switcherApps(host: string, apps?: AppKey[] | null): SwitcherApp[] {
  const at = hostedLinks(host);
  const all: SwitcherApp[] = [
    { product: "HUB", label: "TrainMeet Hub", what: tr("Träffen: planering och drift"), href: at("hub") },
    { product: "TKL", label: "TrainMeet TKL", what: tr("Ställverket och Studio"), href: at("tkl") },
    { product: "CAD", label: "TrainMeet CAD", what: tr("Modulbiblioteket") },
    { product: "CATALOG", label: "TrainMeet Catalog", what: tr("Fordonen och resan till träffen"), href: at("catalog") },
    { product: "LOKFÖRAREN", label: "Lokföraren", what: tr("Köruppdraget i telefonen") },
    { product: "ID", label: "TrainMeet ID", what: tr("Konto, klubbar och tokens"), href: at("id") },
  ];
  if (!apps?.length) return all;
  const shown = new Set([...apps.map((app) => PRODUCTS[app]), "CAD"]);
  return all.filter((app) => shown.has(app.product));
}

export type ShellProps = {
  route: Route;
  host: string;
  session: Session | null;
  version: CadVersion | null;
  libraries?: Library[];
  library?: string;
  scale?: Scale;
  list?: ModuleList | null;
  module?: Module | null;
  history?: ModuleEvent[];
  profiles?: ProfileList | null;
  trialAccounts?: Account[] | null;
  /** The address's query: ?next= and ?inloggning=fel on the login page. */
  search?: string;
  /** The page's address, for Hjälp och fel (KONTO-06). */
  path?: string;
  error?: string | null;
  navigate?: Navigate;
  onLibrary?: (library: string) => void;
  onScale?: (scale: Scale) => void;
  onLogIn?: (account: Account) => void;
  onLogOut?: () => void;
  onBalanceChange?: () => void;
  onMobileModule?: (id: string) => void;
  onSearch?: (q: string) => void;
  onCreate?: (body: NewModule) => Promise<void>;
  onSave?: (body: ModuleChange) => Promise<void>;
  onApprove?: () => void;
  onVisibility?: (visibility: Visibility, club: string | null) => void;
  onShare?: () => void;
  onRemove?: () => void;
  onNewProfile?: (body: NewProfile) => Promise<void>;
  now?: Date;
  /** Ritningen: the change set, CAD's drawing of it, and Lås mått's proposal. */
  editor?: Editor | null;
  drawing?: DrawingView | null;
  landscape?: Landscape | null;
  proposal?: LockProposal | null;
  busy?: boolean;
  stale?: boolean;
  onOps?: (ops: EditOp[]) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onSaveDrawing?: () => void;
  onApprovePlan?: () => void;
  onReloadDrawing?: () => void;
  onLockChange?: (lock: LockMeasures) => void;
  onLockUse?: (lock: LockMeasures) => void;
  /** Foto och kontroll (part c1): the job, the price and what is sent, and the storage. */
  photoJob?: PhotoJob | null;
  consent?: PhotoConsent | null;
  storage?: StorageUse | null;
  onUpload?: (start: PhotoStart, files: File[]) => void;
  /** The photos dropped on Ny modul, for Ladda upp ett foto. */
  photos?: File[];
  onPhotos?: (files: File[]) => void;
  onRead?: (corners: Point[], kant1: number, ai: boolean, consent: boolean, gableA?: number, frame?: number) => void;
  onOrientation?: (kant1: number, gableA: number) => void;
  onAnswer?: (key: string, answer: string) => void;
  onCloseup?: (key: string, file: File) => void;
  onUseMeasure?: (measure: MeasureChoice) => void;
  onApprovePhotoPlan?: () => void;
  onPhotoSettings?: (change: { keep_original?: boolean; training?: boolean }) => void;
  onRecompute?: (job: string) => void;
  /** Landskapet saved a new version (part d1). */
  onModuleChanged?: () => void;
};

function Place({ libraries, library, scale, onLibrary, onScale }: Pick<ShellProps, "libraries" | "library" | "scale" | "onLibrary" | "onScale">) {
  const current = libraries?.find((l) => l.id === library);
  return (
    <span className="cad-bibliotek">
      {libraries && libraries.length > 1 ? (
        <label>
          <span className="cad-dold">{tr("Bibliotek")}</span>
          <select value={library} onChange={(event) => onLibrary?.(event.currentTarget.value)}>
            {libraries.map((l) => (
              <option key={l.id} value={l.id}>
                {libraryName(l)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <b>{current ? libraryName(current) : tr("Mitt modulbibliotek")}</b>
      )}
      <label>
        <span className="cad-dold">{tr("Skala")}</span>
        <select className="cad-skala" value={scale} onChange={(event) => onScale?.(event.currentTarget.value as Scale)}>
          {SCALES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
    </span>
  );
}

function LoginPage({ session, trialAccounts, search = "", onLogIn }: Pick<ShellProps, "session" | "trialAccounts" | "search" | "onLogIn">) {
  const query = new URLSearchParams(search);
  const next = query.get("next") ?? PATHS.library;
  const safe = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/api/") ? next : PATHS.library;
  return (
    <section className="cad-sida cad-inloggning" aria-labelledby="rubrik">
      <div className="cad-kort">
        <h1 id="rubrik">{tr("Logga in i TrainMeet CAD")}</h1>
        <p className="cad-ingress">{tr("Modulbiblioteket hör till ditt konto i TrainMeet ID, samma konto som i de andra apparna.")}</p>
        {query.get("inloggning") === "fel" ? (
          <p className="cad-fel" role="alert">
            {tr("Inloggningen gick inte. Försök igen.")}
          </p>
        ) : null}
        {session?.login === "trial" ? (
          <>
            <h2>{tr("Välj ett provkonto")}</h2>
            <p className="cad-dampad">{tr("Provinloggning i testmiljön. Provkontona är gemensamma för alla som provar.")}</p>
            <div className="cad-knapprad">
              {(trialAccounts ?? []).map((account) => (
                <button key={account.id} type="button" className="tm-knapp" onClick={() => onLogIn?.(account)}>
                  {account.name}
                </button>
              ))}
            </div>
          </>
        ) : (
          <a className="tm-knapp primar" href={idLoginHref(safe)}>
            {tr("Logga in med TrainMeet ID")}
          </a>
        )}
      </div>
    </section>
  );
}

function owners(session: Session | null): Owner[] {
  if (!session?.account) return [];
  return [{ id: "", name: tr("Jag, {0}", session.account.name) }, ...(session.clubs ?? []).filter((c) => c.admin).map((c) => ({ id: c.id, name: c.name }))];
}

function Page(props: ShellProps) {
  const { route, session, navigate } = props;
  if (route.page === "login" || !session?.account) return <LoginPage {...props} />;
  if (route.page === "missing") {
    return (
      <section className="cad-sida">
        <h1>{tr("Sidan finns inte")}</h1>
        <a href={PATHS.library} onClick={linkClick(navigate, PATHS.library)}>
          {tr("Till modulerna")}
        </a>
      </section>
    );
  }
  if (route.page === "library") {
    return props.list ? <LibraryPage list={props.list} navigate={navigate} onSearch={props.onSearch} now={props.now} onBalanceChange={props.onBalanceChange} /> : <p className="cad-sida">{tr("Hämtar modulerna …")}</p>;
  }
  if (route.page === "new") {
    return <NewModulePage tokens={session.tokens} navigate={navigate} scale={props.scale} onBalanceChange={props.onBalanceChange} onPhotos={props.onPhotos} />;
  }
  if (route.page === "upload") {
    return (
      <UploadPage
        photos={props.photos}
        scale={props.scale ?? "H0"}
        consent={props.consent ?? null}
        storage={props.storage}
        busy={props.busy}
        error={props.error}
        navigate={navigate}
        onUpload={props.onUpload}
      />
    );
  }
  if (route.page === "sketch") {
    return (
      <SketchPage
        scale={props.scale ?? "H0"}
        consent={props.consent ?? null}
        storage={props.storage}
        busy={props.busy}
        error={props.error}
        navigate={navigate}
        onUpload={props.onUpload}
      />
    );
  }
  if (route.page === "photo") {
    if (props.module?.id !== route.id) return <p className="cad-sida">{tr("Hämtar modulen …")}</p>;
    return (
      <PhotoPage
        module={props.module}
        job={props.photoJob?.id === route.job ? props.photoJob : null}
        view={route.view}
        question={route.question}
        consent={props.consent ?? null}
        busy={props.busy}
        error={props.error}
        navigate={navigate}
        onRead={props.onRead}
        onOrientation={props.onOrientation}
        onAnswer={props.onAnswer}
        onCloseup={props.onCloseup}
        onUseMeasure={props.onUseMeasure}
        onApprovePlan={props.onApprovePhotoPlan}
      />
    );
  }
  if (route.page === "form") {
    if (route.id && props.module?.id !== route.id) return <p className="cad-sida">{tr("Hämtar modulen …")}</p>;
    if (!props.profiles) return <p className="cad-sida">{tr("Hämtar gavelprofilerna …")}</p>;
    const club = props.library?.startsWith("club:") ? props.library.slice(5) : "";
    const owner = (session.clubs ?? []).some((c) => c.id === club && c.admin) ? club : "";
    return (
      <ModuleForm
        key={`${route.kind}-${route.id ?? "ny"}`}
        kind={route.kind}
        scale={props.scale ?? "H0"}
        profiles={props.profiles}
        module={route.id ? props.module : null}
        owners={owners(session)}
        owner={owner}
        navigate={navigate}
        onCreate={props.onCreate}
        onSave={props.onSave}
        onScale={props.onScale}
        onCancel={() => navigate?.(route.id ? modulePath(route.id) : PATHS.new)}
      />
    );
  }
  if (route.page === "module") {
    if (props.module?.id !== route.id) return <p className="cad-sida">{tr("Hämtar modulen …")}</p>;
    // Fota med mobilen (#90): a photo for this module, taken with the phone.
    const phone =
      route.tab === "foto" && props.module.may_edit && props.module.version === props.module.latest ? (
        <section className="cad-sida cad-mobil-dator" aria-labelledby="mobil-rubrik">
          <div className="cad-kort">
            <h2 id="mobil-rubrik">{tr("Fota med mobilen")}</h2>
            <p className="cad-dampad">{tr("Skanna QR-koden med mobilen och fota modulen där den står. Fotot hamnar här, i samma modul.")}</p>
            <MobileHandoffPanel
              key={props.module.id}
              module={props.module}
              navigate={navigate}
              onBalanceChange={props.onBalanceChange}
              onModuleChange={props.onMobileModule}
            />
          </div>
        </section>
      ) : null;
    return (
      <>
        <ModulePage
          module={props.module}
          history={props.history ?? []}
          tab={route.tab}
          clubs={session.clubs ?? []}
          navigate={navigate}
          onApprove={props.onApprove}
          onVisibility={props.onVisibility}
          onShare={props.onShare}
          onRemove={props.onRemove}
          error={props.error}
          consent={props.consent}
          storage={props.storage}
          busy={props.busy}
          now={props.now}
          onUpload={props.onUpload}
          onPhotoSettings={props.onPhotoSettings}
          onRecompute={props.onRecompute}
          onChanged={props.onModuleChanged}
        />
        {phone}
      </>
    );
  }
  if (route.page === "export") return <ExportPage key={`${route.id}-${route.version ?? ""}`} id={route.id} version={route.version} navigate={navigate} />;
  if (route.page === "drawing" || route.page === "lock") {
    if (props.module?.id !== route.id) return <p className="cad-sida">{tr("Hämtar modulen …")}</p>;
    if (!props.module.may_edit) {
      return (
        <section className="cad-sida">
          <h1>{tr("Ritningen")}</h1>
          <p>{tr("Bara ägaren och de med rollen redigera ändrar ritningen.")}</p>
          <a href={modulePath(route.id, "ritning")} onClick={linkClick(navigate, modulePath(route.id, "ritning"))}>
            {tr("Visa ritningen")}
          </a>
        </section>
      );
    }
    if (route.page === "lock") {
      return (
        <LasMatt
          module={props.module}
          proposal={props.proposal ?? null}
          busy={props.busy}
          error={props.error}
          navigate={navigate}
          onChange={props.onLockChange}
          onUse={props.onLockUse}
        />
      );
    }
    return (
      <Ritningen
        module={props.module}
        view={props.drawing ?? null}
        landscape={props.landscape ?? null}
        changes={props.editor?.ops.length ?? 0}
        undone={props.editor?.undone.length ?? 0}
        busy={props.busy}
        error={props.error}
        stale={props.stale}
        navigate={navigate}
        onOps={props.onOps}
        onUndo={props.onUndo}
        onRedo={props.onRedo}
        onSave={props.onSaveDrawing}
        onApprove={props.onApprovePlan}
        onReload={props.onReloadDrawing}
      />
    );
  }
  if (route.page === "anyrail") return <AnyRailPage key={route.id ?? "ny"} id={route.id} navigate={navigate} />;
  if (route.page === "profiles") {
    return props.profiles ? <ProfilesPage list={props.profiles} clubs={session.clubs ?? []} onCreate={props.onNewProfile} /> : <p className="cad-sida">{tr("Hämtar gavelprofilerna …")}</p>;
  }
  return <Assemblies route={route} host={props.host} scale={props.scale ?? "H0"} navigate={navigate} />;
}

/** Everything on the screen, from the state. */
export function Shell(props: ShellProps) {
  const { route, host, session, version, navigate, path } = props;
  const account = session?.account ?? null;
  const current = tabOf(route);
  const tab = (href: string, label: string, key: typeof current) => ({ href, label, current: current === key });
  return (
    <TokensUrl.Provider value={session?.tokens_url ?? null}>
      <a className="tm-hoppa" href="#innehall">
        {tr("Hoppa till innehållet")}
      </a>
      <Header
        product="CAD"
        productLabel="TrainMeet CAD"
        place={account ? <Place {...props} /> : tr("Modulbiblioteket")}
        home={PATHS.library}
        navLabel="CAD"
        tabs={[tab(PATHS.library, tr("Moduler"), "library"), tab(PATHS.assemblies, tr("Anläggningar"), "assemblies"), tab(PATHS.profiles, tr("Gavelprofiler"), "profiles")]}
        navigate={navigate}
      >
        {account && session?.tokens != null ? (
          session.tokens_url ? (
            <a className="cad-saldo" href={session.tokens_url}>
              ◎ {session.tokens} tokens
            </a>
          ) : (
            <span className="cad-saldo">◎ {session.tokens} tokens</span>
          )
        ) : null}
        <AppSwitcher
          apps={switcherApps(host, session?.apps)}
          current="CAD"
          title={tr("TrainMeets appar")}
          sameAccount={tr("Samma konto i alla")}
          buttonLabel={tr("Byt app")}
          comingLabel={tr("Kommer")}
        />
        {account ? (
          <AccountMenu
            name={account.name}
            initials={account.initials}
            detail={session?.login === "trial" ? tr("Provinloggning i testmiljön") : tr("Inloggad med TrainMeet ID")}
            buttonLabel={tr("Kontomenyn, {0}", account.name)}
          >
            {(close) => (
              <>
                {session?.tokens_url ? <a href={session.tokens_url}>Tokens</a> : null}
                {session?.help_url ? <a href={helpHref(session.help_url, path ?? PATHS.library, version)}>{tr("Hjälp och fel")}</a> : null}
                <button
                  type="button"
                  className="neutral"
                  onClick={() => {
                    close();
                    props.onLogOut?.();
                  }}
                >
                  {tr("Logga ut")}
                </button>
              </>
            )}
          </AccountMenu>
        ) : (
          <a className="tm-knapp" href={PATHS.login} onClick={linkClick(navigate, PATHS.login)}>
            {tr("Logga in")}
          </a>
        )}
      </Header>
      <main id="innehall">
        <Page {...props} />
      </main>
      <footer className="cad-fot">
        TrainMeet CAD · Version {version?.version ?? "–"}
        {version?.commit ? <span className="tm-mono"> · {version.commit.slice(0, 7)}</span> : null}
        {version?.pr ? (
          <>
            {" "}
            · <a href={`https://github.com/beahead-ab/trainmeet/pull/${version.pr}`}>#{version.pr}</a>
          </>
        ) : null}
        {" "}<LanguageChoice />
      </footer>
    </TokensUrl.Provider>
  );
}

function stored(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function keep(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A browser without storage starts from the default next time.
  }
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : tr("Något gick fel. Försök igen.");
}

/** The app: the phone's own pages under /m (#90), or the module library. */
export function App() {
  useLanguage();
  const [phone] = useState(() => isMobilePath(window.location.pathname));
  return phone ? <MobileApp /> : <LibraryApp />;
}

/** The module library: the state from CAD's API. */
function LibraryApp() {
  const [route, setRoute] = useState<Route>(() => routeFor(window.location.pathname, window.location.search));
  const [search, setSearch] = useState(window.location.search);
  const [session, setSession] = useState<Session | null>(null);
  const [version, setVersion] = useState<CadVersion | null>(null);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [library, setLibrary] = useState(() => stored("cad.bibliotek", "mine"));
  const [scale, setScale] = useState<Scale>(() => stored("cad.skala", "H0") as Scale);
  const [list, setList] = useState<ModuleList | null>(null);
  const [module, showModule] = useState<Module | null>(null);
  const [moduleReads] = useState(() => new LatestRead<Module>());
  const [historyReads] = useState(() => new LatestRead<ModuleEvent[]>());
  const setModule = useCallback((saved: Module) => {
    moduleReads.cancel();
    showModule(saved);
  }, [moduleReads]);
  const [history, setHistory] = useState<ModuleEvent[]>([]);
  const [profiles, setProfiles] = useState<ProfileList | null>(null);
  const [trialAccounts, setTrialAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [drawing, setDrawing] = useState<DrawingView | null>(null);
  const [drawingLandscape, setDrawingLandscape] = useState<Landscape | null>(null);
  const [proposal, setProposal] = useState<LockProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [photoJob, setPhotoJob] = useState<PhotoJob | null>(null);
  const [consent, setConsent] = useState<PhotoConsent | null>(null);
  const [offerChange, refreshOffer] = useState(0);
  const [storage, setStorage] = useState<StorageUse | null>(null);
  const [photos, setPhotos] = useState<File[]>([]);
  /** Follows the job again after Läs av, which keeps its id. */
  const [follows, setFollows] = useState(0);
  const query = useRef("");

  const navigate = useCallback((href: string) => {
    // The phone's pages are an app of their own (#90): a whole page load, as after a login.
    if (isMobilePath(new URL(href, window.location.origin).pathname)) {
      window.location.assign(href);
      return;
    }
    window.history.pushState(null, "", href);
    const url = new URL(href, window.location.origin);
    setRoute(routeFor(url.pathname, url.search));
    setSearch(url.search);
    setError(null);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const back = () => {
      setRoute(routeFor(window.location.pathname, window.location.search));
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  useEffect(() => {
    api.version().then(setVersion, () => setVersion(null));
    api.session().then(setSession, () => setSession(null));
  }, []);

  const account = session?.account?.id;
  const [balanceReads] = useState(() => new LatestRead<Session>());
  useEffect(() => () => balanceReads.cancel(), [account, balanceReads]);
  const refreshBalance = useCallback(() => {
    if (!account) return;
    // Only ID knows who paid. A late balance must never replace the desktop login.
    const show = (reply?: Session) => setSession((current) => {
      if (current?.account?.id !== account) return current;
      return { ...current, tokens: reply?.account?.id === account ? reply.tokens : null };
    });
    void balanceReads.read(api.session(), show, () => show());
  }, [account, balanceReads]);
  useEffect(() => {
    if (session && !session.account && session.login === "trial") api.trialAccounts().then(setTrialAccounts, () => setTrialAccounts([]));
  }, [session]);

  useEffect(() => {
    if (!account) return;
    api.libraries().then(
      (found) => {
        setLibraries(found);
        if (!found.some((l) => l.id === library)) setLibrary("mine");
      },
      () => setLibraries([]),
    );
  }, [account, library]);

  const loadList = useCallback(() => {
    if (!account) return;
    api.modules(library, scale, query.current).then(setList, (failure: unknown) => {
      setError(message(failure));
      if (failure instanceof ApiError && failure.status === 404) setLibrary("mine");
    });
  }, [account, library, scale]);

  useEffect(() => {
    if (route.page === "library") loadList();
  }, [route, loadList]);

  useEffect(() => {
    if (!account) return;
    // The profiles page counts the gables now, so it never shows the counts from before.
    if (route.page === "profiles") setProfiles(null);
    if (route.page === "profiles" || route.page === "form") api.profiles(scale).then(setProfiles, (failure: unknown) => setError(message(failure)));
  }, [account, route, scale]);

  const moduleId =
    route.page === "module" || route.page === "form" || route.page === "drawing" || route.page === "lock" || route.page === "photo" ? (route.id ?? null) : null;
  const moduleVersion = route.page === "module" ? route.version : undefined;
  useEffect(() => {
    if (!account || !moduleId) return;
    void moduleReads.read(
      api.module(moduleId, moduleVersion),
      (found) => {
        showModule(found);
        if (route.page === "form") {
          setScale(found.scale);
        }
      },
      (failure: unknown) => setError(message(failure)),
    );
    void historyReads.read(api.history(moduleId), setHistory, () => setHistory([]));
    return () => {
      moduleReads.cancel();
      historyReads.cancel();
    };
    // The route object changes on every navigation; the id and version are what matter.
  }, [account, moduleId, moduleVersion, moduleReads, historyReads]);

  // Foto och kontroll: the job, followed while it waits or runs; the module again when it is read.
  const refreshModule = useCallback((id: string) => {
    void moduleReads.read(api.module(id), showModule);
    void historyReads.read(api.history(id), setHistory);
  }, [moduleReads, historyReads]);
  const jobId = route.page === "photo" ? route.job : null;
  useEffect(() => {
    if (!account || !jobId) return;
    let stop = false;
    let timer = 0;
    let before: string | null = null;
    const follow = () => {
      api.photoJob(jobId).then(
        (found) => {
          if (stop) return;
          setPhotoJob(found);
          if (before && before !== found.state && found.state === "done") {
            refreshModule(found.module);
          }
          if (found.state === "done" || found.state === "failed") refreshBalance();
          before = found.state;
          if (found.state === "queued" || found.state === "running") timer = window.setTimeout(follow, 1500);
        },
        (failure: unknown) => !stop && setError(message(failure)),
      );
    };
    follow();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [account, jobId, follows, refreshModule, refreshBalance]);

  // The price and what is sent to AI, and the storage, where a photo can be taken in or read.
  const photoModule = route.page === "photo" || (route.page === "module" && route.tab === "foto") ? route.id : null;
  const wantsPhoto = route.page === "upload" || route.page === "sketch" || photoModule !== null;
  useEffect(() => {
    if (!account || !wantsPhoto) return;
    let current = true;
    setConsent(null);
    api.photoConsent(photoModule ?? undefined).then(
      (offer) => current && setConsent(offerChange || photoJob?.state === "failed" ? { ...offer, given: false } : offer),
      () => current && setConsent(null),
    );
    api.storage().then(setStorage, () => setStorage(null));
    return () => { current = false; };
  }, [account, wantsPhoto, photoModule, offerChange, photoJob?.state === "failed"]);

  // Ritningen: a change set on the newest version, kept while one goes to Lås mått and back.
  const drawingModule = (route.page === "drawing" || route.page === "lock") && module?.id === route.id && module.may_edit ? module : null;
  useEffect(() => {
    if (!drawingModule) return;
    const other = !editor || editor.module !== drawingModule.id;
    if (other || editor.base > drawingModule.latest || (editor.base !== drawingModule.latest && editor.ops.length === 0)) {
      if (drawingModule.version !== drawingModule.latest) {
        void moduleReads.read(api.module(drawingModule.id), showModule, (failure) => setError(message(failure)));
        return;
      }
      if (other) setDrawing(null);
      const fresh = startEditor(drawingModule.id, drawingModule.latest);
      setEditor(fresh);
      setStale(false);
      api.drawing(drawingModule.id, { base: fresh.base, operations: [] }).then(setDrawing, (failure: unknown) => setError(message(failure)));
    }
  }, [drawingModule, editor, moduleReads]);

  useEffect(() => {
    if (!drawingModule) {
      setDrawingLandscape(null);
      return;
    }
    let current = true;
    landscapeApi.landscape(drawingModule.id, drawingModule.latest).then(
      (found) => current && setDrawingLandscape(found),
      () => current && setDrawingLandscape(null),
    );
    return () => {
      current = false;
    };
  }, [drawingModule?.id, drawingModule?.latest]);

  const apply = useCallback(
    (next: Editor) => {
      if (!drawingModule) return;
      setBusy(true);
      api.drawing(drawingModule.id, { base: next.base, operations: next.ops }).then(
        (found) => {
          setEditor(next);
          setDrawing(found);
          setError(null);
          setBusy(false);
        },
        (failure: unknown) => {
          setBusy(false);
          if (failure instanceof ApiError && failure.status === 409) setStale(true);
          else setError(message(failure));
        },
      );
    },
    [drawingModule],
  );

  const lockPiece = route.page === "lock" ? new URLSearchParams(search).get("spar") : null;
  const preview = useCallback(
    (lock: LockMeasures) => {
      if (!drawingModule || !editor) return;
      setBusy(true);
      api.lock(drawingModule.id, { base: editor.base, operations: editor.ops, lock }).then(
        (found) => {
          setProposal(found);
          setError(null);
          setBusy(false);
        },
        (failure: unknown) => {
          setBusy(false);
          setError(message(failure));
        },
      );
    },
    [drawingModule, editor],
  );
  useEffect(() => {
    if (route.page !== "lock" || !drawingModule || !editor) return;
    setProposal(null);
    preview({ op: "lock", piece: lockPiece, a: null, b: null, radii: "same" });
    // Only when Lås mått opens; a change of the values previews again from the page.
  }, [route.page, drawingModule?.id, editor?.base]);

  const savedDrawing = (saved: Module) => {
    setModule(saved);
    setEditor(startEditor(saved.id, saved.version));
    setDrawing(null);
    api.drawing(saved.id, { base: saved.version, operations: [] }).then(setDrawing, () => undefined);
    void historyReads.read(api.history(saved.id), setHistory);
    setBusy(false);
  };
  const failed = (failure: unknown) => {
    setBusy(false);
    if (failure instanceof ApiError && failure.status === 409) setStale(true);
    else setError(message(failure));
  };

  const photoFailed = (failure: unknown) => {
    if (failure instanceof ApiError && failure.problem?.code === "consent_required") {
      setConsent(null);
      refreshOffer((n) => n + 1);
    }
    setBusy(false);
    setError(message(failure));
  };
  const props: ShellProps = {
    route,
    host: window.location.host,
    path: window.location.pathname,
    session,
    version,
    libraries,
    library,
    scale,
    list,
    module,
    history,
    profiles,
    trialAccounts,
    search,
    error,
    navigate,
    photos,
    onPhotos: setPhotos,
    onBalanceChange: refreshBalance,
    onMobileModule: refreshModule,
    onLibrary: (chosen) => {
      setLibrary(chosen);
      keep("cad.bibliotek", chosen);
      if (route.page !== "library") navigate(PATHS.library);
    },
    onScale: (chosen) => {
      setScale(chosen);
      keep("cad.skala", chosen);
    },
    onLogIn: (chosen) => {
      api.trialLogIn(chosen.id).then(
        (started) => {
          setSession(started);
          const next = new URLSearchParams(search).get("next");
          navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : PATHS.library);
        },
        (failure: unknown) => setError(message(failure)),
      );
    },
    onLogOut: () => {
      api.logOut().then((out) => {
        if (out.logout_url) window.location.assign(out.logout_url);
        else {
          setSession(out);
          navigate(PATHS.login);
        }
      }, () => undefined);
    },
    onSearch: (q) => {
      query.current = q;
      loadList();
    },
    onCreate: async (body) => {
      const made = await api.create(body);
      setModule(made);
      navigate(modulePath(made.id));
    },
    onSave: async (body) => {
      if (!module) return;
      const saved = await api.save(module.id, body);
      setModule(saved);
      void historyReads.read(api.history(saved.id), setHistory);
      navigate(modulePath(saved.id));
    },
    onApprove: () => {
      if (!module) return;
      api.approve(module.id, module.version).then(
        (approved) => {
          setModule(approved);
          void historyReads.read(api.history(approved.id), setHistory);
        },
        (failure: unknown) => setError(message(failure)),
      );
    },
    onVisibility: (visibility, club) => {
      if (!module) return;
      api.visibility(module.id, { visibility, club }).then(
        (changed) => {
          setModule(changed);
          void historyReads.read(api.history(changed.id), setHistory);
        },
        (failure: unknown) => setError(message(failure)),
      );
    },
    onShare: () => {
      if (!module) return;
      api.share(module.id).then(({ page }) => window.location.assign(page), (failure: unknown) => setError(message(failure)));
    },
    onRemove: () => {
      if (!module || !window.confirm(tr("Ta bort {0}? Historiken sparas.", module.name))) return;
      api.remove(module.id).then(() => navigate(PATHS.library), (failure: unknown) => setError(message(failure)));
    },
    onNewProfile: async (body) => {
      await api.newProfile(body);
      setProfiles(await api.profiles(scale));
    },
    editor,
    drawing,
    landscape: drawingLandscape,
    proposal,
    busy,
    stale,
    onOps: (ops) => editor && apply(push(editor, ...ops)),
    onUndo: () => editor && editor.ops.length && apply(undo(editor)),
    onRedo: () => editor && editor.undone.length && apply(redo(editor)),
    onSaveDrawing: () => {
      if (!drawingModule || !editor) return;
      setBusy(true);
      api.saveDrawing(drawingModule.id, { base: editor.base, operations: editor.ops }).then(savedDrawing, failed);
    },
    onApprovePlan: () => {
      if (!drawingModule || !editor) return;
      setBusy(true);
      api.approvePlan(drawingModule.id, { base: editor.base, operations: editor.ops }).then(savedDrawing, failed);
    },
    onReloadDrawing: () => {
      if (!drawingModule) return;
      void moduleReads.read(api.module(drawingModule.id), (found) => {
        showModule(found);
        setEditor(startEditor(found.id, found.latest));
        setStale(false);
        setError(null);
        api.drawing(found.id, { base: found.latest, operations: [] }).then(setDrawing, (failure: unknown) => setError(message(failure)));
      }, failed);
    },
    photoJob,
    consent,
    storage,
    onUpload: (start, files) => {
      setBusy(true);
      setError(null);
      api.uploadPhotos(start, files).then((job) => {
        setBusy(false);
        setPhotoJob(job);
        setPhotos([]);
        navigate(photoPath(job.module, job.id));
      }, photoFailed);
    },
    onRead: (corners, kant1, ai, agreed, gableA, frame) => {
      if (!photoJob) return;
      setBusy(true);
      setError(null);
      api.readPhoto(photoJob.id, { corners, kant1, ai, consent: agreed, gable_a: gableA ?? null, frame: frame ?? null }, consent).then((job) => {
        setBusy(false);
        setPhotoJob(job);
        refreshOffer(0);
        setFollows((n) => n + 1);
        if (agreed) setConsent((known) => (known ? { ...known, given: true } : known));
        if (job.id !== photoJob.id || job.state === "done") {
          void moduleReads.read(api.module(job.module), showModule);
          navigate(photoPath(job.module, job.id));
        }
      }, photoFailed);
    },
    onOrientation: (kant1, gableA) => {
      if (!photoJob) return;
      setBusy(true);
      setError(null);
      api.orientPhoto(photoJob.id, { kant1, gable_a: gableA }).then((job) => {
        setBusy(false);
        setPhotoJob(job);
        refreshOffer(0);
        setFollows((n) => n + 1);
        void moduleReads.read(api.module(job.module), showModule);
        void historyReads.read(api.history(job.module), setHistory);
        navigate(photoPath(job.module, job.id));
      }, photoFailed);
    },
    onAnswer: (key, answer) => {
      if (!photoJob) return;
      setBusy(true);
      api.answerPhoto(photoJob.id, key, answer).then((job) => {
        setBusy(false);
        setPhotoJob(job);
        void moduleReads.read(api.module(job.module), showModule);
        void historyReads.read(api.history(job.module), setHistory);
        if (route.page === "photo" && route.view === "osakert") {
          const next = (job.questions ?? []).find((q) => q.topology && !q.answer);
          navigate(next ? photoPath(job.module, job.id, "osakert", next.key) : photoPath(job.module, job.id));
        }
      }, photoFailed);
    },
    onCloseup: (key, file) => {
      if (!photoJob || !consent?.available) return;
      setError(null);
      setBusy(true);
      api.closeup(photoJob.id, key, file, consent).then((job) => {
        setBusy(false);
        setPhotoJob(job);
      }, photoFailed);
    },
    onUseMeasure: (measure) => {
      if (!module || !photoJob || busy || !samePhoto(module, photoJob)) return;
      const change = withMeasurement(module, measure);
      if (!change) {
        setError(tr("Kontrollera måttet, spårens ordning och att du är på den senaste versionen."));
        return;
      }
      setBusy(true);
      setError(null);
      api.save(module.id, change).then((saved) => {
        setBusy(false);
        setModule(saved);
        void historyReads.read(api.history(saved.id), setHistory);
      }, photoFailed);
    },
    onApprovePhotoPlan: () => {
      if (!module || !photoJob || busy || !module.may_edit || module.status === "approved" ||
          module.version !== module.latest || !samePhoto(module, photoJob)) return;
      setBusy(true);
      api.approvePlan(module.id, { base: module.latest, operations: [] }).then((saved) => {
        setBusy(false);
        setModule(saved);
        void historyReads.read(api.history(saved.id), setHistory);
        navigate(modulePath(saved.id));
      }, photoFailed);
    },
    onPhotoSettings: (change) => {
      if (!module) return;
      setBusy(true);
      api.photoSettings(module.id, { keep_original: change.keep_original ?? null, training: change.training ?? null }).then((saved) => {
        setBusy(false);
        setModule(saved);
        void historyReads.read(api.history(saved.id), setHistory);
        api.storage().then(setStorage, () => undefined);
      }, photoFailed);
    },
    onRecompute: (job) => {
      setBusy(true);
      api.recompute(job).then((made) => {
        setBusy(false);
        setPhotoJob(made);
        navigate(photoPath(made.module, made.id));
      }, photoFailed);
    },
    onModuleChanged: () => {
      if (!module) return;
      void moduleReads.read(api.module(module.id), showModule, (failure) => setError(message(failure)));
      void historyReads.read(api.history(module.id), setHistory);
    },
    onLockChange: preview,
    onLockUse: (lock) => {
      if (!drawingModule || !editor) return;
      setBusy(true);
      api.saveDrawing(drawingModule.id, { base: editor.base, operations: [...editor.ops, lock] }).then((saved) => {
        savedDrawing(saved);
        navigate(drawingPath(saved.id));
      }, failed);
    },
  };
  return <Shell {...props} />;
}
