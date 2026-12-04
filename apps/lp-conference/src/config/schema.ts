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
//
// セクション構成は構成案（Hackit_LP参考スクショ集 2026-09 / 全体モックアップ）に
// 準拠: TOP(hero) → キャッチ → 概要(とは？) → プログラム内容 → クラウドファンディング
// → 応募フォーム → お問い合わせ。

import { z } from "zod";

/** A labelled call-to-action link. */
export const ctaLinkSchema = z.object({
  label: z.string().min(1),
  href: z.string().min(1),
});

/** グローバルナビ 1項目 (TOP / とは？ / プログラム内容 / クラファン情報 / 応募 / お問い合わせ). */
export const navLinkSchema = z.object({
  label: z.string().min(1),
  href: z.string().min(1),
});

/** Hero (TOP) — イベント名 / 日程 / 会場 + 参加登録・登壇応募 CTA. */
export const heroSchema = z.object({
  heading: z.string().min(1),
  dateLabel: z.string().min(1),
  venueLabel: z.string().min(1),
  primaryCta: ctaLinkSchema.optional(),
  secondaryCta: ctaLinkSchema.optional(),
});

/** キャッチコピー帯 — 学生×大規模×北陸 / 一言キャッチ. */
export const catchSchema = z.object({
  lead: z.string().min(1),
  heading: z.string().min(1),
});

/** 北陸ITカンファレンスとは？ — free-form paragraphs. */
export const aboutSchema = z.object({
  heading: z.string().min(1),
  body: z.array(z.string().min(1)).min(1),
});

/** プログラム内容 — 横スクロールで見せるカード列 (登壇枠/企業枠 等のプレースホルダ).
 *  モックアップ準拠: 先頭カードは写真＋社名＋一言、以降は空の白カード（枠のみ）。
 *  そのため name / note / photo はすべて任意（空カードを表現できる）。*/
export const programItemSchema = z.object({
  name: z.string().optional(),
  note: z.string().optional(),
  photo: z.string().optional(),
});
export const programSchema = z.object({
  heading: z.string().min(1),
  note: z.string().min(1),
  items: z.array(programItemSchema).min(1),
});

/** クラウドファンディング情報 — CAMPFIRE 等の支援導線. */
export const crowdfundingSchema = z.object({
  heading: z.string().min(1),
  body: z.string().min(1),
  cta: ctaLinkSchema.optional(),
});

/** 応募フォーム — 参加者 / 登壇 の 2 枚の「画像＝ボタン」カード. */
export const applyCardSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  cta: ctaLinkSchema,
});
export const applySchema = z.object({
  heading: z.string().min(1),
  participant: applyCardSchema,
  speaker: applyCardSchema,
});

/** お問い合わせ — 主催 / 連絡先 / 一言. */
export const contactSchema = z.object({
  heading: z.string().min(1),
  org: z.string().min(1),
  email: z.string().min(1),
  note: z.string().min(1),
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
  nav: z.array(navLinkSchema).default([]),
  hero: heroSchema,
  catch: catchSchema,
  about: aboutSchema,
  program: programSchema,
  crowdfunding: crowdfundingSchema,
  apply: applySchema,
  contact: contactSchema,
  footer: footerSchema,
});

export type CtaLink = z.infer<typeof ctaLinkSchema>;
export type NavLink = z.infer<typeof navLinkSchema>;
export type HeroConfig = z.infer<typeof heroSchema>;
export type CatchConfig = z.infer<typeof catchSchema>;
export type AboutConfig = z.infer<typeof aboutSchema>;
export type ProgramItem = z.infer<typeof programItemSchema>;
export type ProgramConfig = z.infer<typeof programSchema>;
export type CrowdfundingConfig = z.infer<typeof crowdfundingSchema>;
export type ApplyCardConfig = z.infer<typeof applyCardSchema>;
export type ApplyConfig = z.infer<typeof applySchema>;
export type ContactConfig = z.infer<typeof contactSchema>;
export type FooterConfig = z.infer<typeof footerSchema>;
export type SeoConfig = z.infer<typeof seoSchema>;
export type LpConfig = z.infer<typeof lpConfigSchema>;
