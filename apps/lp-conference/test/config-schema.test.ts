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

  it("loadLpConfig() returns the validated snapshot with all 構成案 sections", () => {
    const config = loadLpConfig();
    expect(config.hero.heading).toContain("北陸ITカンファレンス");
    expect(config.hero.dateLabel).toContain("2027年9月14日");
    expect(config.catch.lead).toContain("学生");
    expect(config.about.body.length).toBeGreaterThanOrEqual(3);
    expect(config.program.items.length).toBeGreaterThanOrEqual(1);
    expect(config.crowdfunding.body).toContain("CAMPFIRE");
    expect(config.apply.participant.cta.label.length).toBeGreaterThan(0);
    expect(config.apply.speaker.cta.label.length).toBeGreaterThan(0);
    expect(config.contact.email).toContain("@");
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
