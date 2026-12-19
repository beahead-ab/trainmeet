import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Served by the hub (hub/web.py) under /planering. In development, `npm run dev` forwards /api
// to a hub running on port 8080.
export default defineConfig({
  base: "/planering/",
  plugins: [react()],
  build: {
    outDir: "dist", emptyOutDir: true, sourcemap: false,
    // A change to a planning page should not invalidate the cached React runtime.
    // Keep it local and preloaded, also on the Pi without an internet connection.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "react", test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
});
