import { useEffect, useRef, useState } from "react";

// A form owns a single request. A late reply must not cross a change of meet or role.
export function useOneTimeCode<T extends { expires: string }>(issue: (name: string) => Promise<T>, failed: () => void) {
  const [name, setName] = useState("");
  const [given, setGiven] = useState<T | null>(null);
  const [at, setAt] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const request = useRef<object | null>(null);
  useEffect(() => () => { request.current = null; }, []);

  useEffect(() => {
    if (!given) return;
    const expires = Date.parse(given.expires);
    const refresh = () => {
      const now = Date.now();
      if (now >= expires) {
        setName("");
        setGiven(null);
      }
      else setAt(now);
    };
    const timer = window.setInterval(refresh, 1000);
    const deadline = window.setTimeout(refresh, Math.max(0, expires - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(deadline);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [given]);

  const give = async () => {
    if (request.current || given) return;
    const token = {};
    request.current = token;
    setBusy(true);
    try {
      const answer = await issue(name);
      if (request.current !== token) return;
      const now = Date.now();
      if (!(Date.parse(answer.expires) > now)) {
        failed();
        return;
      }
      setName(name.trim());
      setAt(now);
      setGiven(answer);
    } catch {
      if (request.current === token) failed();
    } finally {
      if (request.current === token) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return { name, setName, given, at, busy, give, dismiss: () => { setName(""); setGiven(null); } };
}
