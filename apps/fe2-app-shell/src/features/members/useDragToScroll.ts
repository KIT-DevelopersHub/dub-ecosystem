// 組織図の横スクロールを、ホイールの横方向に頼らず動かせるようにする (T-762)。
// - マウスで図をつかんで左右に動かす(ボタンやリンクの上では始めない。動かしたあとのクリックは打ち消す)
// - Shift＋ホイール(縦)を横スクロールにする(ブラウザが自分で横にしない環境・アプリ向け)
// タッチ・ペンはブラウザの標準のスクロールに任せる(何もしない)。印刷・縦スクロールには触れない。
import { useEffect, type RefObject } from "react";

const DRAG_THRESHOLD_PX = 4;
const INTERACTIVE = "a,button,input,select,textarea,label,[role=button],[contenteditable=true]";

export function useDragToScroll(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const canScrollX = (): boolean => el.scrollWidth > el.clientWidth + 1;

    let startX = 0;
    let startLeft = 0;
    let pointerId: number | null = null;
    let dragging = false;
    let suppressClick = false;

    const onPointerDown = (e: PointerEvent): void => {
      if (e.pointerType !== "mouse" || e.button !== 0 || !canScrollX()) return;
      if ((e.target as Element | null)?.closest?.(INTERACTIVE)) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startLeft = el.scrollLeft;
      dragging = false;
    };
    const onPointerMove = (e: PointerEvent): void => {
      if (pointerId !== e.pointerId) return;
      const dx = e.clientX - startX;
      if (!dragging) {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        el.setPointerCapture?.(e.pointerId);
        el.dataset.dragging = "true";
      }
      el.scrollLeft = startLeft - dx;
      e.preventDefault();
    };
    const end = (e: PointerEvent): void => {
      if (pointerId !== e.pointerId) return;
      if (dragging) suppressClick = true;
      pointerId = null;
      dragging = false;
      delete el.dataset.dragging;
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    // ドラッグの最後に飛ぶ click は、名前などを押したことにしない。
    const onClick = (e: MouseEvent): void => {
      if (!suppressClick) return;
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const onWheel = (e: WheelEvent): void => {
      if (!e.shiftKey || !canScrollX()) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // すでに横向き = ブラウザに任せる
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += e.deltaY * unit;
      e.preventDefault();
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("click", onClick, true);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("wheel", onWheel);
      delete el.dataset.dragging;
    };
  }, [ref]);
}
