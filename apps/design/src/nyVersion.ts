// A page that was open, or kept by the browser, while the server was updated is an older client
// (#348). The server writes the change the page came from into it (contracts/build.py), and
// /api/version says what runs now. A local build says neither, and then nothing is asked.

const EVERY_MS = 5 * 60_000;
const AGAIN_MS = 30_000;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** The change the server runs when it is another than the page's, else null. */
export function otherBuild(page: string | null, version: unknown): string | null {
  const now = version && typeof version === "object" ? (version as { commit?: unknown }).commit : null;
  if (!page || !COMMIT.test(page) || typeof now !== "string" || !COMMIT.test(now)) return null;
  const length = Math.min(page.length, now.length);
  return page.slice(0, length) === now.slice(0, length) ? null : now;
}

const pageBuild = () => document.querySelector<HTMLMetaElement>('meta[name="trainmeet-build"]')?.content ?? null;

/** Hears once when the server runs another version than the page: asked now and then, and when the
 * page comes back to the front or to the network. Returns how to stop. */
export function watchBuild(changed: (build: string) => void): () => void {
  const page = pageBuild();
  if (page === null) return () => undefined;
  let last = -Infinity;
  let stopped = false;
  const ask = async () => {
    if (stopped || document.visibilityState === "hidden" || performance.now() - last < AGAIN_MS) return;
    last = performance.now();
    try {
      const answer = await fetch("/api/version", { cache: "no-store" });
      const other = answer.ok ? otherBuild(page, await answer.json()) : null;
      if (other === null || stopped) return;
      stop();
      changed(other);
    } catch {
      // The server is away, perhaps while it is updated: asked again.
    }
  };
  const now = () => void ask();
  const timer = setInterval(now, EVERY_MS);
  document.addEventListener("visibilitychange", now);
  window.addEventListener("online", now);
  window.addEventListener("pageshow", now);
  function stop() {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", now);
    window.removeEventListener("online", now);
    window.removeEventListener("pageshow", now);
  }
  return stop;
}

const RELOADED = "trainmeet.reloaded";

/** For a screen on the wall, where no one is there to press: the new version is read in by itself.
 * Once per version, so that a page the browser keeps can never go round and round. */
export function reloadOnNewBuild(): () => void {
  return watchBuild((build) => {
    try {
      if (window.sessionStorage.getItem(RELOADED) === build) return;
      window.sessionStorage.setItem(RELOADED, build);
    } catch {
      return; // Without a memory it could not know that it has tried.
    }
    window.location.reload();
  });
}
