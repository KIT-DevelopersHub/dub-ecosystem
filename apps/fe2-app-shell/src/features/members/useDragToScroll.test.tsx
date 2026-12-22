// T-762: 組織図をつかんで横に動かす・Shift＋ホイールで横に動く。
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { useRef } from "react";
import { useDragToScroll } from "./useDragToScroll.ts";

function Box({ onName }: { onName?: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useDragToScroll(ref);
  return (
    <div ref={ref} data-testid="box">
      <span data-testid="name" onClick={onName}>名前</span>
      <button data-testid="btn">ボタン</button>
    </div>
  );
}

function setup(onName?: () => void): HTMLElement {
  const { getByTestId } = render(<Box {...(onName ? { onName } : {})} />);
  const el = getByTestId("box");
  Object.defineProperty(el, "scrollWidth", { value: 2000, configurable: true });
  Object.defineProperty(el, "clientWidth", { value: 500, configurable: true });
  el.scrollLeft = 300;
  return el;
}

const ptr = (type: string, x: number, extra: Partial<PointerEventInit> = {}) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, clientX: x, ...extra });

// jsdom has no PointerEvent in some versions
if (typeof globalThis.PointerEvent === "undefined") {
  class PE extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  (globalThis as unknown as { PointerEvent: typeof PE }).PointerEvent = PE;
}

describe("useDragToScroll", () => {
  it("dragging the chart with the mouse scrolls it sideways", () => {
    const el = setup();
    el.dispatchEvent(ptr("pointerdown", 400));
    el.dispatchEvent(ptr("pointermove", 350));
    expect(el.scrollLeft).toBe(350);
    el.dispatchEvent(ptr("pointermove", 450));
    expect(el.scrollLeft).toBe(250);
    el.dispatchEvent(ptr("pointerup", 450));
    expect(el.dataset.dragging).toBeUndefined();
  });

  it("a tiny move is still a click; a drag swallows the click that follows", () => {
    let clicks = 0;
    const el = setup(() => clicks++);
    const name = el.querySelector('[data-testid="name"]') as HTMLElement;
    name.dispatchEvent(ptr("pointerdown", 400));
    name.dispatchEvent(ptr("pointermove", 402));
    name.dispatchEvent(ptr("pointerup", 402));
    name.click();
    expect(clicks).toBe(1);
    expect(el.scrollLeft).toBe(300);

    name.dispatchEvent(ptr("pointerdown", 400));
    name.dispatchEvent(ptr("pointermove", 300));
    name.dispatchEvent(ptr("pointerup", 300));
    name.click();
    expect(clicks).toBe(1);
    expect(el.scrollLeft).toBe(400);
  });

  it("does not start on a button, and ignores touch (browser scrolls natively)", () => {
    const el = setup();
    const btn = el.querySelector('[data-testid="btn"]') as HTMLElement;
    btn.dispatchEvent(ptr("pointerdown", 400));
    btn.dispatchEvent(ptr("pointermove", 300));
    expect(el.scrollLeft).toBe(300);
    el.dispatchEvent(ptr("pointerdown", 400, { pointerType: "touch", pointerId: 2 }));
    el.dispatchEvent(ptr("pointermove", 300, { pointerType: "touch", pointerId: 2 }));
    expect(el.scrollLeft).toBe(300);
  });

  it("Shift + vertical wheel scrolls sideways; plain wheel and horizontal wheel are left to the browser", () => {
    const el = setup();
    const shift = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120, shiftKey: true });
    el.dispatchEvent(shift);
    expect(el.scrollLeft).toBe(420);
    expect(shift.defaultPrevented).toBe(true);

    const plain = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    el.dispatchEvent(plain);
    expect(el.scrollLeft).toBe(420);
    expect(plain.defaultPrevented).toBe(false);

    const sideways = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 120, shiftKey: true });
    el.dispatchEvent(sideways);
    expect(sideways.defaultPrevented).toBe(false);
  });
});
