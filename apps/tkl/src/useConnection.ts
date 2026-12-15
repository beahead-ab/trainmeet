import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Connection } from "./api";

// A successful connect or disconnect supersedes any status reads still on the
// way from TKL. A late reply must not bring a former approval back on screen.
export function useConnection() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const latest = useRef(0);

  const changedConnection = useCallback((next: Connection) => {
    latest.current++;
    setConnection(next);
  }, []);

  const readConnection = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api.connection();
      if (request === latest.current) setConnection(next);
    } catch (error) {
      if (request === latest.current) throw error;
    }
  }, []);

  // Keep asking after approval, since a part may be approved later (TRAFIK-35).
  useEffect(() => {
    if (!connection?.connected || (connection.status !== "waiting" && connection.status !== "approved")) return;
    const every = connection.status === "waiting" ? 3000 : 15_000;
    const following = setInterval(() => void readConnection().catch(() => undefined), every);
    return () => clearInterval(following);
  }, [connection?.connected, connection?.status, readConnection]);

  return { connection, readConnection, changedConnection };
}
