"use client";

import { motion, useReducedMotion, useScroll, useSpring } from "framer-motion";
import { useEffect, useState } from "react";

// ScrollProgress — a thin brand-gradient bar pinned to the very top that fills
// as the reader scrolls the page (scaleX 0→1). Purely additive overlay: it never
// affects layout or content, and is aria-hidden (decorative).
//
// - transform-only (scaleX) → GPU-cheap, no layout thrash.
// - reduced-motion / SSG / pre-hydrate → not rendered at all (no static bar).
export function ScrollProgress() {
  const reduce = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 120,
    damping: 30,
    restDelta: 0.001,
  });

  useEffect(() => setMounted(true), []);

  if (!mounted || reduce) return null;

  return (
    <motion.div className="scroll-progress" style={{ scaleX }} aria-hidden="true" />
  );
}
