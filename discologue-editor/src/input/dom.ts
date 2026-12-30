import { guard } from "~/errors/errors";
import type { Hands, Held, Point, Target } from "./input";

/** What a pointer or the keyboard's focus is on. Nothing when it's a control of its own. */
export function targetOf(element: EventTarget | null): Target | undefined {
  if (!(element instanceof Element)) return undefined;
  const { nodeId: cardId } = element.closest<HTMLElement>("[data-node-id]")?.dataset ?? {};
  const dot = element.closest<HTMLElement>("[data-dot]");
  if (dot) return { on: "dot", cardId, optionId: dot.dataset.dot, failure: "failure" in dot.dataset };
  if (element.closest("button, a, input, [data-control]")) return undefined;
  if (cardId !== undefined) return { on: "card", cardId };
  const line = element.closest<SVGElement>("[data-line]")?.dataset;
  if (line) return { on: "line", cardId: line.line, optionId: line.option, failure: "failure" in line };
  return { on: "background" };
}

export const heldKeys = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): Held =>
  ({ mod: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey });

/**
 * Which key was pressed. Usually that's the character it gives, so that letters are where the
 * person's keyboard has them. With Alt, a Mac gives another character, and keyboards for other
 * scripts have no Latin letters: then it's the letter that a US keyboard has in that place.
 */
export function keyName({ key, code, altKey }: { key: string; code: string; altKey: boolean }): string {
  if (/^[a-z]$/i.test(key)) return key;
  const otherScript = /^\p{L}$/u.test(key) && !/\p{Script=Latin}/u.test(key);
  const character = [...key].length === 1 || key === "Dead";
  return ((altKey && character) || otherScript) && /^Key[A-Z]$/.test(code) ? code.slice(3) : key;
}

/** Passes on what people do with pointers in an element, until it's stopped. Keys come from the whole page. */
export function followPointers(element: HTMLElement, input: Pick<Hands, "down" | "move" | "up" | "lost" | "scroll">): () => void {
  const stopping = new AbortController();
  const on = <Name extends keyof HTMLElementEventMap>(name: Name, handle: (e: HTMLElementEventMap[Name]) => void) =>
    element.addEventListener(name, guard(handle), { signal: stopping.signal, passive: false });
  const pointIn = (e: { clientX: number; clientY: number }): Point => {
    const { left, top } = element.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };

  on("pointerdown", (e) => {
    const target = targetOf(e.target);
    if (!target) return;
    // Follows it from here on, also outside the element or when what it's on goes away.
    try { element.setPointerCapture(e.pointerId); } catch { /* It's gone already. */ }
    input.down({ id: e.pointerId, touch: e.pointerType === "touch", button: e.button, at: pointIn(e), held: heldKeys(e) }, target);
  });
  on("pointermove", (e) => input.move(e.pointerId, pointIn(e)));
  on("pointerup", (e) => input.up(e.pointerId, pointIn(e)));
  on("pointercancel", (e) => input.lost(e.pointerId));
  on("wheel", (e) => {
    e.preventDefault();
    // Some browsers count in lines, of which a notch of the wheel is three.
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 33;
    input.scroll(pointIn(e), { x: e.deltaX * unit, y: e.deltaY * unit }, heldKeys(e));
  });
  // Or else the browser starts scrolling by itself.
  on("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  on("contextmenu", (e) => e.preventDefault());
  return () => stopping.abort();
}
