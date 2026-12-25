import { tr } from "./i18n";
// STV-05, STV-18, TKL33. Identify numbered windows, not physical connectors.
// Only the number and window size travel over the same-origin channel. It
// never carries a station command, a key, a login or traffic information.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readScreen, saveScreen, screenKey, SCREEN_NUMBERS as numbers, type Screen } from "./skal";
import { browserStorage } from "./browserStorage";
import { readSounds, saveSounds, soundKey, type Sounds } from "./ljud";

type WindowSize = { n: number; width: number; height: number };
type WindowMessage =
  | { kind: "search" | "identify" }
  | { kind: "left"; id: string }
  | ({ kind: "here"; id: string } & WindowSize);
type Choices = { screen: Screen; sounds: Sounds };
type Change = { screen: Partial<Screen> } | { sounds: Partial<Sounds> };

function read(station: string, n: number): Choices {
  const saved = browserStorage();
  return { screen: readScreen(n, saved), sounds: readSounds(soundKey(station, n), saved) };
}

function windows(here: WindowSize, others: Record<string, WindowSize>) {
  // Two tabs may have the same number. They share one setting.
  const visible = new Map<number, WindowSize>();
  for (const w of [...Object.values(others), here]) visible.set(w.n, w);
  return [...visible.values()].sort((a, b) => a.n - b.n);
}

export type Screens = ReturnType<typeof useScreens>;

export function useScreens(station: string, current: number, instance?: string | null) {
  const size = () => ({ n: current, width: window.innerWidth, height: window.innerHeight });
  const [here, setHere] = useState(size);
  const [others, setOthers] = useState<Record<string, WindowSize>>({});
  const [identified, setIdentified] = useState(false);
  const [shared, setShared] = useState(false);
  const [choices, setChoices] = useState<Record<number, Choices>>(
    () => Object.fromEntries(numbers.map(n => [n, read(station, n)])),
  );
  const [message, setMessage] = useState("");
  const theme = choices[current]?.screen.theme;
  useLayoutEffect(() => {
    // Menus and the row use the screen's palette. The diagram continues
    // to use the station's colours, independently of the menu theme.
    const root = document.documentElement;
    if (theme && theme !== "system") root.dataset.tklTheme = theme;
    return () => { delete root.dataset.tklTheme; };
  }, [theme]);
  const channel = useRef<BroadcastChannel | null>(null);
  const hide = useRef<number | undefined>(undefined);

  function identifyHere() {
    setIdentified(true);
    window.clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setIdentified(false), 3500);
  }

  useEffect(() => {
    const resized = () => ({ n: current, width: window.innerWidth, height: window.innerHeight });
    // The id only distinguishes windows with the same number for pagehide.
    const id = Math.random().toString(36).slice(2);
    let bus: BroadcastChannel | null = null;
    try {
      if (station && browserStorage() && typeof BroadcastChannel !== "undefined") {
        bus = new BroadcastChannel(JSON.stringify(["tkl.skarmar", station, instance]));
      }
    } catch {
      // Private browsing may disable communication between windows.
    }
    channel.current = bus;
    setShared(!!bus);
    const present = () => bus?.postMessage({ kind: "here", id, ...resized() });
    const resize = () => {
      setHere(resized());
      present();
    };
    const left = () => bus?.postMessage({ kind: "left", id });
    const receive = (event: MessageEvent<WindowMessage>) => {
      const item = event.data;
      if (item?.kind === "search") present();
      if (item?.kind === "identify") identifyHere();
      if (item?.kind === "here" && typeof item.id === "string" && numbers.some(n => item.n === n)
          && Number.isInteger(item.width) && item.width >= 0 && Number.isInteger(item.height) && item.height >= 0) {
        const { n, width, height } = item;
        setOthers(old => ({ ...old, [item.id]: { n, width, height } }));
      }
      if (item?.kind === "left") setOthers(old => {
        const next = { ...old };
        delete next[item.id];
        return next;
      });
    };
    const refresh = (event: StorageEvent) => {
      if (event.storageArea !== browserStorage()) return;
      // Reread the actual stored value. A queued event can be older.
      for (const n of numbers) {
        if (event.key === null || event.key === screenKey(n) || event.key === soundKey(station, n)) {
          const latest = read(station, n);
          setChoices(old => ({ ...old, [n]: latest }));
        }
      }
    };
    const resume = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Other windows may have opened, closed or changed settings while this
      // page was frozen in the back-forward cache.
      resize();
      setOthers({});
      bus?.postMessage({ kind: "search" });
      if (browserStorage()) setChoices(Object.fromEntries(numbers.map(n => [n, read(station, n)])));
    };
    bus?.addEventListener("message", receive);
    window.addEventListener("pagehide", left);
    window.addEventListener("pageshow", resume);
    window.addEventListener("resize", resize);
    window.addEventListener("storage", refresh);
    present();
    bus?.postMessage({ kind: "search" });
    return () => {
      left();
      bus?.close();
      channel.current = null;
      window.clearTimeout(hide.current);
      window.removeEventListener("pagehide", left);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("resize", resize);
      window.removeEventListener("storage", refresh);
    };
  }, [station, current, instance]);

  function change(n: number, patch: Change) {
    // Update just the field the operator touched. A second window can be
    // choosing a different sound or adjusting its panel at the same time.
    const saved = browserStorage();
    const before = saved && !message ? read(station, n) : get(n);
    const next = "screen" in patch
      ? { ...before, screen: { ...before.screen, ...patch.screen } }
      : { ...before, sounds: { ...before.sounds, ...patch.sounds } };
    let ok = !!saved;
    try {
      if ("screen" in patch) saveScreen(n, next.screen, saved);
      else ok = saveSounds(soundKey(station, n), next.sounds, saved);
    } catch {
      ok = false;
    }
    if (!ok && n !== current) {
      setMessage(tr("Kunde inte spara för den andra skärmen. Gör valet i det fönstret."));
      return false;
    }
    setMessage(ok ? "" : tr("Webbläsaren kan inte spara. Valet gäller tills du stänger det här fönstret."));
    setChoices(old => ({ ...old, [n]: next }));
    return ok;
  }

  const search = () => {
    setOthers({});
    channel.current?.postMessage({ kind: "search" });
  };
  const identify = () => {
    identifyHere();
    channel.current?.postMessage({ kind: "identify" });
  };
  function get(n: number) {
    return choices[n] ?? read(station, n);
  }
  return { visible: windows(here, others), shared, current, get, change, message, search, identify, identified };
}
