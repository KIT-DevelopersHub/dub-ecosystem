// Framework-agnostic SEO resolver for the LP (unit-testable, no Astro imports).
import type { SeoConfig } from "../config/schema";

export interface ResolvedSeo {
  title: string;
  description: string;
  canonical: string;
  ogImage: string;
}

/** Resolve the single-page LP's SEO surface from the snapshot's seo config. */
export function resolveSeo(seo: SeoConfig): ResolvedSeo {
  const base = seo.siteUrl.replace(/\/$/, "");
  const og = seo.ogImage ?? "/og-default.png";
  return {
    title: seo.title,
    description: seo.description,
    canonical: `${base}/`,
    ogImage: og.startsWith("http") ? og : `${base}${og}`,
  };
}
