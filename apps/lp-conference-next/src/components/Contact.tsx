import Image from "next/image";
import { Reveal } from "@/components/Reveal";
import type { ContactConfig, SocialPlatform } from "@/config/types";

// Brand glyphs for the official SNS links (inline SVG — no external assets, no
// stock/third-party logo files bundled). currentColor so they inherit the link
// color / hover state.
function SocialIcon({ platform }: { platform: SocialPlatform }) {
  if (platform === "instagram") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="2.5" y="2.5" width="19" height="19" rx="5.2" ry="5.2"
          fill="none" stroke="currentColor" strokeWidth="1.9" />
        <circle cx="12" cy="12" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
        <circle cx="17.4" cy="6.6" r="1.25" fill="currentColor" />
      </svg>
    );
  }
  // X (旧Twitter)
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor"
        d="M17.53 3H20.5l-6.49 7.41L21.75 21h-6.02l-4.71-6.16L5.62 21H2.65l6.94-7.93L2.5 3h6.17l4.26 5.63L17.53 3Zm-1.06 16.2h1.65L7.62 4.71H5.85L16.47 19.2Z" />
    </svg>
  );
}

export function Contact({ data }: { data: ContactConfig }) {
  const social = data.social ?? [];
  return (
    <section id="contact" className="section contact section-center">
      <div className="container">
        <Reveal as="h2" className="section-title">
          {data.heading}
        </Reveal>
        <Reveal className="contact-row" delay={0.08}>
          <Image
            className="contact-logo"
            src="/img/contact-logo.png"
            alt="DevelopersHub ロゴ"
            width={217}
            height={213}
            loading="lazy"
          />
          <div className="contact-text">
            <p className="contact-org">{data.org}</p>
            <p className="contact-email">
              お問い合わせ：<a href={`mailto:${data.email}`}>{data.email}</a>
            </p>
          </div>
        </Reveal>
        {social.length > 0 && (
          <Reveal as="ul" className="contact-social" delay={0.1}
            aria-label="公式SNS">
            {social.map((s) => (
              <li key={s.href}>
                <a
                  className="contact-social-link"
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${s.label}（新しいタブで開く）`}
                >
                  <span className="contact-social-icon" aria-hidden="true">
                    <SocialIcon platform={s.platform} />
                  </span>
                  <span className="contact-social-label">{s.label}</span>
                </a>
              </li>
            ))}
          </Reveal>
        )}
        <Reveal as="p" className="contact-note" delay={0.14}>
          {data.note}
        </Reveal>
      </div>
    </section>
  );
}
