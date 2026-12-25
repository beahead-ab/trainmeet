import "@trainmeet/design/fonts.css";
import "@trainmeet/hubben/bana.css";
import "./skarm.css";
import { reloadOnNewBuild } from "@trainmeet/design";
import { outputOf } from "@trainmeet/hubben";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LANGUAGE } from "./i18n";

document.documentElement.lang = LANGUAGE;
// Before the first paint, so labwc can place the window by its title (SKARM-10). Its rules on the Pi
// name the Swedish title, whatever language the page is in.
const output = outputOf(window.location.search);
if (output !== null) document.title = `Pi:ns skärm ${output}`;

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// No one stands at a screen on the wall: it reads in a new version by itself (#348).
reloadOnNewBuild();
