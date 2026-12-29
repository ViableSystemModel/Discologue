import { createEffect } from "solid-js";

type TextField = HTMLTextAreaElement | HTMLInputElement;

/**
 * Keeps showing a text that others may be typing in too. Setting it as the field's value would
 * throw the person's caret to the end each time someone else types.
 */
export function followText(field: () => TextField | undefined, text: () => string) {
  createEffect(text, (next) => {
    const element = field();
    if (!element || element.value === next) return;
    const old = element.value;
    const { selectionStart, selectionEnd } = element;
    element.value = next;
    if (document.activeElement !== element || selectionStart === null || selectionEnd === null) return;
    element.setSelectionRange(moveCaret(selectionStart, old, next), moveCaret(selectionEnd, old, next));
  });
}

/** Where a position in the old text is now. */
export function moveCaret(position: number, old: string, next: string): number {
  const shortest = Math.min(old.length, next.length);
  let prefix = 0;
  while (prefix < shortest && old[prefix] === next[prefix]) prefix++;
  if (position <= prefix) return position;
  let suffix = 0;
  while (suffix < shortest - prefix && old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  const fromEnd = old.length - position;
  return fromEnd <= suffix ? next.length - fromEnd : next.length - suffix;
}
