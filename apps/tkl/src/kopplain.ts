// Studio › Koppla in (#85): the calls to TKL's server and what the page says, without React. The
// types are generated from the contracts (contracts/tkl.py); nothing here is typed by hand.
// LocoNet is only in a local TKL: in the cloud the server says why, and the page shows it.
import type { components } from "../../../contracts/tkl";
import { call, Problem, TKL } from "./api";
import { LOCALE, t } from "./i18n";

type Schemas = components["schemas"];
export type KopplaIn = Schemas["trainmeet.tkl-1.koppla-in"];
export type KopplaObject = Schemas["trainmeet.tkl-1.koppla-in.TklKopplaObject"];
export type Card = Schemas["trainmeet.tkl-1.koppla-in.TklCard"];
export type Question = Schemas["trainmeet.tkl-1.koppla-in.TklQuestion"];
export type Loconet = Schemas["trainmeet.tkl-1.koppla-in.TklLoconet"];
export type Port = Schemas["trainmeet.tkl-1.port"];
export type LoconetType = Port["type"];
export type Listen = Schemas["trainmeet.tkl-1.listen"];
export type Heard = Schemas["trainmeet.tkl-1.listen.TklHeard"];
export type ObjectChange = Schemas["trainmeet.tkl-1.object-change"];
export type ObjectKind = ObjectChange["kind"];
export type AddressState = KopplaObject["state"];
export type FeedbackType = NonNullable<ObjectChange["feedback"]>;
export type Answer = Schemas["trainmeet.tkl-1.learn-answer"]["answer"];

const K = `${TKL}/studio/koppla-in`;

/** Every call Koppla in makes; the tests give their own. */
export type Calls = {
  view: () => Promise<KopplaIn>;
  ports: () => Promise<Port[]>;
  connect: (type: LoconetType, port: string | null, channel: number) => Promise<KopplaIn>;
  disconnect: () => Promise<KopplaIn>;
  discover: () => Promise<KopplaIn>;
  module: (card: number, module: string | null) => Promise<KopplaIn>;
  change: (change: ObjectChange, revision: string | null) => Promise<KopplaIn>;
  learn: (kind: ObjectKind, name: string, revision: string | null) => Promise<KopplaIn>;
  answer: (question: number, answer: Answer, object: string | null, revision: string | null) => Promise<KopplaIn>;
  level: (level: number, revision: string | null) => Promise<KopplaIn>;
  listen: () => Promise<Listen>;
  wagon: (trackCircuit: string, occupied: boolean, sensor?: number, revision?: string | null) => Promise<KopplaIn>;
};

function wiring(path: string, method: string, body: unknown, revision: string | null) {
  const headers = revision ? { "X-TrainMeet-Model": revision } : undefined;
  return call<KopplaIn>(K + path, method, body, undefined, undefined, headers);
}

export const kopplaIn: Calls = {
  view: () => call<KopplaIn>(K),
  ports: () => call<Port[]>(`${K}/ports`),
  connect: (type, port, channel) => call<KopplaIn>(`${K}/connect`, "POST", { type, port, channel }),
  disconnect: () => call<KopplaIn>(`${K}/disconnect`, "POST"),
  discover: () => call<KopplaIn>(`${K}/discover`, "POST"),
  module: (card, module) => call<KopplaIn>(`${K}/card`, "PUT", { card, module }),
  change: (change, revision) => wiring("/object", "PUT", change, revision),
  learn: (kind, name, revision) => wiring("/learn", "POST", { kind, name }, revision),
  answer: (question, answer, object, revision) => wiring("/answer", "POST", { question, answer, object }, revision),
  level: (level, revision) => wiring("/level", "POST", { level }, revision),
  listen: () => call<Listen>(`${K}/lyssna`),
  wagon: (trackCircuit, occupied, sensor, revision) =>
    wiring("/latsas", "POST", { track_circuit: trackCircuit, occupied, sensor }, revision ?? null),
};

