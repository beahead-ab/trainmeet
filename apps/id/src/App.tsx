import { AccountMenu, AppList, AppSwitcher, hostedLinks, BottomNav, Header, linkClick, type App as SwitcherApp, type Navigate } from "@trainmeet/design";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  api,
  ApiError,
  EXPORT_HREF,
  loginHref,
  type Club,
  type ClubPage,
  type FleetAccess,
  type FleetPage,
  type FleetRole,
  type ResourceAccess,
  type ResourcePage,
  type Grant,
  type Invitation,
  type Meet,
  type MeetPage,
  type MeetRole,
  type NewMeet,
  type AppKey,
  type ClubRole,
  type HelpRequest,
  type RemovalPlan,
  type Session,
  type TokenBalance,
  type OwnAiChange,
  type OwnerPage,
  type TokenPurchase,
  type TokenSettings,
  type TokenShop,
  type TokenUse,
} from "./api";
import { storeLanguage, text, type Language, type TextKey } from "./i18n";
import { AccountIcon, ClubsIcon, FleetIcon, MeetsIcon, ThingIcon, TokensIcon } from "./icons";
import { clubPath, fleetPath, meetPath, PATHS, routeFor, sharedPath, tabOf, type Page, type Route, type SharedKind } from "./routes";

export type T = (key: TextKey, vars?: Record<string, string | number>) => string;

const PRODUCTS: Record<AppKey, string> = { hub: "HUB", tkl: "TKL", cad: "CAD", catalog: "CATALOG", driver: "LOKFÖRAREN", id: "ID" };
const APP_NAMES: Record<AppKey, string> = { hub: "TrainMeet Hub", tkl: "TrainMeet TKL", cad: "TrainMeet CAD", catalog: "TrainMeet Catalog", driver: "Lokföraren", id: "TrainMeet ID" };

/** The other TrainMeet apps. With the person's
 * apps from ID, only those they have something in (KONTO-38, ID11). */
export function switcherApps(t: T, host: string, apps?: AppKey[] | null): SwitcherApp[] {
  const at = hostedLinks(host);
  const all = [
    { product: "HUB", label: "TrainMeet Hub", what: t("appHub"), href: at("hub") },
    { product: "TKL", label: "TrainMeet TKL", what: t("appTkl"), href: at("tkl") },
    { product: "CAD", label: "TrainMeet CAD", what: t("appCad"), href: at("cad") },
    { product: "CATALOG", label: "TrainMeet Catalog", what: t("appCatalog"), href: at("catalog") },
    { product: "LOKFÖRAREN", label: "Lokföraren", what: t("appDriver"), href: apps?.includes("driver") ? at("driver") : undefined },
    { product: "ID", label: "TrainMeet ID", what: t("appId") },
  ];
  if (!apps?.length) return all;
  const shown = new Set(apps.map((app) => PRODUCTS[app]));
  return all.filter((app) => shown.has(app.product));
}

/** Hjälp och fel from this page (KONTO-06): ID's own help page, with the app and the page. */
export function helpHref(path: string): string {
  return `${PATHS.help}?${new URLSearchParams({ app: "id", sida: path })}`;
}

const TITLES: Record<Page, TextKey> = {
  account: "account",
  clubs: "clubs",
  club: "club",
  meets: "meets",
  meet: "meet",
  tokens: "tokens",
  owner: "ownerTitle",
  invitations: "invitations",
  fleet: "fleetTitle",
  shared: "share",
  help: "help",
  remove: "removeAccount",
  missing: "notFound",
};

/** What the pages show, as ID's API said it. */
export type Data = {
  clubs?: Club[];
  invitations?: Invitation[];
  club?: ClubPage;
  fleets?: FleetAccess[] | null;
  fleet?: FleetPage;
  /** The modules and stations that are the person's or shared with them (KONTO-03). */
  resources?: ResourceAccess[] | null;
  shared?: ResourcePage;
  meets?: Meet[];
  meet?: MeetPage;
  /** ID's own version, for Hjälp och fel from ID itself. */
  version?: string;
  removal?: RemovalPlan;
  /** The person's balance first, then their clubs' (#79, TOKEN-01). Null when a page that can
   * do without them could not fetch them. */
  tokens?: TokenBalance[] | null;
  /** Whether buying is open, and the packages (TOKEN-02). */
  shop?: TokenShop;
  /** The latest draws and the caps per day (TOKEN-18). Null when they could not be fetched. */
  use?: TokenUse | null;
  /** Ägarsidan, for TrainMeet's owners (TOKEN-05). */
  owner?: OwnerPage;
  /** Granskare i Catalog, on the owner page (KONTO-30, ID6). */
  reviewers?: Grant[];
};

export type Actions = {
  createClub?: (name: string) => Promise<string | null>;
  invite?: (club: string, email: string) => Promise<string | null>;
  removeMember?: (club: string, person: string) => Promise<string | null>;
  withdraw?: (invitation: string) => Promise<string | null>;
  answer?: (invitation: string, accept: boolean) => Promise<string | null>;
  shareFleet?: (owner: string, email: string, role: FleetRole) => Promise<string | null>;
  shareResource?: (kind: SharedKind, id: string, email: string, role: FleetRole) => Promise<string | null>;
  stopSharing?: (grant: string) => Promise<string | null>;
  createMeet?: (club: string, meet: NewMeet) => Promise<string | null>;
  changeMeet?: (meet: string, change: NewMeet) => Promise<string | null>;
  removeMeet?: (meet: string, club: string) => Promise<string | null>;
  giveRole?: (meet: string, person: string, role: MeetRole) => Promise<string | null>;
  takeRole?: (grant: string) => Promise<string | null>;
  sendHelp?: (request: HelpRequest) => Promise<string | null>;
  changeRole?: (club: string, person: string, role: ClubRole) => Promise<string | null>;
  removeAccount?: () => Promise<string | null>;
  /** Köp fler (TOKEN-02): to Stripe's page, and back to Tokens when paid. */
  buy?: (purchase: TokenPurchase) => Promise<string | null>;
  /** Egen AI på kontot (TOKEN-03): checked with a picture before it is saved. */
  connectOwnAi?: (owner: string, change: OwnAiChange) => Promise<string | null>;
  removeOwnAi?: (owner: string) => Promise<string | null>;
  changeOwner?: (settings: TokenSettings) => Promise<string | null>;
  giveReviewer?: (email: string) => Promise<string | null>;
  takeReviewer?: (person: string) => Promise<string | null>;
};

export type ShellProps = {
  route: Route;
  visit?: number;
  language: Language;
  host: string;
  session: Session | null;
  offline: boolean;
  search?: string;
  /** The address's path, to come back to after logging in. */
  path?: string;
  data?: Data;
  actions?: Actions;
  navigate?: Navigate;
  onLanguage?: () => void;
  onLogOut?: () => void;
};

const date = (iso: string, language: Language) =>
  new Date(iso).toLocaleDateString(language === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "long", year: "numeric" });

