// TMBox web's API in the hub (contracts/terminal.py), with the types generated from the
// contracts. One box per tab: the session key lives in sessionStorage and goes as
// Authorization: Bearer for the picture, the keys and the event stream, never in an address.
import type { components } from "../../../contracts/types";

type Schemas = components["schemas"];
// Only an unassigned physical box over MQTT receives a null entry.
type TerminalFrame = Schemas["trainmeet.terminal16.frame"];
export type Frame = TerminalFrame & { entry: NonNullable<TerminalFrame["entry"]> };
export type Ack = Schemas["trainmeet.terminal16.ack"] & { frame: Frame };
export type KeyPress = Schemas["trainmeet.terminal16.key-press"];
export type WebLogin = Schemas["trainmeet.terminal-web-1.login"];
export type WebSession = Schemas["trainmeet.terminal-web-1.session"];
export type Key = Frame["entry"]["commit"];

/** The box as the tab keeps it: the hub's session and the name the box was given. */
export type BoxSession = WebSession & { name: string };

export const STORE = "trainmeet-tmbox";

export function readSession(): BoxSession | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as BoxSession | null;
    return saved?.session_key ? saved : null;
  } catch {
    return null;
  }
}

export function writeSession(value: BoxSession | null): void {
  try {
    if (value) sessionStorage.setItem(STORE, JSON.stringify(value));
    else sessionStorage.removeItem(STORE);
  } catch {
    // A tab without storage keeps the box until it is closed.
  }
}

const bearer = (session: BoxSession) => ({ Authorization: `Bearer ${session.session_key}` });
const detail = (answer: unknown, otherwise: string) => {
  const said = (answer as { detail?: unknown } | null)?.detail;
  return typeof said === "string" ? said : otherwise;
};

export async function logIn(login: WebLogin, signal?: AbortSignal): Promise<
  { session: WebSession } | { problem: string; session?: undefined; unconfirmed?: boolean }
> {
  const unconfirmed = { problem: "Anslutningen kunde inte bekräftas.", unconfirmed: true };
  try {
    const response = await fetch("/api/terminal/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(login),
      signal,
    });
    const answer: unknown = await response.json().catch(() => null);
    if (signal?.aborted || response.status >= 500 || response.status === 408) return unconfirmed;
    if (!response.ok) return { problem: detail(answer, "Kontrollera namnet och koden.") };
    const session = answer as WebSession | null;
    if (!session || typeof session.client_id !== "string" || !session.client_id.trim() || typeof session.session_key !== "string" || !session.session_key.trim())
      return unconfirmed;
    return { session };
  } catch {
    return unconfirmed;
  }
}

/** Check the fields we draw or act on before replacing the last usable picture.
 * An HTTP 200 alone does not mean a complete reply, or one for this box. */
function pictureFor(session: BoxSession, data: unknown): data is Frame {
  const frame = data as Frame | null;
  const lines = (rows: unknown) => Array.isArray(rows) && rows.every(line => typeof line === "string");
  return !!frame && frame.device_id === session.client_id &&
    typeof frame.station === "string" && typeof frame.station_code === "string" &&
    typeof frame.view_token === "string" && !!frame.view_token &&
    Number.isSafeInteger(frame.revision) && frame.revision >= 0 &&
    Number.isSafeInteger(frame.view_revision) && frame.view_revision >= 0 &&
    lines(frame.lines) && [2, 4].includes(frame.lines.length) &&
    typeof frame.entry?.context === "string" && !!frame.entry.context &&
    (frame.entry.lines == null || lines(frame.entry.lines)) &&
    Object.values(frame.entry.labels ?? {}).every(label => typeof label === "string") &&
    !!frame.keys && typeof frame.keys === "object" && !Array.isArray(frame.keys) &&
    Object.values(frame.keys).every(key => typeof key?.label === "string" && (key.acts === undefined || typeof key.acts === "boolean"));
}

/** The picture now; "gone" when the box is no longer known. */
export async function fetchFrame(session: BoxSession, signal?: AbortSignal): Promise<Frame | "gone" | null> {
  const response = await fetch("/api/terminal/frame", { headers: bearer(session), cache: "no-store", signal }).catch(() => null);
  if (!response) return null;
  if (response.status === 401) return "gone";
  if (!response.ok) return null;
  const picture: unknown = await response.json().catch(() => null);
  return pictureFor(session, picture) ? picture : null;
}

export type Sent = { ack: Ack } | { problem: string } | "gone" | "unconfirmed";

export async function sendKeys(session: BoxSession, press: KeyPress): Promise<Sent> {
  try {
    const response = await fetch("/api/terminal/keys", {
      method: "POST",
      headers: { ...bearer(session), "Content-Type": "application/json" },
      body: JSON.stringify(press),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) return "gone";
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status >= 500 || response.status === 408) return "unconfirmed";
      return { problem: detail(answer, "Det gick inte.") };
    }
    const ack = answer as Ack | null;
    if (!ack || ack.command_id !== press.command_id || !["accepted", "rejected", "duplicate"].includes(ack.status)
      || typeof ack.message !== "string" || !pictureFor(session, ack.frame)) return "unconfirmed";
    return { ack };
  } catch {
    return "unconfirmed";
  }
}

/** Server-sent events read from a fetch, since EventSource cannot send Authorization. */
export function parseEvents(buffer: string): { events: { event: string; data: string }[]; rest: string } {
  const events: { event: string; data: string }[] = [];
  let rest = buffer;
  let end: number;
  while ((end = rest.indexOf("\n\n")) >= 0) {
    const chunk = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let event = "message";
    let data = "";
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    events.push({ event, data });
  }
  return { events, rest };
}

/** Follows the box's events until stopped: a new picture, or that the box is gone. */
export async function follow(session: BoxSession, signal: AbortSignal, onFrame: (frame: Frame) => void): Promise<"gone" | "ended"> {
  const response = await fetch("/api/terminal/events", { headers: bearer(session), cache: "no-store", signal });
  if (response.status === 401) return "gone";
  if (!response.ok || !response.body) throw new Error("stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return "ended";
    const parsed = parseEvents(buffer + value);
    buffer = parsed.rest;
    for (const { event, data } of parsed.events) {
      if (event === "frame" && data) {
        const picture: unknown = JSON.parse(data);
        if (pictureFor(session, picture)) onFrame(picture);
      }
      if (event === "gone") return "gone";
    }
  }
}
