// ID's API with the types generated from the contracts (#67,
// contracts/id.openapi.json -> contracts/id.d.ts). Nothing here is typed by hand.
import type { SharedKind } from "./routes";
import type { components } from "../../../contracts/id";

type Schemas = components["schemas"];
export type Session = Schemas["trainmeet.id-1.session"];
export type Account = Schemas["trainmeet.id-1.account"];
export type Club = Schemas["trainmeet.id-1.club"];
export type ClubPage = Schemas["trainmeet.id-1.club-page"];
export type Member = Schemas["trainmeet.id-1.member"];
export type Invitation = Schemas["trainmeet.id-1.invitation"];
export type FleetAccess = Schemas["trainmeet.id-1.fleet-access"];
export type FleetPage = Schemas["trainmeet.id-1.fleet-page"];
export type Grant = Schemas["trainmeet.id-1.grant"];
export type Problem = Schemas["trainmeet.id-1.problem"];
export type ProblemCode = Problem["code"];
export type Role = Invitation["role"];
export type ResourceAccess = Schemas["trainmeet.id-1.resource-access"];
export type ResourcePage = Schemas["trainmeet.id-1.resource-page"];
export type FleetRole = Schemas["trainmeet.id-1.fleet-invite"]["role"];
export type Meet = Schemas["trainmeet.id-1.meet"];
export type MeetPage = Schemas["trainmeet.id-1.meet-page"];
export type MeetRole = Schemas["trainmeet.id-1.meet-grant"]["role"];
export type NewMeet = Schemas["trainmeet.id-1.new-meet"];
export type HelpRequest = Schemas["trainmeet.id-1.help-request"];
export type AppKey = HelpRequest["app"];
export type Version = Schemas["trainmeet.id-1.version"];
export type RemovalPlan = Schemas["trainmeet.id-1.removal-plan"];
export type ClubRole = Schemas["trainmeet.id-1.club-role-change"]["role"];
/** A balance of TrainMeet tokens, the person's or a club's (#79, TOKEN-01). */
export type TokenBalance = Schemas["trainmeet.id-1.token-balance"];
/** The packages, and whether buying is open: only Stripe's test mode yet (TOKEN-02, MOMS). */
export type TokenShop = Schemas["trainmeet.id-1.token-shop"];
/** The latest draws and today's use of the caps per day (TOKEN-18). */
export type TokenUse = Schemas["trainmeet.id-1.token-use"];
export type TokenPurchase = Schemas["trainmeet.id-1.token-purchase"];
export type TokenCheckout = Schemas["trainmeet.id-1.token-checkout"];
/** Egen AI på kontot (TOKEN-03): the key is sent when it is put in, and never shown again. */
export type OwnAiChange = Schemas["trainmeet.id-1.own-ai-change"];
export type OwnAiState = Schemas["trainmeet.id-1.own-ai-state"];
/** Ägarsidan (TOKEN-05): for TrainMeet's owners. */
export type OwnerPage = Schemas["trainmeet.id-1.owner-page"];
export type TokenSettings = Schemas["trainmeet.id-1.token-settings"];
/** Granskare i Catalog (KONTO-30, ID6): given and taken on the owner page. */
export type ReviewerGrant = Schemas["trainmeet.id-1.reviewer-grant"];

/** The person's file, from ID and Catalog (KONTO-31). The browser fetches it itself. */
export const EXPORT_HREF = "/api/id/1/account/export";

/** ID said no, with a code the web app has a text for, or something else went wrong. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ProblemCode | null,
    readonly problem: string | null,
  ) {
    super(`ID svarade ${status}${code ? ` (${code})` : ""}`);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: { Accept: "application/json" } };
  if (body !== undefined) {
    init.headers = { ...init.headers, "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  if (!response.ok) {
    let code: ProblemCode | null = null;
    let message: string | null = null;
    try {
      const problem = (await response.json()) as Partial<Problem>;
      code = typeof problem.code === "string" ? problem.code : null;
      message = typeof problem.message === "string" ? problem.message : null;
    } catch {
      code = null;
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const A = "/api/id/1";

/** The login: the browser goes to Keycloak itself, and comes back to `next`. */
export function loginHref(next: string, language: string): string {
  return `${A}/login?${new URLSearchParams({ next, lang: language })}`;
}

