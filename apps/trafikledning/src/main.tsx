import "@trainmeet/design/design.css";
import "@trainmeet/hubben/bana.css";
import "@trainmeet/hubben/hubben.css";
import "./trafikledning.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LANGUAGE } from "./i18n";

document.documentElement.lang = LANGUAGE;

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
