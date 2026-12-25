import { initLanguage, setLanguage } from "@trainmeet/design";
import "@trainmeet/design/design.css";
import "./tkl.css";
import "./klarering.css";
import "./forsta.css";
import "./anslutning.css";
import "./skarmar.css";
import "./program.css";
import "./utseende.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

initLanguage();
// Keep a language selected in an earlier TKL until a family-wide choice is made.
try {
  const prior = window.localStorage.getItem("tkl.sprak");
  if (!window.localStorage.getItem("trainmeet.language") && (prior === "sv" || prior === "en")) setLanguage(prior);
} catch {
  // Private mode uses the browser language.
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
