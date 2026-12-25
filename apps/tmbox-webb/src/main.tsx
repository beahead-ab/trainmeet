import "@trainmeet/design/design.css";
import "./tmbox.css";
import { NewVersion } from "@trainmeet/design";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <NewVersion />
      <App />
    </StrictMode>,
  );
}
