import type { Metadata } from "next";
import { Inter, Zen_Kaku_Gothic_New } from "next/font/google";
import "./globals.css";
import snapshot from "@/config/snapshot.json";
import type { LpConfig } from "@/config/types";
import { ScrollProgress } from "@/components/ScrollProgress";

// Typography — Inter for latin/numerals (clean, high x-height) layered over
// Zen Kaku Gothic New for Japanese (modern, highly readable geometric gothic).
// Both are self-hosted at build time via next/font (works with output: export)
// so the SSG page ships no render-blocking third-party font request.
const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-inter",
  display: "swap",
});
const zenKaku = Zen_Kaku_Gothic_New({
  subsets: ["latin"],
  weight: ["400", "500", "700", "900"],
  variable: "--font-jp",
  display: "swap",
});

const config = snapshot as LpConfig;
const { seo } = config;

// Light-fixed anonymous marketing LP. Metadata is derived from the read-only
// publish snapshot; the page ships no admin design-system and calls no internal
// services live.
export const metadata: Metadata = {
  metadataBase: new URL(seo.siteUrl),
  title: seo.title,
  description: seo.description,
  alternates: { canonical: seo.siteUrl },
  openGraph: {
    type: "website",
    title: seo.title,
    description: seo.description,
    url: seo.siteUrl,
    images: [seo.ogImage],
  },
  twitter: {
    card: "summary_large_image",
    title: seo.title,
    description: seo.description,
    images: [seo.ogImage],
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  // Browser bar matches the page background from the very first paint — per
  // color scheme — so there is NO brand-blue→background transition that could
  // ever lag behind the entrance. The blue entrance curtain still plays on
  // screen; the OS browser bar simply never turns blue, so it can never look
  // "late" clearing. Values track the settled colors: light = hero top / nav
  // tint; dark = entrance deep brand. Scheme switching is handled by the browser
  // via these media-scoped metas — no JS recolor needed.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eaf3fc" },
    { media: "(prefers-color-scheme: dark)", color: "#0f2f8f" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ja" className={`${inter.variable} ${zenKaku.variable}`}>
      <body>
        <a className="skip-link" href="#main">
          本文へスキップ
        </a>
        <ScrollProgress />
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
