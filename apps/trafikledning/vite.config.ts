import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { hubBuild } from "../hubben/viteBuild";

// Served by the hub (hub/web.py) at / and under /drift. In development, `npm run dev` forwards
// /api to a hub running on port 8080.
export default defineConfig({
  base: "/drift/",
  plugins: [react()],
  build: hubBuild,
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
});
