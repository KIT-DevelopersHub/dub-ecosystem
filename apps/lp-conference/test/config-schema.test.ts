import { describe, it, expect } from "vitest";
import { lpConfigSchema } from "../src/config/schema";
import { resolveSeo } from "../src/lib/seo";
import { loadLpConfig } from "../src/config/load";
import snapshot from "../src/config/snapshot.json";

describe("lp-conference publish snapshot", () => {
  it("shipped snapshot.json satisfies the LpConfig contract", () => {
    const parsed = lpConfigSchema.safeParse(snapshot);
    expect(parsed.success).toBe(true);
  });

  it("loadLpConfig() returns the validated snapshot", () => {
    const config = loadLpConfig();
    expect(config.hero.heading).toContain("北陸ITカンファレンス");
    expect(config.value.pillars.length).toBeGreaterThanOrEqual(3);
  });

  it("rejects a snapshot missing required sections", () => {
    const bad = { version: 0, publishedAt: "x" };
    expect(lpConfigSchema.safeParse(bad).success).toBe(false);
  });
});

describe("resolveSeo", () => {
  it("builds canonical + absolute og image from the snapshot seo", () => {
    const seo = resolveSeo({
      title: "T",
      description: "D",
      siteUrl: "https://conference.developershub.jp/",
      ogImage: "/og-default.png",
    });
    expect(seo.canonical).toBe("https://conference.developershub.jp/");
    expect(seo.ogImage).toBe("https://conference.developershub.jp/og-default.png");
  });

  it("passes through an absolute og image url", () => {
    const seo = resolveSeo({
      title: "T",
      description: "D",
      siteUrl: "https://x.example",
      ogImage: "https://cdn.example/o.png",
    });
    expect(seo.ogImage).toBe("https://cdn.example/o.png");
  });
});
