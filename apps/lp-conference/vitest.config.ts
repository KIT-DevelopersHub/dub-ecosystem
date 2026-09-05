import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Resolve @dub/* to their package sources (tsconfig.base paths) so unit tests run
// without a prior dist build. Only framework-agnostic lib/config code is tested;
// astro:* is never imported by tests.
export default defineConfig({
  plugins: [tsconfigPaths({ root: "../.." })],
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
