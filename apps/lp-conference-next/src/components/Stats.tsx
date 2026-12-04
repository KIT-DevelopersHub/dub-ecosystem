"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

// Stats — a compact "by the numbers" band whose figures count up when the band
// scrolls into view (a signature dynamic touch of modern conference sites).
//
// Every number here is FACTUAL, derived from the published snapshot (year,
// number of days, number of program pillars) — no fabricated attendance claims.
//
// SSG / reduced-motion / pre-hydrate → the final numbers render statically (never
// blank, never stuck at 0). The count-up + a bold scale/blur "pop" run once on
// the client, gated by an IntersectionObserver so it plays whether the band is
// already on screen at load (fires almost immediately) or reached by scrolling.

export interface StatItem {
  /** Numeric target the figure counts up to. */
  value: number;
  /** Text shown before the number (e.g. a symbol). */
  prefix?: string;
  /** Text shown after the number (e.g. 日間 / つ). */
  suffix?: string;
  /** Caption under the figure. */
  label: string;
}

const COUNT_MS = 1200;
const SAFETY_MS = 4000;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

export function Stats({ items }: { items: StatItem[] }) {
  const reduce = useReducedMotion();
  const bandRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [armed, setArmed] = useState(false); // true once the band has been seen — starts the pop + count-up
  const [progress, setProgress] = useState(1); // 1 = show final values (SSG-safe)

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (reduce) return;
    const el = bandRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    setProgress(0);
    let raf = 0;
    let start = 0;
    const run = (now: number) => {
      if (!start) start = now;
      const t = Math.min((now - start) / COUNT_MS, 1);
      setProgress(easeOutCubic(t));
      if (t < 1) raf = requestAnimationFrame(run);
    };

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            setArmed(true);
            raf = requestAnimationFrame(run);
            io.disconnect();
          }
        });
      },
      { threshold: 0.15 },
    );
    io.observe(el);

    // Safety net: never leave the figures stuck at 0 / never-popped.
    const safety = window.setTimeout(() => {
      io.disconnect();
      cancelAnimationFrame(raf);
      setArmed(true);
      setProgress(1);
    }, COUNT_MS + SAFETY_MS);

    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      window.clearTimeout(safety);
    };
  }, [reduce]);

  const animate = mounted && !reduce;
  const hiddenPop = { opacity: 0.1, scale: 0.5, filter: "blur(18px)", y: 34 };
  const shownPop = { opacity: 1, scale: 1, filter: "blur(0px)", y: 0 };

  return (
    <section className="stats" aria-label="開催のポイント">
      <div className="container">
        <div className="stats-grid" ref={bandRef}>
          {items.map((s, i) => {
            const shown = animate ? Math.round(s.value * progress) : s.value;
            const figure = (
              <div className="stat-figure">
                {s.prefix && <span className="stat-affix">{s.prefix}</span>}
                <span className="stat-num" aria-hidden="true">
                  {shown}
                </span>
                {s.suffix && <span className="stat-affix">{s.suffix}</span>}
                {/* real, non-animating value for AT / SEO */}
                <span className="sr-only">
                  {s.prefix ?? ""}
                  {s.value}
                  {s.suffix ?? ""}
                </span>
              </div>
            );
            // SSG / pre-hydrate / reduced-motion → plain, always-visible markup
            // (same rationale as Reveal.tsx — never risk a stuck-invisible band).
            if (!animate) {
              return (
                <div className="stat" key={i}>
                  {figure}
                  <div className="stat-label">{s.label}</div>
                </div>
              );
            }
            return (
              <motion.div
                className="stat"
                key={i}
                initial={hiddenPop}
                animate={armed ? shownPop : hiddenPop}
                transition={{
                  duration: 0.8,
                  delay: i * 0.12,
                  type: "spring",
                  stiffness: 130,
                  damping: 14,
                }}
              >
                {figure}
                <div className="stat-label">{s.label}</div>
              </motion.div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
