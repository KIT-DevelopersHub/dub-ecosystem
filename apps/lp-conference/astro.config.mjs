import { defineConfig } from "astro/config";

// lp-conference — static SSG. No adapter: pure static output so the build never
// depends on a running backend. The LP renders a read-only publish snapshot
// (src/config/snapshot.json) and is served as an assets-only Cloudflare Worker
// (see wrangler.toml). `site` is overridden at build by PUBLIC_SITE_URL when set.
export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || "https://conference.developershub.jp",
  output: "static",
  trailingSlash: "ignore",
  build: { format: "directory" },
  compressHTML: true,
});
