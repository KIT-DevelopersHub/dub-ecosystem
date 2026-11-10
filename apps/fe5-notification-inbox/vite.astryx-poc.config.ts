// PoC only: Astryx Button themed by @dub/tokens. Not part of the app build.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here("poc"),
  plugins: [react()],
  // Astryx needs React 19 (uses `use`); alias React 19 for this PoC page only.
  resolve: {
    alias: [
      { find: "@dub/tokens/css", replacement: pkg("tokens/src/css.ts") },
      { find: /^react-dom(\/.*)?$/, replacement: here("node_modules/react-dom19") + "$1" },
      { find: /^react(\/.*)?$/, replacement: here("node_modules/react19") + "$1" },
    ],
  },
  server: { port: 5199 },
  build: {
    outDir: here("dist-astryx-poc"),
    emptyOutDir: true,
    rollupOptions: { input: { astryx: here("poc/astryx.html"), control: here("poc/control.html") } },
  },
});
