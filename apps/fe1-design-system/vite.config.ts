import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// FE1 has two build shapes:
//
//   (default)  Vite *library* mode — the published @dub/ui bundle (index + icons).
//              d.ts is emitted separately by tsc (tsconfig.build.json).
//
//   VITE_DEMO=1  A standalone *component showcase* SPA (demo/index catalog). This
//              is a dev-only gallery that renders every @dub/ui primitive in its
//              representative states — NOT shipped, NOT part of the export surface
//              (it imports from ./src directly). Served via the DubVault staged
//              preview infra. Build it with `VITE_DEMO=1 pnpm exec vite build`.
const isDemo = process.env.VITE_DEMO === "1";

export default defineConfig(
  isDemo
    ? {
        plugins: [react()],
        // App mode: root is the package dir, so index.html + demo/ are the SPA entry.
        build: {
          outDir: "dist",
          emptyOutDir: true,
          sourcemap: false,
        },
      }
    : {
        plugins: [react()],
        build: {
          lib: {
            entry: {
              index: resolve(__dirname, "src/index.tsx"),
              icons: resolve(__dirname, "src/icons.ts"),
            },
            formats: ["es"],
          },
          rollupOptions: {
            external: ["react", "react-dom", "react/jsx-runtime", "@dub/tokens", "lucide-react"],
          },
          sourcemap: true,
        },
      },
);