/** The four states (STUDIO-17), as the page names them. */
export const STATE_LABEL: Record<AddressState, string> = {
  get grey() { return t("Grå · ej kopplad"); },
  get yellow() { return t("Gul · adress angiven"); },
  get green() { return t("Grön · bekräftad på banan"); },
  get without() { return t("Utan adress"); },
};
export const STATE_CLASS: Record<AddressState, string> = { grey: "gra", yellow: "gul", green: "gron", without: "utan" };
export const KIND_TITLE: Record<ObjectKind, string> = {
  get switch() { return t("Växlar"); },
  get signal() { return t("Signaler"); },
  get track_circuit() { return t("Spårledningar"); },
};
export const TYPE_LABEL: Record<LoconetType, string> = {
  locobuffer: "LocoBuffer USB",
  btlocobridge: "BTLocoBridge",
  get pretend() { return t("Låtsas-LocoNet (LocoNet ej ansluten)"); },
};
export const FEEDBACK_LABEL: Record<FeedbackType, string> = {
  get card() { return t("Från kortet"); },
  get sensors() { return t("Två givare"); },
  get none() { return t("Ingen"); },
  get manual() { return t("Manuell"); },
};
export const KINDS: ObjectKind[] = ["switch", "signal", "track_circuit"];

/** What learning by touching does for each kind (STUDIO-04). */
export function learnLabel(kind: ObjectKind): string {
  return kind === "switch" ? t("Lägg om") : kind === "signal" ? t("Skicka kör") : t("Lär in");
}

/** How many objects are in each state, in the states' order. */
export function counts(objects: KopplaObject[]): [AddressState, number][] {
  const order: AddressState[] = ["green", "yellow", "grey", "without"];
  return order.map((s) => [s, objects.filter((o) => o.state === s).length]);
}

/** Where an object's address sits: its card, module and channel (STUDIO-18). */
export function where(object: KopplaObject): string {
  if (object.card === null || object.card === undefined) return "";
  const parts = [t("Kort {card}", { card: object.card })];
  if (object.module) parts.push(object.module);
  if (object.channel) parts.push(`kanal ${object.channel}`);
  return parts.join(" · ");
}

/** Seconds as the page writes them: 2,5. */
export function seconds(value: number): string {
  return String(value).replace(".", ",");
}

/** The address as the row shows it, with a track circuit's släpptid (STUDIO-35). */
export function addressText(object: KopplaObject): string {
  if (object.state === "without") return "–";
  const drop = object.kind === "track_circuit" && object.drop_delay ? t(" · släpptid {seconds} s", { seconds: seconds(object.drop_delay) }) : "";
  if (object.sensors && object.sensors.length > 1) {
    return object.sensors.map((s) =>
      `${s.address}${s.reversed ? t(" · omvänd") : ""} · ${s.confirmed ? t("bekräftad") : t("ej bekräftad")}`
    ).join(", ") + drop;
  }
  if (object.address === null || object.address === undefined) return t("ingen");
  return `${object.address}${object.default ? t(" (förval)") : ""}${object.reversed ? t(" · omvänd") : ""}${drop}`;
}

/** The longest släpptid in seconds (STUDIO-35), as in the contract. */
export const DROP_DELAY_MAX = 60;

export const BLUETOOTH = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

/** Anslut: what is asked, or why it cannot be. */
export function connectAsk(type: LoconetType, port: string, channel: number): { port: string | null; channel: number } | { error: string } {
  if (type === "pretend") return { port: null, channel: 1 };
  const given = port.trim();
  if (!given) return { error: type === "locobuffer" ? t("Välj LocoBufferns port.") : t("Ange BTLocoBridgens adress eller dess parade port.") };
  if (type === "btlocobridge" && !given.startsWith("/dev/") && !BLUETOOTH.test(given)) return { error: t("Ange adressen som AA:BB:CC:DD:EE:FF, eller en port under /dev.") };
  if (type === "locobuffer" && !given.startsWith("/dev/")) return { error: t("LocoBufferns port ligger under /dev.") };
  if (channel < 1 || channel > 30) return { error: t("Kanalen är 1–30.") };
  return { port: given, channel };
}

