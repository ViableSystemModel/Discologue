import { ACTIONS, type Action } from "./actions";
import { takesKeys } from "./choices";
import { type Hands, type Held, createHands } from "./input";

/** Keys that only do something together with another. */
const HELD_KEYS = ["Control", "Meta", "Shift", "Alt", "AltGraph", "CapsLock", "Fn", "OS"];
/** One turn of a wheel or swipe on a trackpad scrolls many times, not always in quite the same direction. */
const ONE_SCROLL_MS = 300;

/**
 * Hears what someone does, to give it to an action. It uses the same hands as the editor, so the
 * editor recognizes whatever is heard here. It may not be an input that the action can have.
 */
export function createRecorder(action: Action, heard: (input: string) => void): Hands {
  const { takes } = ACTIONS[action];
  let scrolled = -Infinity;
  const hands = createHands<string>((held, what, where) => {
    if (HELD_KEYS.includes(what)) return undefined;
    // It may still become a drag.
    if (what === "LongPress" && takes === "drag") return undefined;
    return `${[...held, what].join("+")}${where ? `@${where}` : ""}`;
  }, (input, { phase }) => {
    // The rest of a drag or pinch that was heard already. Pinching on a trackpad only moves.
    if (phase === "end" || phase === "cancel" || (phase === "move" && input !== "Pinch")) return;
    heard(input);
  });
  return {
    ...hands,
    scroll: (...moment) => {
      const more = Date.now() - scrolled < ONE_SCROLL_MS;
      scrolled = Date.now();
      if (!more) hands.scroll(...moment);
    },
    /** Some actions need a Passage to have the focus. The rest don't mind what has it. */
    keyDown: (name: string, held: Held) =>
      hands.keyDown(name, held, takesKeys(action) && "on" in ACTIONS[action] ? { on: "card" } : undefined),
  };
}