export const api = {
  session: () => call<Session>("GET", `${A}/session`),
  logOut: () => call<Session>("DELETE", `${A}/session`),
  clubs: () => call<Club[]>("GET", `${A}/clubs`),
  createClub: (name: string) => call<Club>("POST", `${A}/clubs`, { name }),
  club: (id: string) => call<ClubPage>("GET", `${A}/clubs/${id}`),
  inviteToClub: (id: string, email: string) => call<Invitation>("POST", `${A}/clubs/${id}/invitations`, { email }),
  removeMember: (club: string, person: string) => call<ClubPage | undefined>("DELETE", `${A}/clubs/${club}/members/${person}`),
  fleets: () => call<FleetAccess[]>("GET", `${A}/fleets`),
  resources: () => call<ResourceAccess[]>("GET", `${A}/resources`),
  resource: (kind: SharedKind, id: string) => call<ResourcePage>("GET", `${A}/resources/${kind}/${encodeURIComponent(id)}`),
  inviteToResource: (kind: SharedKind, id: string, email: string, role: FleetRole) =>
    call<Invitation>("POST", `${A}/resources/${kind}/${encodeURIComponent(id)}/invitations`, { email, role }),
  fleet: (owner: string) => call<FleetPage>("GET", `${A}/fleets/${owner}`),
  inviteToFleet: (owner: string, email: string, role: FleetRole) =>
    call<Invitation>("POST", `${A}/fleets/${owner}/invitations`, { email, role }),
  removeGrant: (grant: string) => call<{ id: string }>("DELETE", `${A}/grants/${grant}`),
  invitations: () => call<Invitation[]>("GET", `${A}/invitations`),
  answer: (invitation: string, accept: boolean) => call<Invitation>("POST", `${A}/invitations/${invitation}/answer`, { accept }),
  withdraw: (invitation: string) => call<{ id: string }>("DELETE", `${A}/invitations/${invitation}`),
  version: () => call<Version>("GET", "/api/version"),
  help: (request: HelpRequest) => call<{ sent: true }>("POST", `${A}/help`, request),
  removalPlan: () => call<RemovalPlan>("GET", `${A}/account/removal`),
  removeAccount: () => call<Schemas["trainmeet.id-1.removed-session"]>("POST", `${A}/account/remove`, { confirm: true }),
  changeRole: (club: string, person: string, role: ClubRole) => call<ClubPage>("PUT", `${A}/clubs/${club}/members/${person}`, { role }),
  meets: () => call<Meet[]>("GET", `${A}/meets`),
  meet: (id: string) => call<MeetPage>("GET", `${A}/meets/${id}`),
  createMeet: (club: string, meet: NewMeet) => call<Meet>("POST", `${A}/clubs/${club}/meets`, meet),
  changeMeet: (id: string, meet: NewMeet) => call<MeetPage>("PUT", `${A}/meets/${id}`, meet),
  removeMeet: (id: string) => call<{ id: string }>("DELETE", `${A}/meets/${id}`),
  giveAtMeet: (id: string, person: string, role: MeetRole) => call<MeetPage>("POST", `${A}/meets/${id}/grants`, { person, role }),
  tokens: () => call<TokenBalance[]>("GET", `${A}/tokens`),
  shop: () => call<TokenShop>("GET", `${A}/tokens/shop`),
  tokenUse: () => call<TokenUse>("GET", `${A}/tokens/use`),
  buy: (purchase: TokenPurchase) => call<TokenCheckout>("POST", `${A}/tokens/purchases`, purchase),
  connectOwnAi: (owner: string, change: OwnAiChange) =>
    call<OwnAiState>("PUT", `${A}/tokens/own-ai?${new URLSearchParams({ owner })}`, change),
  removeOwnAi: (owner: string) => call<null>("DELETE", `${A}/tokens/own-ai?${new URLSearchParams({ owner })}`),
  owner: () => call<OwnerPage>("GET", `${A}/owner`),
  changeOwner: (settings: TokenSettings) => call<OwnerPage>("PUT", `${A}/owner/settings`, settings),
  reviewers: () => call<Grant[]>("GET", `${A}/owner/reviewers`),
  giveReviewer: (email: string) => call<Grant[]>("POST", `${A}/owner/reviewers`, { email } satisfies ReviewerGrant),
  takeReviewer: (person: string) => call<Grant[]>("DELETE", `${A}/owner/reviewers/${person}`),
};
