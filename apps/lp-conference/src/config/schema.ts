// LP publish-snapshot contract — the SINGLE SOURCE OF TRUTH for the public
// conference LP's content shape (承認済み設計: 公開LPは内部を直叩きせず publish
// スナップショットを読み取り専用で配信する).
//
// Kept framework-agnostic (imports `zod` directly, no `astro:*`) so it is
// unit-testable and can be shared with the admin (writer) side without pulling
// in the Astro runtime.
//
// TODO(publish-wiring): この LpConfig 型は「admin が書く → publish で
// スナップショット化 → LP が読む」の唯一の契約。実結線フェーズでは、この定義を
// @dub/types の公開 namespace（例 `@dub/types` の lp-config）へ昇格し、admin 側
// (writer) と LP 側 (reader) が同一契約から導出する [[dub-api-contract-sot]]。
// base 段階では共有パッケージ変更を避けるため、契約はこのアプリ内に置いている。

import { z } from "zod";

/** A labelled call-to-action link. */
export const ctaLinkSchema = z.object({
  label: z.string().min(1),
  href: z.string().min(1),
});

/** Hero section (イベント名 / 日程 / 会場 / 一言 + 主/副 CTA). */
export const heroSchema = z.object({
  heading: z.string().min(1),
  tagline: z.string().min(1),
  dateLabel: z.string().min(1),
  venueLabel: z.string().min(1),
  primaryCta: ctaLinkSchema.optional(),
  secondaryCta: ctaLinkSchema.optional(),
});

/** イベント概要 section — free-form paragraphs. */
export const aboutSchema = z.object({
  heading: z.string().min(1),
  body: z.array(z.string().min(1)).min(1),
});

/** 価値の3本柱 — exactly the pillar cards shown on the LP. */
export const pillarSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
});
export const valueSchema = z.object({
  heading: z.string().min(1),
  pillars: z.array(pillarSchema).min(1),
});

/** スポンサー枠 — placeholder tier rows + intake CTA. */
export const sponsorTierSchema = z.object({
  tier: z.string().min(1),
  label: z.string().min(1),
});
export const sponsorsSchema = z.object({
  heading: z.string().min(1),
  note: z.string().min(1),
  tiers: z.array(sponsorTierSchema).default([]),
  cta: ctaLinkSchema.optional(),
});

/** CTA section — 参加登録 / 問い合わせ. */
export const ctaSectionSchema = z.object({
  heading: z.string().min(1),
  body: z.string().min(1),
  register: ctaLinkSchema.optional(),
  contact: ctaLinkSchema.optional(),
});

/** Footer — org name, links, copyright. */
export const footerSchema = z.object({
  org: z.string().min(1),
  links: z.array(ctaLinkSchema).default([]),
  copyright: z.string().min(1),
});

/** SEO surface baked into the static build from the snapshot. */
export const seoSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  siteUrl: z.string().url(),
  ogImage: z.string().min(1).optional(),
});

/**
 * LpConfig — the full published snapshot the LP renders.
 *
 * `version` + `publishedAt` are snapshot metadata (admin bumps `version` on each
 * publish so the LP build/cache can be invalidated deterministically).
 */
export const lpConfigSchema = z.object({
  version: z.number().int().nonnegative(),
  publishedAt: z.string().min(1),
  seo: seoSchema,
  hero: heroSchema,
  about: aboutSchema,
  value: valueSchema,
  sponsors: sponsorsSchema,
  cta: ctaSectionSchema,
  footer: footerSchema,
});

export type CtaLink = z.infer<typeof ctaLinkSchema>;
export type HeroConfig = z.infer<typeof heroSchema>;
export type AboutConfig = z.infer<typeof aboutSchema>;
export type PillarConfig = z.infer<typeof pillarSchema>;
export type ValueConfig = z.infer<typeof valueSchema>;
export type SponsorsConfig = z.infer<typeof sponsorsSchema>;
export type CtaSectionConfig = z.infer<typeof ctaSectionSchema>;
export type FooterConfig = z.infer<typeof footerSchema>;
export type SeoConfig = z.infer<typeof seoSchema>;
export type LpConfig = z.infer<typeof lpConfigSchema>;
