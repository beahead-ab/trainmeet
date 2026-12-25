import { tr } from "./i18n";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { full, Problem, type Reply, type View } from "./api";

function interrupted(previous: View | null, error: unknown): View {
  // An old approval may no longer cover this station. Do not retain its
  // picture while we find out whether we are still allowed to see it.
  const keep = !(error instanceof Problem && [401, 403, 409].includes(error.status));
  return {
    snapshot: keep ? previous?.snapshot ?? null : null,
    heard: keep ? previous?.heard ?? null : null,
    stale: true,
    message: error instanceof Problem ? error.message : tr("TKL kunde inte läsa stationens läge. Försöker igen …"),
  };
}

// The hub can hint at a change while it is still answering our command. Keep
// one fresh read for that case. Never repeat the command. Neither a slow poll
// nor a reply for a station we left may change the picture, sounds or journal.
export function usePlaceView(
  place: string | null,
  fetchView: (at: string) => Promise<View>,
  show: (at: string, view: View) => void,
  readFailed: (error: unknown) => void,
  address?: string | null,
) {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const scope = useMemo(() => ({
    place, address, open: false, ready: false, writing: false, refresh: false, started: 0, applied: 0,
  }), [place, address]);

  useLayoutEffect(() => {
    scope.open = true;
    scope.ready = false;
    setView(null);
    setBusy(false);
    return () => {
      scope.open = false;
      scope.applied = ++scope.started;
    };
  }, [scope]);

  const read = useCallback(async () => {
    if (!scope.open || !scope.place) return;
    if (scope.writing) {
      scope.refresh = true;
      return;
    }
    const number = ++scope.started;
    try {
      const next = await fetchView(scope.place);
      if (!scope.open || number <= scope.applied) return;
      scope.applied = number;
      scope.ready = !next.stale && !!next.snapshot;
      setView(next);
      show(scope.place, next);
    } catch (error) {
      if (!scope.open || number <= scope.applied) return;
      scope.applied = number;
      scope.ready = false;
      setView(previous => interrupted(previous, error));
      readFailed(error);
    }
  }, [scope, fetchView, show, readFailed]);

  async function write(send: () => Promise<View>, problem: (error: unknown) => void) {
    if (!scope.open || !scope.place || !scope.ready || scope.writing) return;
    scope.writing = true;
    scope.applied = ++scope.started;
    setBusy(true);
    try {
      const next = await send();
      if (!scope.open) return;
      scope.ready = !next.stale && !!next.snapshot;
      setView(next);
      show(scope.place, next);
    } catch (error) {
      if (!scope.open) return;
      // We may have lost the receipt. Hold off on new commands until a
      // read confirms what the hub did, even if that read fails too.
      scope.ready = false;
      setView(previous => interrupted(previous, error));
      scope.refresh = true;
      problem(error instanceof Problem && error.status === 0
        ? new Error(tr("Svaret försvann. Kontrollera det senaste beskedet innan du gör något mer."))
        : error);
    } finally {
      scope.writing = false;
      if (scope.open) {
        setBusy(false);
        if (scope.refresh) {
          scope.refresh = false;
          void read();
        }
      }
    }
  }

  function command(send: () => Promise<Reply>, problem: (error: unknown) => void) {
    return write(async () => {
      const reply = await send();
      if (scope.open && reply.status === "rejected") problem(new Error(reply.message ?? tr("Hubben sa nej.")));
      return { snapshot: full(reply.snapshot), stale: false, heard: new Date().toISOString(), message: null };
    }, problem);
  }

  return { view, busy: busy || !!view?.stale, read, write, command };
}