/** The owner's edit of one row. */
export type EditedSensor = { address: string; reversed: boolean };
export type Edit = {
  revision: string | null;
  address: string;
  without: boolean;
  reversed: boolean;
  feedback: FeedbackType | "";
  straight: string;
  diverging: string;
  dropDelay: string;
  /** null is the original single-address editor. An empty list removes a whole group. */
  sensors: EditedSensor[] | null;
};

export function editOf(object: KopplaObject, revision: string | null = null): Edit {
  return {
    revision,
    address: object.address === null || object.address === undefined ? "" : String(object.address),
    without: object.state === "without",
    reversed: object.reversed ?? false,
    feedback: object.feedback ?? "",
    straight: object.straight ? String(object.straight) : "",
    diverging: object.diverging ? String(object.diverging) : "",
    dropDelay: object.drop_delay ? seconds(object.drop_delay) : "",
    sensors: object.sensors && object.sensors.length > 1
      ? object.sensors.map((s) => ({ address: String(s.address), reversed: s.reversed }))
      : null,
  };
}

/** LocoNet addresses are decimal digits. Number alone would turn 1e2 into 100. */
export const addressNumber = (text: string): number | null => {
  const value = text.trim();
  if (!/^[0-9]+$/.test(value)) return null;
  const found = Number(value);
  return found >= 1 && found <= 4096 ? found : null;
};

/** The change the server takes for an edit, or why it is not one. */
export function changeOf(object: KopplaObject, edit: Edit): { change: ObjectChange } | { error: string } {
  const single = edit.sensors === null;
  const address = single ? addressNumber(edit.address) : null;
  if (single && edit.address.trim() && address === null) return { error: t("Adressen är ett heltal 1–4096.") };
  const change: ObjectChange = {
    kind: object.kind, name: object.name, address, without: edit.without, reversed: single ? edit.reversed : null,
    feedback: null, straight: null, diverging: null, drop_delay: null, sensors: null,
  };
  if (object.kind === "track_circuit") {
    if (edit.sensors !== null) {
      change.sensors = [];
      const used = new Set<number>();
      for (const [i, s] of (edit.without ? [] : edit.sensors).entries()) {
        const n = addressNumber(s.address);
        if (n === null) return { error: t("Ange ett heltal 1–4096 för givare {v} eller ta bort raden.", { v: i + 1 }) };
        if (used.has(n)) return { error: t("Givare {n} finns redan på den här spårledningen.", { n }) };
        used.add(n);
        change.sensors.push({ address: n, reversed: s.reversed });
      }
    } else if ((object.sensors?.length ?? 0) > 1) {
      return { error: t("Granska alla givare på spårledningen innan du sparar.") };
    }
    // Släpptid (STUDIO-35): empty is none; a comma or a point for the decimals.
    const given = edit.dropDelay.trim().replace(",", ".");
    const drop = given ? Number(given) : 0;
    if (!Number.isFinite(drop) || drop < 0 || drop > DROP_DELAY_MAX) return { error: t("Släpptiden är 0–{dropDelayMax} sekunder.", { dropDelayMax: DROP_DELAY_MAX }) };
    change.drop_delay = drop;
  }
  if (object.kind === "switch" && edit.feedback) {
    change.feedback = edit.feedback;
    if (edit.feedback === "sensors") {
      change.straight = addressNumber(edit.straight);
      change.diverging = addressNumber(edit.diverging);
    }
  }
  return { change };
}

/** The time of a heard message, as a clock shows it. */
export function heardAt(heard: Heard): string {
  const at = new Date(heard.at);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString(LOCALE);
}

/** Run a call: the next view, or what went wrong in words with the problems. */
export async function attempt<T>(work: () => Promise<T>): Promise<{ done: T } | { error: string; problems: string[]; refresh: boolean }> {
  try {
    return { done: await work() };
  } catch (error) {
    const problems = error && typeof error === "object" && "problems" in error && Array.isArray(error.problems) ? (error.problems as string[]) : [];
    const refresh = error instanceof Problem && (error.status === 409 || error.status === 412);
    return { error: error instanceof Error ? error.message : t("Det gick inte."), problems, refresh };
  }
}
