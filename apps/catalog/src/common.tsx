// What the pages share: the texts for a vehicle, the dialog and the error line.
import { linkClick, type Navigate } from "@trainmeet/design";
import { useEffect, useRef, useSyncExternalStore, type ReactNode, type SyntheticEvent } from "react";
import { ApiError, type FleetChoice, type FleetRight, type Vehicle, type VehicleKind, type VehicleList, type VehicleState } from "./api";
import type { Language, TextKey } from "./i18n";
import { vehicleName } from "./names";

export type T = (key: TextKey, vars?: Record<string, string | number>) => string;
export type Ctx = {
  t: T;
  language: Language;
  navigate?: Navigate;
  replace?: Navigate;
  /** The right in the fleet the person works in (#49): their own unless shared with them. */
  right?: FleetRight;
  /** Whose fleet it is, when it is someone else's (CAT-50). */
  fleetTitle?: string;
  /** Where the owner shares the fleet in TrainMeet ID (CAT-44). */
  shareUrl?: string | null;
  /** Work in another fleet, on the same page: null for the person's own (CAT-50). */
  workIn?: (owner: string | null) => void;
  /** Catalog said no in someone else's fleet: ask again which fleets are shared (CAT-48). */
  askFleets?: () => void;
  /** Something written on the page is not saved: ask before another page is opened. */
  hold?: (unsaved: boolean) => void;
  /** The fleets the person can work in: their own first (CAT-50). */
  fleets?: FleetChoice[] | null;
  /** The tokens left on the person's own account (TOKEN-01), from the session. */
  tokens?: number | null;
  /** Tokens in TrainMeet ID, where one buys more (TOKEN-01), from the session. */
  tokensUrl?: string | null;
};

/** A no that comes when the sharing has ended or the right has changed while one works in the
 * fleet. The app then asks again, and leaves a fleet that is no longer shared (CAT-48). */
export function noInFleet(ctx: Ctx, failure: unknown): void {
  if (failure instanceof ApiError && (failure.status === 404 || failure.status === 403)) ctx.askFleets?.();
}

/** While unsaved is true, the app asks before it leaves the page, and so does the browser. */
export function useHold(ctx: Ctx, unsaved: boolean): void {
  const { hold } = ctx;
  useEffect(() => {
    if (!unsaved) return;
    const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
    hold?.(true);
    window.addEventListener("beforeunload", leaving);
    return () => {
      hold?.(false);
      window.removeEventListener("beforeunload", leaving);
    };
  }, [hold, unsaved]);
}

/** Avbryt is a yes to leave what is written: it goes back without a question. */
export function cancelClick(ctx: Ctx, href: string) {
  const { navigate } = ctx;
  return linkClick(
    navigate &&
      ((to) => {
        ctx.hold?.(false);
        navigate(to);
      }),
    href,
  );
}

/** The owner may do everything; someone the fleet is shared with less (CAT-46). */
export const isOwner = (ctx: Ctx) => (ctx.right ?? "owner") === "owner";
export const mayEdit = (ctx: Ctx) => (ctx.right ?? "owner") !== "view";

export const kindText = (t: T, kind: VehicleKind | null | undefined) => (kind ? t(`kind_${kind}` as TextKey) : "");
export const stateText = (t: T, state: VehicleState) => t(`state_${state}` as TextKey);

/** The vehicle's name, "Hbis 2253", or "Untitled draft". */
export function title(t: T, vehicle: Pick<Vehicle, "litt" | "number">): string {
  return vehicleName(vehicle) || t("draftTitle");
}

/** Kind · operator · scale, what is filled in. */
export function subtitle(t: T, vehicle: Vehicle): string {
  return [kindText(t, vehicle.kind), vehicle.operator, vehicle.scale].filter(Boolean).join(" · ");
}

export function dateText(language: Language, value: string): string {
  const date = value.length === 10 ? new Date(`${value}T12:00:00`) : new Date(value);
  return new Intl.DateTimeFormat(language === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "long" }).format(date);
}

