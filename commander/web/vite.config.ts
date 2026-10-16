import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

// Commander web standalone dev/build. Resolves @dub/* to source via tsconfig
// paths (matches the monorepo convention — no prebuilt dist needed).
// Note: @dub/ui (apps/fe1-design-system) is resolved to source via tsconfig
// paths as well; it ships CSS modules only, so no prebuilt style.css is needed.
export default defineConfig({
  plugins: [react(), tsconfigPaths({ root: "../.." })],
  server: { port: 5609 },
});
