"use client";

import { createElement, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

// Reveal — ダイナミックな「下から立ち上がる」演出を SSG-safe かつ「既定 visible・
// 足すだけ」で足す。sankoudesign 系のはっきり体感できる強度（大きめの移動量 +
// スケール + ブラー→シャープ）にした上で、以下の安全策は維持する。
//
// ★ 既知バグ回避（最重要 / Astro 版で About・クラファン・応募・お問い合わせが
//   opacity:0 のまま真っ白になった事故の再発防止）:
//   1) サーバー(SSG)・hydrate 前・reduced-motion では素の要素をそのまま描画（常に可視）。
//   2) IntersectionObserver 非対応なら隠さない（可視のまま）。
//   3) 安全タイマー: 何があっても一定時間後に必ず可視化する（永久に opacity:0 で
//      固定されることが構造上あり得ない）。
//   4) 一度立ち上がりきったら（settled）motion を外してプレーン要素に戻す —
//      Framer Motion が残す inline transform が :hover 等の CSS を握り潰すのを防ぐ
//      （about-line 等、立ち上がり後もホバー演出を持つ要素のための恒久修正）。
//
// これにより「reveal 未発火でも必ず見える」「立ち上がり後は普通の要素として振る舞う」
// を両方満たす。
//
// マウント時、まだ画面内に入っていない要素は隠し→スクロールで入ったら立ち上げる。
// 既に画面内にある要素（ヒーロー直下など）は IntersectionObserver が observe 直後に
// 交差状態を通知するため、ロード直後にカスケードで立ち上がる（「開いた瞬間に動く」体感）。

type RevealTag = "div" | "section" | "p" | "li" | "ul" | "h2" | "h3" | "span";
type Phase = "static" | "hidden" | "shown";

export interface RevealProps {
  children: ReactNode;
  className?: string;
  /** 立ち上がりの遅延（グループ内で少しずつずらす）。 */
  delay?: number;
  /** レンダリングする要素タグ（意味づけ・CSS セレクタ維持のため）。 */
  as?: RevealTag;
  id?: string;
  role?: string;
  "aria-label"?: string;
}

// 安全網: この時間を過ぎたら reveal の発火有無に関わらず必ず可視化。
const SAFETY_MS = 4000;

export function Reveal({
  children,
  className,
  delay = 0,
  as = "div",
  ...rest
}: RevealProps) {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>("static");
  // 立ち上がり切ったら motion を外し、CSS(:hover 等)に主導権を返す。
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (reduce) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return; // 非対応 → 可視のまま

    setPhase("hidden");
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            setPhase("shown");
            io.disconnect();
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" },
    );
    io.observe(el);

    const timer = window.setTimeout(() => {
      setPhase("shown"); // 安全網: 絶対に隠しっぱなしにしない
      io.disconnect();
    }, SAFETY_MS);

    return () => {
      io.disconnect();
      window.clearTimeout(timer);
    };
  }, [reduce]);

  // SSG / hydrate 前 / reduced-motion / 立ち上がり済み → 素の要素（常に可視・CSS主導）。
  if (!mounted || reduce || settled) {
    return createElement(as, { className, ...rest }, children);
  }

  const MotionTag = motion[as];
  const hiddenState = { opacity: 0, y: 64, scale: 0.94, filter: "blur(8px)" };
  const shownState = { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" };

  return (
    <MotionTag
      ref={ref as never}
      className={className}
      initial={hiddenState}
      animate={phase === "hidden" ? hiddenState : shownState}
      transition={{ duration: 0.85, ease: [0.16, 1, 0.3, 1], delay }}
      onAnimationComplete={() => {
        if (phase === "shown") setSettled(true);
      }}
      {...rest}
    >
      {children}
    </MotionTag>
  );
}
