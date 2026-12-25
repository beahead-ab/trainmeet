import "@trainmeet/design/design.css";
import "./tkl.css";
import "./klarering.css";
import "./forsta.css";
import "./anslutning.css";
import "./skarmar.css";
import "./program.css";
import "./utseende.css";
import { NewVersion } from "@trainmeet/design";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LANGUAGE } from "./i18n";

document.documentElement.lang = LANGUAGE;
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <NewVersion />
      <App />
    </StrictMode>,
  );
}
