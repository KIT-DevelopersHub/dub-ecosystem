// First-paint "ドワー" entrance curtain.
//
// ★ Timing fix (2026-09): this is now a PLAIN, server-rendered, CSS-only overlay.
// It is present in the SSR HTML, so it covers the page from the VERY FIRST PAINT
// — no more "content flashes, THEN a curtain drops over it, then reveals again"
// (that jarring, mistimed feel came from mounting the curtain only after React
// hydration in a client effect). Now the blue curtain is up before anything else
// is seen, holds a beat with the brand mark + a blooming shockwave ring, then
// recedes (fade + scale + blur) to reveal the hero rising underneath.
//
// Everything (hold, recede, hide, ring bloom, mark fade-in) is driven by pure
// CSS @keyframes anchored to first paint (see .lp-entrance* in globals.css), so:
//   • no JS / no hydration is required for it to play AND to get out of the way
//     (it ends at visibility:hidden + pointer-events:none, `forwards`) — content
//     is never trapped behind it, even with JS disabled;
//   • under prefers-reduced-motion the whole overlay is display:none from the
//     start (CSS @media), so reduced-motion users see the settled page instantly.
//
// The hero's own entrance burst (Hero.tsx) is anchored to the same first-paint
// clock so the hero rises just as this curtain recedes — the two read as one
// coordinated motion instead of drifting apart.
//
// It is purely decorative (aria-hidden) and self-clearing; no client JS needed.

export function Entrance() {
  return (
    <div className="lp-entrance" aria-hidden="true">
      {/* Shockwave ring — viewport-centered (the curtain fills the viewport and
          centers its content), blooms EARLY on the blue screen around the mark.
          Pure-CSS @keyframes; decorative. */}
      <span className="lp-entrance-ripple" aria-hidden="true" />
      <span className="lp-entrance-mark">HOKURIKU IT CONFERENCE</span>
    </div>
  );
}