/** A meet's days, as 13–15 november 2026. The dates are days, not moments. */
export function days(meet: Pick<NewMeet, "starts_on" | "ends_on">, language: Language): string {
  const day = (iso: string) => new Date(`${iso}T12:00:00`);
  const format = new Intl.DateTimeFormat(language === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
  return meet.starts_on === meet.ends_on ? format.format(day(meet.starts_on)) : format.formatRange(day(meet.starts_on), day(meet.ends_on));
}

/** Everything on the screen, from the state. No fetching here, so it can be rendered in tests. */
export function Shell(props: ShellProps) {
  const { route, language, host, session, offline, navigate } = props;
  const t: T = (key, vars) => text(language, key, vars);
  const account = session?.account ?? null;
  const tab = (target: keyof typeof PATHS, label: TextKey, icon?: ReactNode) => ({
    href: PATHS[target],
    label: t(label),
    current: tabOf(route.page) === target,
    icon,
  });
  return (
    <>
      <a className="tm-hoppa" href="#innehall">
        {t("skip")}
      </a>
      <Header
        product="ID"
        productLabel={t("product")}
        place={host}
        home={PATHS.account}
        navLabel={t("mainNav")}
        tabs={account ? [tab("account", "account"), tab("clubs", "clubs"), tab("meets", "meets"), tab("tokens", "tokens")] : []}
        navigate={navigate}
      >
        <AppSwitcher apps={switcherApps(t, host, session?.apps)} current="ID" title={t("switcher")} sameAccount={t("sameAccount")} buttonLabel={t("switcherButton")} comingLabel={t("coming")} />
        {account ? (
          <AccountMenu name={account.name} initials={account.initials} detail={account.email} buttonLabel={t("accountButton", { name: account.name })}>
            {(close) => (
              <>
                <a
                  href={helpHref(props.path ?? "/")}
                  onClick={(event) => {
                    linkClick(navigate, helpHref(props.path ?? "/"))(event);
                    close();
                  }}
                >
                  {t("help")}
                </a>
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
        ) : null}
      </Header>
      <main id="innehall" className="id-sida" tabIndex={-1}>
        {offline ? (
          <p className="tm-kort id-fel" role="alert">
            {t("offline")}
          </p>
        ) : session === null ? null : account ? (
          <Content key={props.visit} {...props} t={t} />
        ) : (
          <LoginCard t={t} host={host} language={language} route={route} search={props.search ?? ""} path={props.path ?? "/"} />
        )}
      </main>
      {account ? (
        <BottomNav
          label={t("phoneNav")}
          items={[
            tab("account", "account", <AccountIcon />),
            tab("clubs", "clubs", <ClubsIcon />),
            tab("meets", "meets", <MeetsIcon />),
            tab("tokens", "tokens", <TokensIcon />),
          ]}
          navigate={navigate}
        />
      ) : null}
      <footer className="id-fot">
        <span>TrainMeet ID</span>
        <button type="button" className="tm-knapp" lang={language === "sv" ? "en" : "sv"} aria-label={t("otherLanguageLabel")} onClick={props.onLanguage}>
          {t("otherLanguage")}
        </button>
      </footer>
    </>
  );
}

function LoginCard({ t, host, language, route, search, path }: { t: T; host: string; language: Language; route: Route; search: string; path: string }) {
  const params = new URLSearchParams(search);
  const failed = params.get("inloggning") === "fel";
  const removed = params.get("borttaget");
  const here = route.page === "missing" ? PATHS.account : path;
  return (
    <div className="id-raster id-valkommen">
      <div>
        <p className="id-overrubrik">TrainMeet ID</p>
        <h1>
          {t("heroOne")}
          <br />
          {t("heroTwo")}
        </h1>
        <p>{t("heroText")}</p>
        <div className="id-familj">
          <AppList apps={switcherApps(t, host).filter((app) => app.product !== "ID")} current="ID" comingLabel={t("coming")} />
        </div>
      </div>
      <section className="tm-kort id-inloggning">
        <h2>{t("logIn")}</h2>
        {failed ? (
          <p className="id-fel" role="alert">
            {t("loginFailed")}
          </p>
        ) : null}
        {removed === "1" || removed === "vantar" ? <p role="status">{t(removed === "vantar" ? "removedPending" : "removed")}</p> : null}
        <p>{t("loginIntro")}</p>
        <a className="tm-knapp primar" href={loginHref(here, language)}>
          {t("logIn")}
        </a>
      </section>
    </div>
  );
}

function Content(props: ShellProps & { t: T }) {
  const { route, t, data = {}, actions = {}, navigate, language } = props;
  switch (route.page) {
    case "account": {
      const apps = props.session?.apps;
      const others = apps?.length ? switcherApps(t, props.host, apps).filter(app => app.product !== "ID") : [];
      return (
        <div className="id-raster id-konto">
          <div className="id-kolumn">
            <AccountCard {...props} />
            <InvitationsCard t={t} invitations={data.invitations} answer={actions.answer} />
            <AccountRoles t={t} data={data} navigate={navigate} />
            <section className="tm-kort" aria-labelledby="inloggningar">
              <h2 id="inloggningar">{t("logins")}</h2>
              <div className="id-session">
                <span className="id-symbol"><AccountIcon /></span>
                <div>
                  <strong>{t("product")}</strong>
                  <p className="id-detalj">{t("thisBrowser")}</p>
                </div>
                <button type="button" className="tm-knapp" onClick={props.onLogOut}>{t("logOut")}</button>
              </div>
            </section>
          </div>
          <div className="id-kolumn">
            <TokensCard t={t} tokens={data.tokens} language={language} navigate={navigate} />
            {others.length > 0 && (
              <section className="tm-kort id-appar" aria-labelledby="appar">
                <h2 id="appar">{t("switcher")}</h2>
                <AppList apps={others} current="ID" comingLabel={t("coming")} />
              </section>
            )}
          </div>
        </div>
      );
    }
    case "invitations":
      return (
        <div className="id-kolumn">
          <InvitationsCard t={t} invitations={data.invitations} answer={actions.answer} heading={1} />
        </div>
      );
    case "clubs":
      return (
        <div className="id-raster">
          <h1 className="id-ingress">{t("clubs")}</h1>
          <div className="id-kolumn">
            <ClubsCard t={t} clubs={data.clubs} navigate={navigate} />
            <NewClubCard t={t} create={actions.createClub} />
          </div>
          <div className="id-kolumn">
            <SeparateCard t={t} />
          </div>
        </div>
      );
    case "club":
      return data.club && data.club.club.id === route.id ? <ClubView t={t} page={data.club} balance={data.tokens?.find(({ owner }) => owner.kind === "club" && owner.id === route.id)} me={props.session?.account?.id ?? ""} actions={actions} language={language} navigate={navigate} /> : null;
    case "fleet":
      return data.fleet && data.fleet.owner.id === route.id ? <FleetView t={t} page={data.fleet} actions={actions} language={language} /> : null;
    case "shared":
      return data.shared && data.shared.resource.id === route.id && data.shared.resource.kind === route.kind ? <SharedView t={t} page={data.shared} actions={actions} language={language} /> : null;
    case "meets":
      return (
        <div className="id-raster">
          <h1 className="id-ingress">{t("meets")}</h1>
          <div className="id-kolumn">
            <MeetsCard t={t} meets={data.meets} navigate={navigate} language={language} empty="noMeetsYet" withClub />
          </div>
          <div className="id-kolumn">
            <HubCard t={t} />
          </div>
        </div>
      );
    case "meet":
      return data.meet && data.meet.meet.id === route.id ? <MeetView t={t} page={data.meet} me={props.session?.account?.id ?? ""} actions={actions} language={language} navigate={navigate} /> : null;
    case "tokens":
      return (
        <TokensView t={t} data={data} language={language} search={props.search ?? ""} actions={actions} owner={props.session?.owner ?? false} />
      );
    case "owner":
      return data.owner ? (
        <OwnerView t={t} page={data.owner} language={language} change={actions.changeOwner} reviewers={data.reviewers} give={actions.giveReviewer} take={actions.takeReviewer} />
      ) : null;
    case "remove":
      return <RemoveView t={t} plan={data.removal} navigate={navigate} remove={actions.removeAccount} />;
    case "help":
      return <HelpView t={t} email={props.session?.account?.email ?? ""} search={props.search ?? ""} version={data.version} send={actions.sendHelp} />;
    case "missing":
      return (
        <section className="tm-kort">
          <h1>{t("notFound")}</h1>
          <a href={PATHS.account} onClick={linkClick(navigate, PATHS.account)}>
            {t("toAccount")}
          </a>
        </section>
      );
  }
}

function Heading({ level, children }: { level: 1 | 2; children: ReactNode }) {
  return level === 1 ? <h1>{children}</h1> : <h2>{children}</h2>;
}

function AccountCard({ session, t }: ShellProps & { t: T }) {
  const account = session?.account;
  if (!account) return null;
  return (
    <section className="tm-kort id-mitt-konto" aria-labelledby="mitt-konto">
      <h1 id="mitt-konto">{t("myAccount")}</h1>
      <div className="id-person">
        <span className="id-initialer" aria-hidden="true">
          {account.initials}
        </span>
        <div>
          <p className="id-namn">{account.name}</p>
          <p className="id-detalj">
            {account.email} · {t("verified")}
          </p>
        </div>
        <a className="id-kontolank" href={PATHS.remove}>{t("removeAccount")}</a>
      </div>
    </section>
  );
}

const ROLE_TEXTS = ["admin", "member", "viewer", "editor", "organizer", "publisher", "reader", "dispatcher", "loco_lead", "remote_clearer"];

function RoleChip({ t, role }: { t: T; role: string }) {
  const key = (ROLE_TEXTS.includes(role) ? role : "member") as TextKey;
  return <span className={`id-chip id-chip-${role}`}>{t(key)}</span>;
}

const SHARED_APP: Record<SharedKind, string> = { module: "CAD", station: "TKL" };

/** ID names a fleet, a module and a station in Swedish, for the mail; the page's own words say
 * what kind it is. */
const thingName = (title: string) => title.replace(/^(Vagnparken ·|Modulen|Stationen) /, "");

/** Only roles returned for this person, not every meet in a club's calendar. */
function AccountRoles({ t, data, navigate }: { t: T; data: Data; navigate?: Navigate }) {
  const { clubs, meets, fleets, resources } = data;
  const assigned = meets?.filter(meet => meet.roles.length > 0) ?? [];
  if (!clubs && !meets && fleets === undefined) return null;
  return (
    <section className="tm-kort id-roller" aria-labelledby="mina-roller">
      <h2 id="mina-roller">{t("myRoles")}</h2>
      {fleets === null && <p role="status" className="id-detalj">{t("fleetsUnavailable")}</p>}
      {clubs?.length === 0 && assigned.length === 0 && !fleets?.length && !resources?.length ? <p className="id-detalj">{t("noClubs")}</p> : (
        <ul className="id-lista">
          {clubs?.map(club => (
            <li key={`club-${club.id}`}>
              <span className="id-symbol"><ClubsIcon /></span>
              <div>
                <a href={clubPath(club.id)} onClick={linkClick(navigate, clubPath(club.id))}>{club.name}</a>
                <p className="id-detalj">{t("club")}</p>
              </div>
              <RoleChip t={t} role={club.role} />
            </li>
          ))}
          {assigned.map(meet => (
            <li key={`meet-${meet.id}`}>
              <span className="id-symbol"><MeetsIcon /></span>
              <div>
                <a href={meetPath(meet.id)} onClick={linkClick(navigate, meetPath(meet.id))}>{meet.name}</a>
                <p className="id-detalj">{t("meetIn", { club: meet.club_name })}</p>
              </div>
              <div className="id-knappar">
                {meet.roles.map(role => <RoleChip key={role} t={t} role={role} />)}
              </div>
            </li>
          ))}
          {fleets?.map(({ owner, title, club, role }) => {
            const name = thingName(title);
            const share = club && role === "owner" ? fleetPath(owner.id) : null;
            return (
              <li key={`fleet-${owner.id}`}>
                <span className="id-symbol"><FleetIcon /></span>
                <div>
                  {share ? <a href={share} onClick={linkClick(navigate, share)}>{name}</a> : <strong>{name}</strong>}
                  <p className="id-detalj">{t(club ? "clubFleet" : "sharedFleet")} · Catalog</p>
                </div>
                {role === "owner" ? <span className="id-chip id-chip-admin">{t("fleetOwner")}</span> : <RoleChip t={t} role={role} />}
              </li>
            );
          })}
          {resources?.map(({ resource, title, role, owner_name, link }) => {
            const kind = resource.kind as SharedKind;
            const own = role === "owner";
            const page = sharedPath(kind, resource.id);
            return (
              <li key={`${kind}-${resource.id}`}>
                <span className="id-symbol"><ThingIcon /></span>
                <div>
                  {own ? <a href={page} onClick={linkClick(navigate, page)}>{thingName(title)}</a> : <a href={link}>{thingName(title)}</a>}
                  <p className="id-detalj">{t(kind)}{own ? "" : ` ${t("from", { name: owner_name })}`} · {SHARED_APP[kind]}</p>
                </div>
                {own ? <span className="id-chip id-chip-admin">{t("fleetOwner")}</span> : <RoleChip t={t} role={role} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Meets, a club's or the person's clubs', with the person's own roles at each (ID10). */
function MeetsCard({ t, meets, navigate, language, empty, withClub = false, heading }: { t: T; meets?: Meet[]; navigate?: Navigate; language: Language; empty: TextKey; withClub?: boolean; heading?: ReactNode }) {
  return (
    <section className="tm-kort" aria-label={heading ? undefined : t("meets")} aria-labelledby={heading ? "traffar" : undefined}>
      {heading}
      {meets === undefined ? null : meets.length === 0 ? (
        <p className="id-detalj">{t(empty)}</p>
      ) : (
        <ul className="id-lista">
          {meets.map((meet) => (
            <li key={meet.id}>
              <span className="id-symbol"><MeetsIcon /></span>
              <div>
                <a className="id-namn" href={meetPath(meet.id)} onClick={linkClick(navigate, meetPath(meet.id))}>
                  {meet.name}
                </a>
                <p className="id-detalj">{withClub ? `${meet.club_name} · ${days(meet, language)}` : days(meet, language)}</p>
              </div>
              <div className="id-knappar">
                {meet.roles.map((role) => (
                  <RoleChip key={role} t={t} role={role} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The app, the page and the version it is about come with the link from the app's menu. */
export function helpAbout(search: string, ownVersion?: string): { app: AppKey; page: string; version: string } {
  const query = new URLSearchParams(search);
  const asked = query.get("app") ?? "id";
  const app = (asked in APP_NAMES ? asked : "id") as AppKey;
  const version = app === "id" ? (ownVersion ?? "") : (query.get("version") ?? "");
  return { app, page: (query.get("sida") ?? "").slice(0, 300), version: version.slice(0, 80) };
}

function HelpView({ t, email, search, version, send }: { t: T; email: string; search: string; version?: string; send?: Actions["sendHelp"] }) {
  const about = helpAbout(search, version);
  const [kind, setKind] = useState<HelpRequest["kind"]>("help");
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, problem, run] = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => send?.({ kind, text: text.trim(), ...about }) ?? Promise.resolve(null))) setSent(true);
  };
  return (
    <div className="id-raster">
      <section className="tm-kort" aria-labelledby="hjalp">
        <h1 id="hjalp">{t("help")}</h1>
        {sent ? (
          <>
            <p role="status">{t("helpSent", { email })}</p>
            <button type="button" className="tm-knapp" onClick={() => window.history.back()}>
              {t("back")}
            </button>
          </>
        ) : (
          <form className="id-formular" onSubmit={submit}>
            <p>{t("helpIntro", { email })}</p>
            <fieldset className="id-val">
              <legend>{t("helpKind")}</legend>
              {(["help", "fault"] as const).map((choice) => (
                <label key={choice}>
                  <input type="radio" name="slag" value={choice} checked={kind === choice} onChange={() => setKind(choice)} /> {t(choice === "help" ? "helpAsk" : "helpFault")}
                </label>
              ))}
            </fieldset>
            <label htmlFor="hjalp-text">{t("helpText")}</label>
            <textarea id="hjalp-text" rows={6} maxLength={4000} required value={text} onChange={(e) => setText(e.target.value)} />
            <p className="id-detalj">
              {t("helpWith", { app: APP_NAMES[about.app], page: about.page || t("unknown"), version: about.version || t("unknown") })}
            </p>
            <div className="id-knappar">
              <button type="submit" className="tm-knapp primar" disabled={busy || !text.trim()}>
                {t("helpSend")}
              </button>
              <button type="button" className="tm-knapp" onClick={() => window.history.back()}>
                {t("cancel")}
              </button>
            </div>
            <Problem text={problem} />
          </form>
        )}
      </section>
      <section className="tm-kort" aria-labelledby="bra-att-veta">
        <h2 id="bra-att-veta">{t("helpGood")}</h2>
        <p>{t("helpMeet")}</p>
        <p>{t("helpWho")}</p>
        <p>{t("helpTicket")}</p>
      </section>
    </div>
  );
}

/** Ta bort mitt konto (KONTO-31, ID7, ID13): the file first, what goes, then the word. */
function RemoveView({ t, plan, navigate, remove }: { t: T; plan?: RemovalPlan; navigate?: Navigate; remove?: Actions["removeAccount"] }) {
  const [word, setWord] = useState("");
  const [busy, problem, run] = useAction();
  const names = (clubs: RemovalPlan["clubs_removed"]) => clubs.map((club) => club.name).join(", ");
  const blocked = (plan?.clubs_blocking.length ?? 0) > 0;
  const confirmed = word.trim().toUpperCase() === t("confirmWord");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (confirmed && !blocked) await run(() => remove?.() ?? Promise.resolve(null));
  };
  return (
    <div className="id-kolumn id-ta-bort-sida">
      <div>
        <p className="id-overrubrik">{t("myAccount")}</p>
        <h1>{t("removeAccount")}</h1>
        <p>{t("removeIntro")}</p>
      </div>
      <section className="tm-kort" aria-labelledby="hamta">
        <h2 id="hamta">
          <span className="id-steg">1</span> {t("fetchTitle")}
        </h2>
        <p>{t("fetchText")}</p>
        <p className="id-knappar">
          <a className="tm-knapp primar" href={EXPORT_HREF} download>
            {t("fetchButton")}
          </a>
          <span className="id-detalj">{t("fetchNote")}</span>
        </p>
      </section>
      <section className="tm-kort" aria-labelledby="tas-bort">
        <h2 id="tas-bort">
          <span className="id-steg">2</span> {t("goesTitle")}
        </h2>
        <div className="id-appruta">
          <div>
            <p className="id-namn">TrainMeet ID</p>
            <p className="id-detalj">{t("goesId")}</p>
          </div>
          <div>
            <p className="id-namn">TrainMeet Catalog</p>
            <p className="id-detalj">{t("goesCatalog")}</p>
          </div>
          <div>
            <p className="id-namn">TrainMeet CAD</p>
            <p className="id-detalj">{t("goesCad")}</p>
          </div>
          <div>
            <p className="id-namn">TrainMeet TKL</p>
            <p className="id-detalj">{t("goesTkl")}</p>
          </div>
          <div>
            <p className="id-namn">TrainMeet Hub</p>
            <p className="id-detalj">{t("goesHub")}</p>
          </div>
        </div>
        {plan && plan.clubs_removed.length > 0 ? <p>{t("goesClubs", { clubs: names(plan.clubs_removed) })}</p> : null}
        <p className="id-detalj">{t("clubStays")}</p>
        {blocked && plan ? (
          <p className="id-fel" role="alert">
            {t("blocking", { clubs: names(plan.clubs_blocking) })}
          </p>
        ) : null}
      </section>
      <section className="tm-kort id-oppet" aria-labelledby="sparas">
        <h2 id="sparas">
          <span className="id-chip id-chip-invited">{t("open")}</span> {t("keptTitle")}
        </h2>
        <p>{t("keptText")}</p>
      </section>
      <section className="tm-kort" aria-labelledby="bekrafta">
        <h2 id="bekrafta">
          <span className="id-steg fara">3</span> {t("confirmTitle")}
        </h2>
        <form className="id-formular" onSubmit={submit}>
          <label htmlFor="bekrafta-ord">{t("confirmLabel", { word: t("confirmWord") })}</label>
          <input id="bekrafta-ord" autoComplete="off" value={word} onChange={(e) => setWord(e.target.value)} />
          <div className="id-knappar">
            <button type="submit" className="tm-knapp fara-fylld" disabled={busy || !confirmed || blocked}>
              {t("removeAccount")}
            </button>
            <a className="tm-knapp" href={PATHS.account} onClick={linkClick(navigate, PATHS.account)}>
              {t("cancel")}
            </a>
          </div>
          <Problem text={problem} />
        </form>
      </section>
    </div>
  );
}

function HubCard({ t }: { t: T }) {
  return (
    <section className="tm-kort">
      <h2>{t("hubTitle")}</h2>
      <p>{t("hubText")}</p>
    </section>
  );
}

/** Whoever is new at the meet is let in by the Hub, and drivers need no account (H56, LF1). */
function NewcomersCard({ t }: { t: T }) {
  return (
    <section className="tm-kort">
      <h2>{t("newcomersTitle")}</h2>
      <p>{t("newcomersText")}</p>
    </section>
  );
}

/** A person's initials on a round shade of their own, the same on every page. */
function Initials({ person }: { person: MeetPage["grants"][number]["person"] }) {
  const shade = [...person.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4;
  return (
    <span className={`id-initialer liten nyans-${shade}`} aria-hidden="true">
      {person.initials}
    </span>
  );
}

/** Name and days of a meet, to make it or to change it. */
function MeetForm({ t, id, initial, submitLabel, onSave }: { t: T; id: string; initial?: NewMeet; submitLabel: TextKey; onSave: (meet: NewMeet) => Promise<string | null> }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [starts, setStarts] = useState(initial?.starts_on ?? "");
  const [ends, setEnds] = useState(initial?.ends_on ?? "");
  const [busy, problem, run] = useAction();
  const ready = name.trim() !== "" && starts !== "" && ends !== "";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if ((await run(() => onSave({ name: name.trim(), starts_on: starts, ends_on: ends }))) && !initial) {
      setName("");
      setStarts("");
      setEnds("");
    }
  };
  return (
    <form className="id-formular" onSubmit={submit}>
      <label htmlFor={`${id}-namn`}>{t("meetName")}</label>
      <input id={`${id}-namn`} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
      <div className="id-datum">
        <div>
          <label htmlFor={`${id}-borjar`}>{t("startsOn")}</label>
          <input id={`${id}-borjar`} type="date" value={starts} required onChange={(e) => setStarts(e.target.value)} />
        </div>
        <div>
          <label htmlFor={`${id}-slutar`}>{t("endsOn")}</label>
          <input id={`${id}-slutar`} type="date" value={ends} min={starts || undefined} required onChange={(e) => setEnds(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="tm-knapp primar" disabled={busy || !ready}>
        {t(submitLabel)}
      </button>
      <Problem text={problem} />
    </form>
  );
}

/** One person's roles at the meet. Ändra shows what the person asking may take back. */
function RolesRow({ t, language, person, grants, mayTake, me, busy, onTake }: { t: T; language: Language; person: MeetPage["grants"][number]["person"]; grants: MeetPage["grants"]; mayTake: (grant: MeetPage["grants"][number]) => boolean; me: boolean; busy: boolean; onTake: (grant: string) => void }) {
  const [open, setOpen] = useState(false);
  const takeable = grants.filter(mayTake);
  const name = person.name;
  const first = grants.reduce((earliest, grant) => (grant.at < earliest.at ? grant : earliest));
  return (
    <li className="id-rollrad">
      <div className="id-rollrad-topp">
        <Initials person={person} />
        <div>
          <p className="id-namn">{name}</p>
          <p className="id-detalj">{t("roleSince", { role: t(first.role as TextKey).toLowerCase(), date: date(first.at, language) })}</p>
        </div>
        <div className="id-knappar">
          {grants.map((grant) => (
            <RoleChip key={grant.id} t={t} role={grant.role} />
          ))}
          {takeable.length > 0 ? (
            <button type="button" className="tm-knapp" aria-expanded={open} aria-label={t(open ? "doneNamed" : "changeRolesNamed", { name })} onClick={() => setOpen(!open)}>
              {open ? t("done") : t("change")}
            </button>
          ) : null}
        </div>
      </div>
      {open ? (
        <div className="id-knappar">
          {takeable.map((grant) => (
            <button
              key={grant.id}
              type="button"
              className="tm-knapp"
              disabled={busy}
              aria-label={me ? undefined : t("removeRoleNamed", { role: t(grant.role as TextKey).toLowerCase(), name })}
              onClick={() => onTake(grant.id)}
            >
              {t("removeRole", { role: t(grant.role as TextKey).toLowerCase() })}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function MeetView({ t, page, me, actions, language, navigate }: { t: T; page: MeetPage; me: string; actions: Actions; language: Language; navigate?: Navigate }) {
  const meet = page.meet;
  const members = page.members ?? [];
  const [person, setPerson] = useState(members[0]?.id ?? "");
  const [role, setRole] = useState<MeetRole | "">(page.may_give[0] ?? "");
  const [sure, setSure] = useState(false);
  const [busy, problem, run] = useAction();
  const people = new Map<string, MeetPage["grants"]>();
  for (const grant of page.grants) {
    people.set(grant.person.id, [...(people.get(grant.person.id) ?? []), grant]);
  }
  const give = async (event: FormEvent) => {
    event.preventDefault();
    if (person && role) await run(() => actions.giveRole?.(meet.id, person, role) ?? Promise.resolve(null));
  };
  return (
    <div className="id-raster">
      <div className="id-ingress">
        <p className="id-overrubrik">{t("meetIn", { club: meet.club_name })}</p>
        <h1>{meet.name}</h1>
        <p>{days(meet, language)}</p>
        <p>{t("meetIntro")}</p>
      </div>
      <div className="id-kolumn">
        <section className="tm-kort" aria-labelledby="roller">
          <div className="id-rubrikrad">
            <h2 id="roller">{t("rolesAt", { name: meet.name })}</h2>
            {page.may_give.length > 0 ? (
              <button type="button" className="tm-knapp mjuk" onClick={() => document.getElementById("roll-person")?.focus()}>
                {t("addPerson")}
              </button>
            ) : null}
          </div>
          {people.size === 0 ? <p className="id-detalj">{t("noRoles")}</p> : null}
          <ul className="id-lista">
            {[...people.entries()].map(([id, grants]) => (
              <RolesRow
                key={id}
                t={t}
                language={language}
                person={grants[0]!.person}
                grants={grants}
                me={id === me}
                busy={busy}
                mayTake={(grant) => grant.person.id === me || page.may_give.includes(grant.role as MeetRole)}
                onTake={(grant) => void run(() => actions.takeRole?.(grant) ?? Promise.resolve(null))}
              />
            ))}
          </ul>
          <Problem text={problem} />
        </section>
      </div>
      <div className="id-kolumn">
        {page.may_give.length > 0 ? (
          <section className="tm-kort" aria-labelledby="dela-ut">
            <h2 id="dela-ut">{t("give")}</h2>
            <form className="id-formular" onSubmit={give}>
              <label htmlFor="roll-person">{t("person")}</label>
              <select id="roll-person" value={person} onChange={(e) => setPerson(e.target.value)}>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name} · {meet.club_name}
                  </option>
                ))}
              </select>
              <fieldset className="id-val">
                <legend>{t("role")}</legend>
                {page.may_give.map((choice) => (
                  <label key={choice}>
                    <input type="radio" name="roll" value={choice} checked={role === choice} onChange={() => setRole(choice)} /> {t(choice as TextKey)}
                  </label>
                ))}
              </fieldset>
              <button type="submit" className="tm-knapp primar" disabled={busy || !person || !role}>
                {t("giveButton")}
              </button>
            </form>
          </section>
        ) : null}
        {page.may_change ? (
          <section className="tm-kort" aria-labelledby="andra-traffen">
            <h2 id="andra-traffen">{t("changeMeet")}</h2>
            <MeetForm key={`${meet.name}${meet.starts_on}${meet.ends_on}`} t={t} id="andra" initial={{ name: meet.name, starts_on: meet.starts_on, ends_on: meet.ends_on }} submitLabel="save" onSave={(change) => actions.changeMeet?.(meet.id, change) ?? Promise.resolve(null)} />
            {page.may_remove ? (
              <div className="id-knappar id-ta-bort">
                {sure ? (
                  <button type="button" className="tm-knapp fara" disabled={busy} onClick={() => void run(() => actions.removeMeet?.(meet.id, meet.club) ?? Promise.resolve(null))}>
                    {t("removeMeetSure")}
                  </button>
                ) : (
                  <button type="button" className="tm-knapp" onClick={() => setSure(true)}>
                    {t("removeMeet")}
                  </button>
                )}
              </div>
            ) : null}
          </section>
        ) : null}
        <NewcomersCard t={t} />
        <HubCard t={t} />
        <a href={clubPath(meet.club)} onClick={linkClick(navigate, clubPath(meet.club))}>
          {meet.club_name}
        </a>
      </div>
    </div>
  );
}

function ClubsCard({ t, clubs, navigate }: { t: T; clubs?: Club[]; navigate?: Navigate }) {
  return (
    <section className="tm-kort" aria-labelledby="mina-klubbar">
      <h2 id="mina-klubbar">{t("myClubs")}</h2>
      {clubs === undefined ? null : clubs.length === 0 ? (
        <p className="id-detalj">{t("noClubs")}</p>
      ) : (
        <ul className="id-lista">
          {clubs.map((club) => (
            <li key={club.id}>
              <a href={clubPath(club.id)} onClick={linkClick(navigate, clubPath(club.id))}>
                {club.name}
              </a>
              <RoleChip t={t} role={club.role} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One request at a time, with what ID said if it said no. */
function useAction(): [boolean, string | null, (work: () => Promise<string | null>) => Promise<boolean>] {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setProblem(null);
    const said = await work();
    setBusy(false);
    setProblem(said);
    return said === null;
  };
  return [busy, problem, run];
}

function Problem({ text: said }: { text: string | null }) {
  return said ? (
    <p className="id-fel" role="alert">
      {said}
    </p>
  ) : null;
}

function invitationTo(t: T, { resource, title }: Invitation): string {
  if (resource.kind === "module" || resource.kind === "station") return `${t(resource.kind)}: ${thingName(title)}`;
  return `${resource.kind === "club" ? t("toClub") : t("toFleet")}: ${title}`;
}

function InvitationsCard({ t, invitations, answer, heading = 2 }: { t: T; invitations?: Invitation[]; answer?: Actions["answer"]; heading?: 1 | 2 }) {
  const [busy, problem, run] = useAction();
  if (invitations === undefined || (heading === 2 && invitations.length === 0)) return null;
  return (
    <section className="tm-kort id-inbjudningar" aria-label={t("invitations")}>
      <Heading level={heading}>{t("invitations")}</Heading>
      {invitations.length === 0 ? <p className="id-detalj">{t("noInvitations")}</p> : null}
      <ul className="id-lista">
        {invitations.map((invitation) => (
          <li key={invitation.id}>
            <div>
              <p className="id-namn">
                {invitationTo(t, invitation)}
              </p>
              <p className="id-detalj">
                {t("invitedBy", { name: invitation.sent_by.name })} · {t("asRole", { role: t((["viewer", "editor"].includes(invitation.role) ? invitation.role : "member") as TextKey).toLowerCase() })}
              </p>
            </div>
            <div className="id-knappar">
              <button type="button" className="tm-knapp primar" disabled={busy} onClick={() => run(() => answer?.(invitation.id, true) ?? Promise.resolve(null))}>
                {t("yes")}
              </button>
              <button type="button" className="tm-knapp" disabled={busy} onClick={() => run(() => answer?.(invitation.id, false) ?? Promise.resolve(null))}>
                {t("no")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Problem text={problem} />
    </section>
  );
}

const figures = (language: Language) => new Intl.NumberFormat(language === "sv" ? "sv-SE" : "en-GB");

/** Whose balance it is: the person's own, or a club's by its name. */
const whose = (t: T, balance: Pick<TokenBalance, "owner" | "title">) => (balance.owner.kind === "person" ? t("tokensOwn") : t("tokensClub", { name: balance.title }));

/** The balances on Konto (TOKEN-01, TOKEN-12): what can be used now, and what it is made of. */
function TokensCard({ t, navigate, tokens, language }: { t: T; tokens?: TokenBalance[] | null; language: Language; navigate?: Navigate }) {
  const number = figures(language);
  return (
    <section className="tm-kort id-tokens">
      <div className="id-rubrikrad">
        <h2>{t("tokensTitle")}</h2>
        <a className="tm-knapp mjuk" href={PATHS.tokens} onClick={linkClick(navigate, PATHS.tokens)}>{t("showTokens")}</a>
      </div>
      {tokens ? (
        <ul className="id-lista id-saldon">
          {tokens.map((balance) => (
            <li key={`${balance.owner.kind}:${balance.owner.id}`}>
              <div>
                <span className="id-saldo"><b>{number.format(balance.available)}</b> {t("tokens").toLowerCase()} · </span>
                <strong>{whose(t, balance)}</strong>
                <MadeOf t={t} balance={balance} language={language} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="id-detalj">{t("tokensIntro")}</p>
    </section>
  );
}

/** This month's free quota, which is not saved, the bought tokens, which never run out, and what
 * an app holds for work that is going on. */
function MadeOf({ t, balance, language }: { t: T; balance: TokenBalance; language: Language }) {
  const number = figures(language);
  return (
    <>
      <div className="id-detalj">{t("tokensFree", { left: number.format(balance.free_left), monthly: number.format(balance.free_monthly) })}</div>
      <div className="id-detalj">{t("tokensBought", { n: number.format(balance.bought) })}</div>
      {balance.reserved > 0 ? <div className="id-detalj">{t("tokensReserved", { n: number.format(balance.reserved) })}</div> : null}
    </>
  );
}

/** A balance in one large figure, with the free quota and the bought tokens as a bar. */
function BalanceFigure({ t, balance, language, children }: { t: T; balance: TokenBalance; language: Language; children?: ReactNode }) {
  return (
    <div className="id-siffra">
      {children}
      <p className="id-stort">
        <b>{figures(language).format(balance.available)}</b> {t("tokens").toLowerCase()}
      </p>
      <MadeOf t={t} balance={balance} language={language} />
      <span className="id-stapel" aria-hidden="true">
        <span className="gratis" style={{ flexGrow: balance.free_left }} />
        <span className="kopt" style={{ flexGrow: balance.bought }} />
        <span style={{ flexGrow: balance.free_monthly - balance.free_left }} />
      </span>
    </div>
  );
}

/** Tokens (bild Tokens): the balances, buying more, the latest draws, own AI and the caps. */
function TokensView({ t, data, language, search, actions, owner }: { t: T; data: Data; language: Language; search: string; actions: Actions; owner: boolean }) {
  const { tokens, shop, use } = data;
  const asked = new URLSearchParams(search);
  const { connectOwnAi: connect, removeOwnAi: remove, buy } = actions;
  // A person manages their own balance, and a club's as its admin.
  const admin = new Set((data.clubs ?? []).filter((club) => club.role === "admin").map((club) => club.id));
  const mine = (tokens ?? []).filter((balance) => balance.owner.kind === "person" || admin.has(balance.owner.id));
  return (
    <div className="id-raster">
      <div className="id-ingress">
        <h1>{t("tokensTitle")}</h1>
        <p>{t("tokensIntro")}</p>
        {asked.get("kop") === "klart" ? (
          <p className="tm-kort" role="status">
            {t("tokensBought_done")}
          </p>
        ) : null}
      </div>
      <div className="id-kolumn">
        {tokens ? (
          <section className="tm-kort" aria-labelledby="saldot">
            <h2 id="saldot">{t("tokensBalance")}</h2>
            <div className="id-saldorutnat">
              {tokens.map((balance) => (
                <BalanceFigure key={`${balance.owner.kind}:${balance.owner.id}`} t={t} balance={balance} language={language}>
                  <h3>{whose(t, balance)}</h3>
                </BalanceFigure>
              ))}
            </div>
          </section>
        ) : null}
        <section className="tm-kort" aria-labelledby="kop">
          <h2 id="kop">{t("buyTitle")}</h2>
          {shop?.mode === "test" && buy && mine.length > 0 ? (
            <BuyForm t={t} shop={shop} balances={mine} club={asked.get("klubb")} language={language} buy={buy} />
          ) : (
            <p className="id-detalj">{t("tokensBuyLater")}</p>
          )}
        </section>
        {use ? <DrawsCard t={t} draws={use.draws} language={language} /> : null}
      </div>
      <div className="id-kolumn">
        {connect && remove && mine.length > 0 ? (
          <section className="tm-kort" aria-labelledby="egen-ai">
            <h2 id="egen-ai">{t("ownAiTitle")}</h2>
            <p>{t("ownAiIntro")}</p>
            {mine.map((balance) => (
              // Använd egen AI in another app opens the person's own form (TOKEN-04).
              <OwnAiForm key={`${balance.owner.kind}:${balance.owner.id}`} t={t} balance={balance} named={mine.length > 1} asked={asked.has("egen-ai") && balance.owner.kind === "person"} connect={connect} remove={remove} />
            ))}
          </section>
        ) : null}
        {use?.caps.length ? <CapsCard t={t} caps={use.caps} language={language} /> : null}
        {owner ? (
          <p>
            <a href={PATHS.owner}>{t("ownerLink")}</a>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Köp tokens (TOKEN-02): a package, for whom, and the price on the button that opens Stripe. */
function BuyForm({ t, shop, balances, club, language, buy }: { t: T; shop: TokenShop; balances: TokenBalance[]; /** Köp on a club's page. */ club: string | null; language: Language; buy: NonNullable<Actions["buy"]> }) {
  const number = figures(language);
  const key = ({ owner }: TokenBalance) => `${owner.kind}:${owner.id}`;
  const [to, setTo] = useState(key(balances.find(({ owner }) => owner.kind === "club" && owner.id === club) ?? balances[0]!));
  const [size, setSize] = useState(shop.packages[Math.floor(shop.packages.length / 2)]?.tokens);
  const [busy, problem, run] = useAction();
  const chosen = shop.packages.find((pack) => pack.tokens === size);
  const balance = balances.find((one) => key(one) === to);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen && balance) void run(() => buy({ owner: balance.owner, tokens: chosen.tokens }));
  };
  return (
    <form className="id-formular id-kop" onSubmit={submit}>
      {balances.length > 1 ? (
        <>
          <label htmlFor="kop-till">{t("buyTo")}</label>
          <select id="kop-till" value={to} onChange={(event) => setTo(event.target.value)}>
            {balances.map((one) => (
              <option key={key(one)} value={key(one)}>
                {whose(t, one)}
              </option>
            ))}
          </select>
        </>
      ) : null}
      <fieldset className="id-paket">
        <legend>{t("buyPackage")}</legend>
        {shop.packages.map((pack) => (
          <label key={pack.tokens}>
            <input type="radio" name="paket" checked={pack.tokens === size} value={pack.tokens} onChange={() => setSize(pack.tokens)} />
            <b>{number.format(pack.tokens)}</b> <span>{t("tokens").toLowerCase()}</span> <strong>{number.format(pack.price_sek)} kr</strong>
          </label>
        ))}
      </fieldset>
      <div className="id-knappar">
        <button type="submit" className="tm-knapp primar" disabled={busy || !chosen}>
          {chosen ? t("tokensPackage", { n: number.format(chosen.tokens), price: number.format(chosen.price_sek) }) : t("buyTitle")}
        </button>
        <span className="id-detalj">{t("buyCard")}</span>
      </div>
      <p className="id-detalj">{t("tokensTestMode")}</p>
      <Problem text={problem} />
    </form>
  );
}

/** Senaste dragningarna: when, what for, whose balance and how much. */
function DrawsCard({ t, draws, language }: { t: T; draws: TokenUse["draws"]; language: Language }) {
  const number = figures(language);
  const when = new Intl.DateTimeFormat(language === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="tm-kort" aria-labelledby="dragningar">
      <h2 id="dragningar">{t("drawsTitle")}</h2>
      {draws.length === 0 ? (
        <p className="id-detalj">{t("drawsNone")}</p>
      ) : (
        <ul className="id-lista id-dragningar">
          {draws.map((draw, index) => (
            <li key={`${draw.at}-${index}`}>
              <time dateTime={draw.at}>{when.format(new Date(draw.at))}</time>
              <span className="id-vad">{draw.what}</span>
              <span className="id-vems">{draw.owner.kind === "person" ? t("drawsMe") : draw.title}</span>
              <b>{`\u2212${number.format(draw.drawn)}`}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Tak per dygn (TOKEN-18, TK15): today's use of each. TrainMeet's owner sets them. */
function CapsCard({ t, caps, language }: { t: T; caps: TokenUse["caps"]; language: Language }) {
  const number = figures(language);
  return (
    <section className="tm-kort" aria-labelledby="tak">
      <h2 id="tak">{t("capsTitle")}</h2>
      <ul className="id-lista">
        {caps.map((cap) => (
          <li key={`${cap.owner.kind}:${cap.owner.id}`}>
            <div>
              <p className="id-namn">{whose(t, cap)}</p>
              <p className="id-detalj">{t("capsUsed", { used: number.format(cap.used_today), cap: number.format(cap.daily_cap) })}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="id-detalj">{t("capsNote")}</p>
    </section>
  );
}

/** Egen AI på kontot (TOKEN-03, TK4): the first choice, with which no AI tokens are drawn. */
function OwnAiForm({ t, balance, named, asked, connect, remove }: { t: T; balance: TokenBalance; /** Several balances here: say whose it is. */ named: boolean; asked: boolean; connect: NonNullable<Actions["connectOwnAi"]>; remove: NonNullable<Actions["removeOwnAi"]> }) {
  const owner = `${balance.owner.kind}:${balance.owner.id}`;
  const [format, setFormat] = useState<OwnAiChange["format"]>("chat");
  const [address, setAddress] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [busy, problem, run] = useAction();
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => connect(owner, { format, address, model, key: key || null }))) setKey("");
  };
  return (
    <div className="id-egen-ai">
      {named ? <h3>{balance.owner.kind === "person" ? t("myAccount") : t("tokensClub", { name: balance.title })}</h3> : null}
      {balance.own_ai ? (
        <p className="id-detalj">
          {t("ownAiNow", { model: balance.own_ai })}{" "}
          <button type="button" className="tm-knapp lank" disabled={busy} onClick={() => void run(() => remove(owner))}>
            {t("ownAiRemove")}
          </button>
        </p>
      ) : null}
      <details open={asked}>
        <summary>{balance.own_ai ? t("ownAiChange") : t("ownAiOpen")}</summary>
        <form onSubmit={(event) => void send(event)} className="id-formular">
          <label>
            {t("ownAiFormat")}
            <select value={format} onChange={(event) => setFormat(event.target.value as OwnAiChange["format"])}>
              <option value="chat">{t("ownAiChat")}</option>
              <option value="claude">{t("ownAiClaude")}</option>
            </select>
          </label>
          <label>
            {t("ownAiAddress")}
            <input type="url" required value={address} placeholder="https://" onChange={(event) => setAddress(event.target.value)} />
          </label>
          <label>
            {t("ownAiModel")}
            <input required value={model} onChange={(event) => setModel(event.target.value)} />
          </label>
          <label>
            {t("ownAiKey")}
            <input type="password" autoComplete="off" value={key} required={!balance.own_ai} placeholder={balance.own_ai ? t("ownAiKeyKept") : ""} onChange={(event) => setKey(event.target.value)} />
          </label>
          <button type="submit" className="tm-knapp primar" disabled={busy}>
            {t("ownAiConnect")}
          </button>
        </form>
      </details>
      <Problem text={problem} />
    </div>
  );
}

/** Ägarsidan (TOKEN-05, TOKEN-18, TK6, TK15): the factors, the budget and the caps, and what
 * TrainMeets AI cost and the purchases brought in, this month and last. */
function OwnerView({
  t,
  page,
  language,
  change,
  reviewers,
  give,
  take,
}: {
  t: T;
  page: OwnerPage;
  language: Language;
  change?: Actions["changeOwner"];
  reviewers?: Grant[];
  give?: Actions["giveReviewer"];
  take?: Actions["takeReviewer"];
}) {
  const number = new Intl.NumberFormat(language === "sv" ? "sv-SE" : "en-GB", { maximumFractionDigits: 2 });
  const [given, setGiven] = useState<TokenSettings>(page.settings);
  const [busy, problem, run] = useAction();
  const field = (key: keyof TokenSettings, label: TextKey, step = "1") => (
    <label>
      {t(label)}
      <input type="number" step={step} min="0" value={Number(given[key])} onChange={(event) => setGiven({ ...given, [key]: Number(event.target.value) })} />
    </label>
  );
  const [now] = page.months;
  return (
    <div className="id-raster">
      <div className="id-ingress">
        <h1>{t("ownerTitle")}</h1>
        <p>{t("ownerIntro")}</p>
      </div>
      <div className="id-kolumn">
        {now ? (
          <div className="id-nyckeltal">
            {(
              [
                ["ownerCostNow", `${number.format(now.cost_sek)} kr`, "ownerCostWhat"],
                ["ownerRevenueNow", `${number.format(now.revenue_sek)} kr`, "ownerRevenueWhat"],
                ["ownerFreeNow", t("tokensAvailable", { n: number.format(now.free_used) }), "ownerFreeWhat"],
              ] as const
            ).map(([label, figure, what]) => (
              <section key={label} className="tm-kort" aria-labelledby={label}>
                <h2 id={label}>{t(label)}</h2>
                <p className="id-tal">{figure}</p>
                <p className="id-detalj">{t(what)}</p>
              </section>
            ))}
          </div>
        ) : null}
        <section className="tm-kort">
          <h2>{t("ownerBudget")}</h2>
          <p className="id-saldo">{t("ownerUsed", { n: number.format(page.budget_used) })}</p>
          <div className="id-budget">
            <span className="id-stapel" aria-hidden="true">
              <span className={page.budget_used >= 100 ? "slut" : page.budget_used >= 80 ? "larm" : "kopt"} style={{ width: `${Math.min(page.budget_used, 100)}%` }} />
            </span>
            <span className="larm">{t("ownerAlarm")}</span>
            <span className="slut">{t("ownerStop")}</span>
          </div>
          <p className="id-detalj">{t("ownerStops")}</p>
          <ul className="id-lista">
            {page.months.map((month) => (
              <li key={month.month}>
                <strong>{month.month}</strong>
                <span className="id-detalj">
                  {t("ownerMonth", { cost: number.format(month.cost_sek), pages: number.format(month.pages), revenue: number.format(month.revenue_sek), test: number.format(month.test_revenue_sek) })}
                  {month.searches ? ` · ${t("ownerMonthSearches", { n: number.format(month.searches) })}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <p className="id-detalj">
            {page.cost_per_page_sek === null || page.cost_per_page_sek === undefined
              ? t("ownerNoCost", { tokens: number.format(page.page_tokens) })
              : t("ownerCost", { cost: number.format(page.cost_per_page_sek), factor: number.format(page.settings.ai_factor), implied: number.format(page.factor_page_tokens ?? 0), tokens: number.format(page.page_tokens) })}
          </p>
          {/* The web search (TOKEN-30, CAT-172): its price is checked against what it has cost. */}
          {typeof page.cost_per_search_sek === "number" ? (
            <p className="id-detalj">
              {t("ownerSearchCost", {
                cost: number.format(page.cost_per_search_sek),
                factor: number.format(page.settings.ai_factor),
                implied: number.format(page.factor_search_tokens ?? 0),
                tokens: number.format(page.search_tokens ?? 24),
              })}
            </p>
          ) : null}
        </section>
        <ReviewersCard t={t} reviewers={reviewers} give={give} take={take} />
      </div>
      <div className="id-kolumn">
        <section className="tm-kort">
          <h2>{t("ownerSettings")}</h2>
          <form
            className="id-formular"
            onSubmit={(event) => {
              event.preventDefault();
              if (change) void run(() => change(given));
            }}
          >
            {field("ai_factor", "ownerAiFactor", "0.1")}
            {field("storage_factor", "ownerStorageFactor", "0.1")}
            {field("monthly_budget_sek", "ownerMonthlyBudget")}
            {field("daily_cap_person", "ownerCapPerson")}
            {field("daily_cap_club", "ownerCapClub")}
            {field("usd_sek", "ownerUsdSek", "0.01")}
            {field("price_in_usd", "ownerPriceIn", "0.01")}
            {field("price_out_usd", "ownerPriceOut", "0.01")}
            <button type="submit" className="tm-knapp primar" disabled={busy || !change}>
              {t("save")}
            </button>
          </form>
          <Problem text={problem} />
        </section>
      </div>
    </div>
  );
}

/** Granskare i Catalog (KONTO-30, ID6, CAT-165): the owner gives the role to someone who has
 * logged in to ID, and takes it back. Catalog asks for it at every call, so it applies at once. */
function ReviewersCard({ t, reviewers, give, take }: { t: T; reviewers?: Grant[]; give?: Actions["giveReviewer"]; take?: Actions["takeReviewer"] }) {
  const [busy, problem, run] = useAction();
  return (
    <section className="tm-kort" aria-labelledby="granskare">
      <h2 id="granskare">{t("reviewersTitle")}</h2>
      <p className="id-detalj">{t("reviewersIntro")}</p>
      {reviewers?.length ? (
        <ul className="id-lista">
          {reviewers.map((grant) => (
            <li key={grant.id}>
              <p className="id-namn">{grant.person.name}</p>
              <div className="id-knappar">
                <button type="button" className="tm-knapp" disabled={busy || !take} aria-label={t("reviewersTakeNamed", { name: grant.person.name })} onClick={() => run(() => take?.(grant.person.id) ?? Promise.resolve(null))}>
                  {t("reviewersTake")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="id-detalj">{t("reviewersNone")}</p>
      )}
      <Problem text={problem} />
      <InviteForm t={t} submitLabel="reviewersGive" onSend={(email) => give?.(email) ?? Promise.resolve(null)} />
    </section>
  );
}

function SeparateCard({ t }: { t: T }) {
  return (
    <section className="tm-kort">
      <h2>{t("separateTitle")}</h2>
      <p>{t("separateText")}</p>
    </section>
  );
}

function NewClubCard({ t, create }: { t: T; create?: Actions["createClub"] }) {
  const [name, setName] = useState("");
  const [busy, problem, run] = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => create?.(name.trim()) ?? Promise.resolve(null))) setName("");
  };
  return (
    <section className="tm-kort" aria-labelledby="ny-klubb">
      <h2 id="ny-klubb">{t("newClub")}</h2>
      <form className="id-formular" onSubmit={submit}>
        <label htmlFor="klubbnamn">{t("clubName")}</label>
        <input id="klubbnamn" value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="tm-knapp primar" disabled={busy || !name.trim()}>
          {t("create")}
        </button>
      </form>
      <Problem text={problem} />
    </section>
  );
}

function InviteForm({ t, submitLabel, onSend, children }: { t: T; submitLabel: TextKey; onSend: (email: string) => Promise<string | null>; children?: ReactNode }) {
  const [email, setEmail] = useState("");
  const [busy, problem, run] = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => onSend(email.trim()))) setEmail("");
  };
  return (
    <form className="id-formular" onSubmit={submit}>
      <label htmlFor="inbjudan-epost">{t("email")}</label>
      <input id="inbjudan-epost" type="email" autoComplete="off" value={email} required onChange={(e) => setEmail(e.target.value)} />
      {children}
      <button type="submit" className="tm-knapp primar" disabled={busy || !email.trim()}>
        {t(submitLabel)}
      </button>
      <Problem text={problem} />
    </form>
  );
}

/** A form that opens from the button in its card's heading (bild Klubb): Bjud in and Ny träff. */
function useFold(id: string, label: string): [ReactNode, (form: ReactNode) => ReactNode] {
  const [open, setOpen] = useState(false);
  return [
    <button key="knapp" type="button" className="tm-knapp mjuk" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      {label}
    </button>,
    (form) => (
      <div id={id} hidden={!open}>
        {form}
      </div>
    ),
  ];
}

/** One member. Ändra shows what the admin can do with them; anyone may leave. */
function MemberRow({ t, member, club, me, admin, busy, run, actions, language }: { t: T; member: ClubPage["members"][number]; club: string; me: boolean; admin: boolean; busy: boolean; run: (work: () => Promise<string | null>) => Promise<boolean>; actions: Actions; language: Language }) {
  const [open, setOpen] = useState(false);
  const { id, name } = member.person;
  return (
    <li className="id-rollrad">
      <div className="id-rollrad-topp">
        <span className="id-symbol"><AccountIcon /></span>
        <div>
          <p className="id-namn">{name}</p>
          <p className="id-detalj">{t("memberSince", { date: date(member.since, language) })}</p>
        </div>
        <div className="id-knappar">
          <RoleChip t={t} role={member.role} />
          {me ? (
            <button type="button" className="tm-knapp" disabled={busy} onClick={() => run(() => actions.removeMember?.(club, id) ?? Promise.resolve(null))}>
              {t("leave")}
            </button>
          ) : admin ? (
            <button type="button" className="tm-knapp" aria-expanded={open} aria-label={t(open ? "doneNamed" : "changeNamed", { name })} onClick={() => setOpen(!open)}>
              {open ? t("done") : t("change")}
            </button>
          ) : null}
        </div>
      </div>
      {admin && !me ? (
        <div className="id-knappar" hidden={!open}>
          <button
            type="button"
            className="tm-knapp"
            disabled={busy}
            aria-label={t(member.role === "admin" ? "makeMemberNamed" : "makeAdminNamed", { name })}
            onClick={() => run(() => actions.changeRole?.(club, id, member.role === "admin" ? "member" : "admin") ?? Promise.resolve(null))}
          >
            {t(member.role === "admin" ? "makeMember" : "makeAdmin")}
          </button>
          <button type="button" className="tm-knapp" disabled={busy} aria-label={t("removeNamed", { name })} onClick={() => run(() => actions.removeMember?.(club, id) ?? Promise.resolve(null))}>
            {t("remove")}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function ClubView({ t, page, balance, me, actions, language, navigate }: { t: T; page: ClubPage; /** The club's tokens, when they could be fetched. */ balance?: TokenBalance; me: string; actions: Actions; language: Language; navigate?: Navigate }) {
  const admin = page.club.role === "admin";
  const [busy, problem, run] = useAction();
  const [inviteButton, inviteFold] = useFold("bjud-in", t("invite"));
  const [meetButton, meetFold] = useFold("ny-traff", t("newMeet"));
  const buyFor = `${PATHS.tokens}?${new URLSearchParams({ klubb: page.club.id })}`;
  return (
    <div className="id-raster">
      <div className="id-ingress">
        <p className="id-overrubrik">{t("club")}</p>
        <h1>{page.club.name}</h1>
      </div>
      <div className="id-kolumn">
        <section className="tm-kort" aria-labelledby="medlemmar">
          <div className="id-rubrikrad">
            <h2 id="medlemmar">{t("members", { count: page.members.length })}</h2>
            {admin ? inviteButton : null}
          </div>
          {admin ? inviteFold(<InviteForm t={t} submitLabel="send" onSend={(email) => actions.invite?.(page.club.id, email) ?? Promise.resolve(null)} />) : null}
          <ul className="id-lista">
            {page.members.map((member) => (
              <MemberRow key={member.person.id} t={t} member={member} club={page.club.id} me={member.person.id === me} admin={admin} busy={busy} run={run} actions={actions} language={language} />
            ))}
            {page.invitations?.map((invitation) => (
              <li key={invitation.id}>
                <span className="id-symbol"><AccountIcon /></span>
                <div>
                  <p className="id-namn">{invitation.sent_to}</p>
                  <p className="id-detalj">{t("invitedAt", { date: date(invitation.at, language) })}</p>
                </div>
                <div className="id-knappar">
                  <span className="id-chip id-chip-invited">{t("invited")}</span>
                  <button type="button" className="tm-knapp" disabled={busy} aria-label={t("withdrawNamed", { address: invitation.sent_to })} onClick={() => run(() => actions.withdraw?.(invitation.id) ?? Promise.resolve(null))}>
                    {t("withdraw")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <Problem text={problem} />
        </section>
        <MeetsCard
          t={t}
          meets={page.meets ?? []}
          navigate={navigate}
          language={language}
          empty="noMeets"
          heading={
            <>
              <div className="id-rubrikrad">
                <h2 id="traffar">{t("clubMeets")}</h2>
                {admin ? meetButton : null}
              </div>
              {admin ? meetFold(<MeetForm t={t} id="traff" submitLabel="add" onSave={(meet) => actions.createMeet?.(page.club.id, meet) ?? Promise.resolve(null)} />) : null}
            </>
          }
        />
      </div>
      <div className="id-kolumn">
        {balance ? (
          <section className="tm-kort" aria-labelledby="klubbens-saldo">
            <div className="id-rubrikrad">
              <h2 id="klubbens-saldo">{t("clubBalance")}</h2>
              {admin ? (
                <a className="tm-knapp mjuk" href={buyFor} aria-label={t("clubBuyNamed", { name: page.club.name })} onClick={linkClick(navigate, buyFor)}>
                  {t("clubBuy")}
                </a>
              ) : null}
            </div>
            <BalanceFigure t={t} balance={balance} language={language} />
            <p className="id-detalj">{t("clubPays")}</p>
          </section>
        ) : null}
        <SeparateCard t={t} />
      </div>
    </div>
  );
}

function FleetView({ t, page, actions, language }: { t: T; page: FleetPage; actions: Actions; language: Language }) {
  return (
    <SharingView t={t} title="fleetTitle" name={page.title} intro="fleetIntro" none="notShared" grants={page.grants} invitations={page.invitations} actions={actions} language={language}
      share={(email, role) => actions.shareFleet?.(page.owner.id, email, role) ?? Promise.resolve(null)} />
  );
}

/** Dela modulen and Dela stationen (KONTO-36): the owner's, or the admin's of the club that owns
 * it. The app sent the person here, and the page leads back. */
function SharedView({ t, page, actions, language }: { t: T; page: ResourcePage; actions: Actions; language: Language }) {
  const kind = page.resource.kind as SharedKind;
  return (
    <SharingView t={t} title={`${kind}Title`} name={thingName(page.title)} intro={`${kind}Intro`} none={`${kind}NotShared`} grants={page.grants} invitations={page.invitations} actions={actions} language={language}
      share={(email, role) => actions.shareResource?.(kind, page.resource.id, email, role) ?? Promise.resolve(null)}
      back={<a className="tm-knapp" href={page.link}>{t("backTo", { app: SHARED_APP[kind] })}</a>} />
  );
}

type SharingProps = { t: T; title: TextKey; name: string; intro: TextKey; none: TextKey; grants: Grant[]; invitations: Invitation[]; actions: Actions; language: Language; share: (email: string, role: FleetRole) => Promise<string | null>; back?: ReactNode };

function SharingView({ t, title, name, intro, none, grants, invitations, actions, language, share, back }: SharingProps) {
  const [role, setRole] = useState<FleetRole>("viewer");
  const [busy, problem, run] = useAction();
  return (
    <div className="id-kolumn">
      <div>
        <p className="id-overrubrik">{name}</p>
        <h1>{t(title)}</h1>
        <p>{t(intro)}</p>
        {back}
      </div>
      <section className="tm-kort" aria-labelledby="delad-med">
        <h2 id="delad-med">{t("sharedWith")}</h2>
        {grants.length === 0 && invitations.length === 0 ? <p className="id-detalj">{t(none)}</p> : null}
        <ul className="id-lista">
          {grants.map((grant) => (
            <li key={grant.id}>
              <p className="id-namn">{grant.person.name}</p>
              <div className="id-knappar">
                <RoleChip t={t} role={grant.role} />
                <button type="button" className="tm-knapp" disabled={busy} aria-label={t("stopSharingNamed", { name: grant.person.name })} onClick={() => run(() => actions.stopSharing?.(grant.id) ?? Promise.resolve(null))}>
                  {t("stopSharing")}
                </button>
              </div>
            </li>
          ))}
          {invitations.map((invitation) => (
            <li key={invitation.id}>
              <div>
                <p className="id-namn">{t("sentTo", { address: invitation.sent_to })}</p>
                <p className="id-detalj">{t("invitedAt", { date: date(invitation.at, language) })}</p>
              </div>
              <div className="id-knappar">
                <RoleChip t={t} role={invitation.role} />
                <button type="button" className="tm-knapp" disabled={busy} aria-label={t("withdrawNamed", { address: invitation.sent_to })} onClick={() => run(() => actions.withdraw?.(invitation.id) ?? Promise.resolve(null))}>
                  {t("withdraw")}
                </button>
              </div>
            </li>
          ))}
        </ul>
        <Problem text={problem} />
      </section>
      <section className="tm-kort" aria-labelledby="dela">
        <h2 id="dela">{t("share")}</h2>
        <InviteForm t={t} submitLabel="send" onSend={(email) => share(email, role)}>
          <fieldset className="id-val">
            <legend>{t("right")}</legend>
            {(["viewer", "editor"] as const).map((choice) => (
              <label key={choice}>
                <input type="radio" name="ratt" value={choice} checked={role === choice} onChange={() => setRole(choice)} /> {t(choice)}
              </label>
            ))}
          </fieldset>
        </InviteForm>
      </section>
    </div>
  );
}

/** What the page can do without: null when it could not be fetched, but not when logged out. */
const orNull = <R,>(asked: Promise<R>): Promise<R | null> =>
  asked.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) throw error;
    return null;
  });

async function readPage(route: Route): Promise<Data> {
  switch (route.page) {
    case "account": {
      const [clubs, meets, invitations, tokens, fleets, resources] = await Promise.all([
        api.clubs(), api.meets(), api.invitations(), api.tokens(), orNull(api.fleets()), orNull(api.resources()),
      ]);
      return { clubs, meets, invitations, tokens, fleets, resources };
    }
    case "invitations":
      return { invitations: await api.invitations() };
    case "owner": {
      const [owner, reviewers] = await Promise.all([api.owner(), api.reviewers()]);
      return { owner, reviewers };
    }
    case "tokens": {
      const [tokens, shop, clubs, use] = await Promise.all([api.tokens(), api.shop(), api.clubs(), orNull(api.tokenUse())]);
      return { tokens, shop, clubs, use };
    }
    case "clubs":
      return { clubs: await api.clubs() };
    case "club": {
      const [club, tokens] = await Promise.all([api.club(route.id ?? ""), orNull(api.tokens())]);
      return { club, tokens };
    }
    case "shared":
      return { shared: await api.resource(route.kind ?? "module", route.id ?? "") };
    case "fleet":
      return { fleet: await api.fleet(route.id ?? "") };
    case "meets":
      return { meets: await api.meets() };
    case "meet":
      return { meet: await api.meet(route.id ?? "") };
    case "remove":
      return { removal: await api.removalPlan() };
    case "help": {
      const version = await api.version().catch(() => null);
      return { version: version?.commit?.slice(0, 7) ?? undefined };
    }
    default:
      return {};
  }
}

/** The web app: reads the session, follows the address and fetches what the page shows. */
export function App({ initialLanguage }: { initialLanguage: Language }) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [{ route, visit }, setView] = useState(() => ({ route: routeFor(window.location.pathname), visit: 0 }));
  const [session, setSession] = useState<Session | null>(null);
  const [offline, setOffline] = useState(false);
  const [data, setData] = useState<Data>({});
  const moved = useRef(false);
  const currentVisit = useRef(0);
  const latestRead = useRef(0);
  const t: T = (key, vars) => text(language, key, vars);

  // Invalidate pending work immediately, even before React commits the next view.
  // An A → B → A round trip is a new visit, as is ending the session on A.
  const open = useCallback((next: Route) => {
    setView({ route: next, visit: ++currentVisit.current });
    setData({});
    setOffline(false);
  }, []);

  const navigate = useCallback((href: string) => {
    window.history.pushState(null, "", href);
    moved.current = true;
    open(routeFor(href));
  }, [open]);

  useEffect(() => {
    const onPop = () => open(routeFor(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [open]);

  useEffect(() => {
    let active = true;
    api.session().then(
      (initial) => { if (active) setSession(initial); },
      () => { if (active) setOffline(true); },
    );
    return () => { active = false; };
  }, []);

  const load = useCallback(async () => {
    if (!session?.account || currentVisit.current !== visit) return;
    const read = ++latestRead.current;
    const current = () => currentVisit.current === visit && latestRead.current === read;
    try {
      const result = await readPage(route);
      if (current()) setData(result);
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && error.status === 404) open({ page: "missing" });
      else if (error instanceof ApiError && error.status === 401) {
        open(route);
        setSession({ account: null, logout_url: null, owner: false });
      } else setOffline(true);
    }
  }, [route, session, visit, open]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = `${text(language, TITLES[route.page])} · TrainMeet ID`;
  }, [language, route]);

  useEffect(() => {
    if (moved.current) document.querySelector<HTMLElement>("#innehall")?.focus();
  }, [route]);

  /** Do something, then fetch the page again. Null when it went well, otherwise what ID said. */
  const act = <R,>(work: () => Promise<R>, after?: (result: R) => void, refresh = true) => async (): Promise<string | null> => {
    if (visit !== currentVisit.current) return null;
    try {
      const result = await work();
      if (visit !== currentVisit.current) return null;
      after?.(result);
      if (refresh) await load();
      return null;
    } catch (error) {
      if (visit !== currentVisit.current) return null;
      if (error instanceof ApiError) return error.problem ?? t(`problem_${error.code ?? "conflict"}` as TextKey);
      return t("offline");
    }
  };

  const actions: Actions = {
    createClub: (name) => act(() => api.createClub(name), (club) => navigate(clubPath(club.id)))(),
    invite: (club, email) => act(() => api.inviteToClub(club, email))(),
    removeMember: (club, person) =>
      act(
        () => api.removeMember(club, person),
        () => person === session?.account?.id && navigate(PATHS.clubs),
      )(),
    withdraw: (invitation) => act(() => api.withdraw(invitation))(),
    answer: (invitation, accept) => act(() => api.answer(invitation, accept))(),
    shareFleet: (owner, email, role) => act(() => api.inviteToFleet(owner, email, role))(),
    shareResource: (kind, id, email, role) => act(() => api.inviteToResource(kind, id, email, role))(),
    stopSharing: (grant) => act(() => api.removeGrant(grant))(),
    createMeet: (club, meet) => act(() => api.createMeet(club, meet), (made) => navigate(meetPath(made.id)))(),
    changeMeet: (meet, change) => act(() => api.changeMeet(meet, change))(),
    removeMeet: (meet, club) => act(() => api.removeMeet(meet), () => navigate(clubPath(club)))(),
    giveRole: (meet, person, role) => act(() => api.giveAtMeet(meet, person, role))(),
    takeRole: (grant) => act(() => api.removeGrant(grant))(),
    sendHelp: (request) => act(() => api.help(request))(),
    changeRole: (club, person, role) => act(() => api.changeRole(club, person, role))(),
    connectOwnAi: (owner, change) => act(() => api.connectOwnAi(owner, change))(),
    removeOwnAi: (owner) => act(() => api.removeOwnAi(owner))(),
    changeOwner: (settings) => act(() => api.changeOwner(settings))(),
    giveReviewer: (email) => act(() => api.giveReviewer(email))(),
    takeReviewer: (person) => act(() => api.takeReviewer(person))(),
    buy: (purchase) => act(() => api.buy(purchase), (checkout) => window.location.assign(checkout.url), false)(),
    removeAccount: act(api.removeAccount, (result) => window.location.assign(result.hub_removal_pending ? "/?borttaget=vantar" : "/?borttaget=1"), false),
  };

  return (
    <Shell
      visit={visit}
      route={route}
      language={language}
      host={window.location.host}
      session={session}
      offline={offline}
      search={window.location.search}
      path={window.location.pathname + window.location.search}
      data={data}
      actions={actions}
      navigate={navigate}
      onLanguage={() => {
        const next: Language = language === "sv" ? "en" : "sv";
        setLanguage(next);
        storeLanguage(next);
      }}
      onLogOut={() => {
        open(route);
        setSession(null);
        api.logOut().then((after) => {
          if (after.logout_url) window.location.assign(after.logout_url);
          else setSession(after);
        }, () => setOffline(true));
      }}
    />
  );
}
