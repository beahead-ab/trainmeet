import { useSyncExternalStore } from "react";

// SKARM-22. Keep the two maps in step when a phone is rotated or a screen is resized.
const narrow = "(max-width: 900px), (max-aspect-ratio: 1/1)";
function watchWidth(changed: () => void) {
  const match = window.matchMedia(narrow);
  match.addEventListener("change", changed);
  return () => match.removeEventListener("change", changed);
}

export function useNarrow() {
  return useSyncExternalStore(watchWidth, () => window.matchMedia(narrow).matches, () => false);
}
