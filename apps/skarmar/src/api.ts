// The screen's API in the hub, with the types generated from the contracts (contracts/screen.py
// -> contracts/openapi.json -> contracts/types.d.ts). Nothing here is typed by hand.
import type { components } from "../../../contracts/types";
import { languageHeaders, t } from "./i18n";

type Schemas = components["schemas"];
export type ScreenPicture = Schemas["trainmeet.screen-1.picture"];
export type ScreenLogin = Schemas["trainmeet.screen-1.login"];
export type ScreenOutput = Schemas["trainmeet.screen-1.output"];
export type ScreenSession = Schemas["trainmeet.screen-1.session"];
export type Package = Schemas["trainmeet.meet-1"];
export type ClockFaceShow = Schemas["trainmeet.screen-1.clock-face"];

/** The key lives in sessionStorage and goes as Authorization: Bearer, never in the address. */
export const STORE = "trainmeet-skarm";
/** Four missed picture intervals, for the stream and for ordinary GET. */
export const PICTURE_TIMEOUT = 8000;

export function savedKey(): string | null {
  try {
    return sessionStorage.getItem(STORE);
  } catch {
    return null;
  }
}

export function saveKey(key: string | null): void {
  try {
    if (key) sessionStorage.setItem(STORE, key);
    else sessionStorage.removeItem(STORE);
  } catch {
    // Private browsing without storage: the screen joins again after a reload.
  }
}

/** What the hub said: the picture, that the key is no longer known, or nothing (out of reach). */
export type Fetched = { picture: ScreenPicture; events?: boolean } | { gone: true } | null;

export async function fetchPicture(key: string, signal: AbortSignal): Promise<Fetched> {
  const response = await fetch("/api/screen/picture", { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal }).catch(() => null);
  if (!response) return null;
  if (response.status === 401) return { gone: true };
  if (!response.ok) return null;
  const picture = await response.json().catch(() => null) as ScreenPicture | null;
  return picture?.clock ? { picture, events: response.headers.get("X-TrainMeet-Events") === "1" } : null;
}

/** Fetch instead of EventSource so the key stays in the header. Each valid picture
 * buys another four intervals. A silent proxy must not keep the TV on an old view. */
export async function followPictures(key: string, connection: AbortController, show: (picture: ScreenPicture) => void): Promise<"gone" | "retry"> {
  const { signal } = connection;
  let timeout = 0;
  const arm = () => {
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => connection.abort(), PICTURE_TIMEOUT);
  };
  arm();
  try {
    const response = await fetch("/api/screen/events", { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal });
    if (response.status === 401) return "gone";
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) return "retry";
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      const blocks = (buffer + value).split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const lines = block.split(/\r?\n/);
        const event = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
        if (event === "gone") return "gone";
        if (event !== "picture") continue;
        const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n");
        const picture = JSON.parse(data) as ScreenPicture;
        if (!picture?.clock) return "retry";
        arm();
        show(picture);
      }
    }
  } catch {
    // Aborted, invalid event, or disconnected. Go through the ordinary picture again.
  } finally {
    window.clearTimeout(timeout);
    connection.abort();
  }
  return "retry";
}

/** What the Pi's own output got back: a key, try again, or the code form (not on the Pi). */
export type OutputJoin = { key: string } | { retry: string } | { form: true };

/** A missing or unreadable success is not a session. Registration may still have succeeded. */
async function sessionAnswer(response: Response) {
  const answer = await response.json().catch(() => null) as (Partial<ScreenSession> & { detail?: unknown }) | null;
  const key = answer?.session_key;
  return { key: typeof key === "string" && key.trim() ? key : undefined, detail: answer?.detail };
}

/** The hub's answer when an output joins. A 403 is a screen that is not on the Pi. */
export function outputJoinFrom(status: number, key: string | undefined, detail?: unknown): OutputJoin {
  if (status === 201 && key) return { key };
  if (status === 403) return { form: true };
  if (typeof detail === "string" && detail) return { retry: detail };
  if (status === 404) return { retry: t("Ingen träff körs än.") };
  return { retry: t("Hubben svarar inte.") };
}

/** The Pi's HDMI output joins the running meet. The key, a reason to try again, or the code form. */
export async function joinOutput(output: ScreenOutput["output"], signal: AbortSignal): Promise<OutputJoin> {
  const response = await fetch("/api/screen/output", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", ...languageHeaders() },
    body: JSON.stringify({ output } satisfies ScreenOutput),
  }).catch(() => null);
  if (!response) return { retry: t("Hubben svarar inte.") };
  const { key, detail } = await sessionAnswer(response);
  return outputJoinFrom(response.status, key, detail);
}

/** Join with the meet's code: the key, or what the hub said went wrong. */
export async function join(login: ScreenLogin, signal: AbortSignal): Promise<{ key: string } | { problem: string } | null> {
  const response = await fetch("/api/screen/session", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", ...languageHeaders() },
    body: JSON.stringify(login),
  }).catch(() => null);
  if (!response || response.status >= 500) return null;
  const { key, detail } = await sessionAnswer(response);
  if (!response.ok) return { problem: typeof detail === "string" ? detail : t("Det gick inte.") };
  return key ? { key } : null;
}

/** The analog clock's face: analog, or custom:<id> with the layers named. */
export async function fetchClock(key: string, signal: AbortSignal): Promise<ClockFaceShow | null> {
  const response = await fetch("/api/screen/clock", { headers: { Authorization: `Bearer ${key}` }, signal }).catch(() => null);
  if (!response?.ok) return null;
  const face = await response.json().catch(() => null) as ClockFaceShow | null;
  return typeof face?.style === "string" ? face : null;
}

/** One layer of the face, as a data address. An object address is not drawn inside the
 * clock's own SVG. The key stays in the header. */
export async function fetchLayer(key: string, id: string, layer: string, sha: string, signal: AbortSignal): Promise<string | null> {
  const path = `/api/screen/clock/${encodeURIComponent(id)}/${encodeURIComponent(layer)}`;
  const response = await fetch(path, { headers: { Authorization: `Bearer ${key}` }, signal }).catch(() => null);
  if (!response?.ok) return null;
  const mark = response.headers.get("X-TrainMeet-Clock");
  if (mark !== null && mark !== sha) return null;
  const type = response.headers.get("content-type")?.split(";")[0];
  if (type !== "image/svg+xml" && type !== "image/png") return null;
  const body = await response.arrayBuffer().catch(() => null);
  if (!body?.byteLength) return null;
  const bytes = new Uint8Array(body);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const image = new Image();
  image.src = `data:${type};base64,${btoa(binary)}`;
  return image.decode().then(() => image.src, () => null);
}

/** The package the views draw on, fetched once and again when the picture's key changes. */
export async function fetchPackage(key: string, wanted: string, meet: string, signal: AbortSignal): Promise<Package | null> {
  const response = await fetch("/api/screen/package", { headers: { Authorization: `Bearer ${key}` }, signal }).catch(() => null);
  if (!response?.ok) return null;
  const mark = response.headers.get("X-TrainMeet-Package");
  if (mark !== null && mark !== wanted) return null;
  const pkg = await response.json().catch(() => null) as Package | null;
  // All three views need at least one place (MeetPackage). Do not cache
  // an incomplete reply, even when the meet and the package key match.
  return pkg?.meet?.id === meet && Array.isArray(pkg.places) && pkg.places.length ? pkg : null;
}