export function timeText(language: Language, value: string): string {
  return new Intl.DateTimeFormat(language === "sv" ? "sv-SE" : "en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** When something was ticked, as people say it: "i dag 09:05", "i går 19:12", then the day. */
export function whenText(t: T, language: Language, value: string, now: Date = new Date()): string {
  const at = new Date(value);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = sameDay(at, now) ? t("today") : sameDay(at, yesterday) ? t("yesterday") : null;
  const locale = language === "sv" ? "sv-SE" : "en-GB";
  const date = day ?? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(at);
  return `${date} ${new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at)}`;
}

/** The time alone when it is today, for a list where the day is known: "14:05". */
export function clockText(t: T, language: Language, value: string, now: Date = new Date()): string {
  const at = new Date(value);
  if (!sameDay(at, now)) return whenText(t, language, value, now);
  return new Intl.DateTimeFormat(language === "sv" ? "sv-SE" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(at);
}

const NUMBERS: Record<Language, string[]> = {
  sv: ["noll", "ett", "två", "tre", "fyra", "fem", "sex", "sju", "åtta", "nio", "tio", "elva", "tolv"],
  en: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"],
};

/** A number in a sentence about vehicles: in words up to twelve. */
export const numberText = (language: Language, n: number): string => NUMBERS[language][n] ?? String(n);

/** "Rc6, B7 och Hbis". */
export function listText(t: T, parts: string[]): string {
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} ${t("and")} ${parts[parts.length - 1]}`;
}

export const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type Counts = Partial<Record<VehicleState, number>>;

/** Where those that are not at home are, in words: "Tre är på Höstträffen och ett är utlånat."
 * With noun, the first part says what it counts: "Tre fordon är på Höstträffen …". */
export function awayText(t: T, language: Language, counts: Counts, meet: string | null, noun = false): string {
  const parts: string[] = [];
  for (const state of ["at_meet", "packed", "lent"] as const) {
    const n = counts[state];
    if (!n) continue;
    const key = noun && parts.length === 0 ? "placeAway" : "summary";
    parts.push(t(`${key}_${state}_${n === 1 ? "one" : "many"}`, { n: numberText(language, n), meet: meet ?? t("atTheMeet") }));
  }
  return parts.length > 0 ? `${upperFirst(listText(t, parts))}.` : "";
}

/** Under Fordon: how many, and where those that are not at home are, in words. The meet's name
 * when they are all at the same one. */
export function fleetSummary(t: T, language: Language, list: Pick<VehicleList, "counts" | "total">, meet: string | null): string {
  const { counts, total } = list;
  const head = total === 1 ? t("fleetSummaryOne") : t("fleetSummary", { n: total });
  const away = awayText(t, language, counts, meet) || (total > 1 ? t("fleetAllHome") : "");
  return away ? `${head} ${away}` : head;
}

/** How many of the vehicles are in each state. */
export function countStates(vehicles: Vehicle[]): Counts {
  const counts: Counts = {};
  for (const { state } of vehicles) counts[state] = (counts[state] ?? 0) + 1;
  return counts;
}

/** The meet the vehicles are at, when it is one and the same. */
export function oneMeet(vehicles: Vehicle[]): string | null {
  const names = new Set(vehicles.filter((vehicle) => vehicle.state === "at_meet").map((vehicle) => vehicle.trip?.name ?? ""));
  return names.size === 1 ? [...names][0] || null : null;
}

/** The text for why something did not work. */
export function problemText(t: T, error: unknown): string {
  if (error instanceof ApiError && error.code) return t(`problem_${error.code}` as TextKey);
  return t("problem_other");
}

export function ErrorLine({ text }: { text: string | null }) {
  return text ? (
    <p className="cat-fel" role="alert">
      {text}
    </p>
  ) : null;
}

export function Crumbs({ ctx, items }: { ctx: Ctx; items: { href?: string; label: string }[] }) {
  return (
    <nav className="cat-smulor" aria-label={ctx.t("crumbs")}>
      <ol>
        {items.map((item) => (
          <li key={item.label}>
            {item.href ? (
              <a href={item.href} onClick={linkClick(ctx.navigate, item.href)}>
                {item.label}
              </a>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A modal dialog with the browser's own focus handling. Escape closes it. */
export function Dialog({ open, title: heading, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // The browser says close a moment after the dialog has closed. A question asked again in between
  // would be closed by it, so the page closes the dialog itself, also at Escape, and does not
  // listen to its own close.
  const closedByPage = useRef(0);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) {
      closedByPage.current += 1;
      dialog.close();
    }
  }, [open]);
  const escaped = (event: SyntheticEvent) => {
    if (event.target !== event.currentTarget) return; // A file input in the dialog says cancel too.
    event.preventDefault();
    onClose();
  };
  const closed = () => {
    if (closedByPage.current > 0) closedByPage.current -= 1;
    else onClose();
  };
  return (
    <dialog ref={ref} className="cat-dialog" aria-label={heading} onCancel={escaped} onClose={closed}>
      <h2>{heading}</h2>
      {children}
    </dialog>
  );
}

/** A button that opens a short list of links or buttons under it. Escape, a click outside and a
 * choice close it. name says what a button that is only a sign is for. */
export function Menu({ label, name, className, children }: { label: string; name?: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const outside = (event: Event) => {
      if (menu.open && !(event.target instanceof Node && menu.contains(event.target))) menu.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menu.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus();
    };
    document.addEventListener("click", outside);
    menu.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", outside);
      menu.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <details ref={ref} className="cat-meny">
      <summary className={className ?? "tm-knapp"} aria-label={name}>
        {label}
      </summary>
      <ul>{children}</ul>
    </details>
  );
}

const WIDE = "(min-width: 1021px)";

/** True where a table with the three steps has room: the computer, and a tablet lying down. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
}

/** The state as a pill: Hemma, Packad, På träffen or Utlånad. */
export function StatePill({ t, state }: { t: T; state: VehicleState }) {
  return <span className={`cat-pill cat-pill-${state}`}>{stateText(t, state)}</span>;
}
