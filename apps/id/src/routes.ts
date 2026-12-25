// The pages are addresses of their own, so a link in a mail opens the right page. ID's API
// gives index.html for each of them (id/app.py). The tabs are Konto, Klubbar, Träffar and
// Tokens (KONTO-38).

export type Page = "account" | "clubs" | "club" | "meets" | "meet" | "tokens" | "owner" | "invitations" | "fleet" | "shared" | "help" | "remove" | "missing";
/** What ID shares besides a fleet: a module in CAD and a station in TKL (KONTO-36). */
export type SharedKind = "module" | "station";
export type Route = { page: Page; id?: string; kind?: SharedKind };

export const PATHS = {
  account: "/",
  clubs: "/klubbar",
  meets: "/traffar",
  tokens: "/tokens",
  owner: "/agare",
  invitations: "/inbjudningar",
  help: "/hjalp",
  remove: "/konto/ta-bort",
} as const;

export const clubPath = (id: string) => `/klubbar/${id}`;
export const fleetPath = (owner: string) => `/vagnparker/${owner}`;
export const meetPath = (id: string) => `/traffar/${id}`;

export const sharedPath = (kind: SharedKind, id: string) => `/dela/${kind}/${encodeURIComponent(id)}`;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATTERNS: [RegExp, Page][] = [
  [new RegExp(`^/klubbar/(${UUID})$`), "club"],
  [new RegExp(`^/vagnparker/(${UUID})$`), "fleet"],
  [new RegExp(`^/traffar/(${UUID})$`), "meet"],
];

export function routeFor(address: string): Route {
  const typed = (address.split(/[?#]/)[0] ?? "/").replace(/\/+$/, "");
  const path = typed.toLowerCase() || "/";
  const fixed = (Object.entries(PATHS) as [Page, string][]).find(([, p]) => p === path);
  if (fixed) return { page: fixed[0] };
  for (const [pattern, page] of PATTERNS) {
    const match = pattern.exec(path);
    if (match) return { page, id: match[1] };
  }
  // A station's id is the owner's own, with capitals as they wrote them.
  const shared = /^\/dela\/(module|station)\/([A-Za-z0-9][A-Za-z0-9._:-]{0,79})$/.exec(typed.replace(/%3A/gi, ":"));
  if (shared) return { page: "shared", kind: shared[1] as SharedKind, id: shared[2] };
  return { page: "missing" };
}

/** Which tab a page belongs to. */
export function tabOf(page: Page): Page {
  if (page === "club") return "clubs";
  if (page === "meet") return "meets";
  if (page === "invitations" || page === "fleet" || page === "shared" || page === "help" || page === "remove") return "account";
  if (page === "owner") return "tokens";
  return page;
}
