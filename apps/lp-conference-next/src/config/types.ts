// Types for the read-only publish snapshot the LP renders. Mirrors the shape of
// src/config/snapshot.json. The LP consumes the snapshot statically at build
// time and never talks to internal services live.

export interface CtaLink {
  label: string;
  href: string;
  /** false = 受付停止中（クリック不可・「準備中」表示）。省略時は true 扱い。 */
  enabled?: boolean;
}

export interface NavLink {
  label: string;
  href: string;
}

export interface SeoConfig {
  title: string;
  description: string;
  siteUrl: string;
  ogImage: string;
}

export interface HeroConfig {
  heading: string;
  dateLabel: string;
  venueLabel: string;
  primaryCta?: CtaLink;
  secondaryCta?: CtaLink;
}

export interface CatchConfig {
  lead: string;
  heading: string;
}

export interface AboutConfig {
  heading: string;
  body: string[];
}

export interface ProgramItem {
  photo?: string;
  name?: string;
  note?: string;
}

export interface ProgramConfig {
  heading: string;
  note: string;
  items: ProgramItem[];
}

export interface CrowdfundingConfig {
  heading: string;
  body: string;
  cta?: CtaLink;
}

export interface ApplySide {
  title: string;
  body: string;
  cta: CtaLink;
}

export interface ApplyConfig {
  heading: string;
  participant: ApplySide;
  speaker: ApplySide;
}

export type SocialPlatform = "instagram" | "x";

export interface SocialLink {
  platform: SocialPlatform;
  label: string;
  href: string;
}

export interface ContactConfig {
  heading: string;
  org: string;
  email: string;
  note: string;
  /** 公式SNS（任意）。問い合わせゾーンにアイコン＋リンクで表示。 */
  social?: SocialLink[];
}

export interface FooterConfig {
  org: string;
  links: NavLink[];
  copyright: string;
}

export interface LpConfig {
  version: number;
  publishedAt: string;
  seo: SeoConfig;
  nav: NavLink[];
  hero: HeroConfig;
  catch: CatchConfig;
  about: AboutConfig;
  program: ProgramConfig;
  crowdfunding: CrowdfundingConfig;
  apply: ApplyConfig;
  contact: ContactConfig;
  footer: FooterConfig;
}
