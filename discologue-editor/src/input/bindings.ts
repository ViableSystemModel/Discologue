import type { Action, Takes } from "./actions";

/** What someone does with a mouse, trackpad, finger or pen. A pen counts as a mouse. */
export const GESTURES = {
  Click: { takes: "press", words: "click" },
  DoubleClick: { takes: "press", words: "double-click" },
  RightClick: { takes: "press", words: "right-click" },
  MiddleClick: { takes: "press", words: "middle-click" },
  Tap: { takes: "press", words: "tap" },
  DoubleTap: { takes: "press", words: "double-tap" },
  LongPress: { takes: "press", words: "long press" },
  Drag: { takes: "drag", words: "drag" },
  RightDrag: { takes: "drag", words: "right-drag" },
  MiddleDrag: { takes: "drag", words: "middle-drag" },
  TouchDrag: { takes: "drag", words: "drag with one finger" },
  LongPressDrag: { takes: "drag", words: "long press and drag" },
  Scroll: { takes: "scroll", words: "scroll" },
  ScrollSideways: { takes: "scroll", words: "scroll sideways" },
  Pinch: { takes: "pinch", words: "pinch" },
} as const satisfies Record<string, { takes: Takes; words: string }>;

export type Gesture = keyof typeof GESTURES;

/** What's under the pointer, or has the keyboard's focus. */
export type Where = "background" | "card" | "dot" | "line";

type Letter =
  | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M"
  | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z";
type Key = Letter | "Enter" | "Space" | "Escape" | "Delete" | "Backspace" | "Tab" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/** Mod is Ctrl, or Cmd on a Mac. Space can be held like the others, but only for gestures. */
export type Modifier = "Mod" | "Shift" | "Alt" | "Space";
type Held = "" | "Mod+" | "Shift+" | "Alt+" | "Space+" | "Mod+Shift+" | "Mod+Alt+" | "Shift+Alt+";

/** Such as "Mod+Z", "Shift+Drag@background" or "Pinch". Without a place, it works anywhere. */
export type Input = `${Held}${Gesture | Key}${"" | `@${Where}`}`;

export type Bindings = Record<Action, readonly Input[]>;

/** What triggers each action. An input can only do one thing in one place. */
export const DEFAULT_BINDINGS: Bindings = {
  undo: ["Mod+Z"],
  redo: ["Mod+Shift+Z", "Mod+Y"],
  cancel: ["Escape"],

  moveView: ["RightDrag", "MiddleDrag", "Space+Drag", "TouchDrag@background", "TouchDrag@line"],
  scrollView: ["Shift+Scroll", "ScrollSideways"],
  scrollZoom: ["Scroll", "Mod+Scroll"],
  pinchView: ["Pinch"],
  zoomIn: [],
  zoomOut: [],
  fitView: ["F"],
  focusCard: ["DoubleClick@card", "DoubleTap@card"],

  selectCard: ["Click@card", "Tap@card", "Enter@card", "Space@card"],
  toggleCard: ["Mod+Click@card", "Shift+Click@card", "Alt+Click@card"],
  pickCards: ["LongPress@card"],
  selectLine: ["Click@line", "Tap@line"],
  clearSelection: ["Click@background", "Tap@background"],
  selectBox: ["Drag@background", "LongPressDrag@background"],
  addSelectBox: ["Shift+Drag@background"],

  moveCards: ["Drag@card", "TouchDrag@card"],
  drawLink: ["Drag@dot", "TouchDrag@dot"],
  createHere: ["DoubleClick@background", "DoubleTap@background"],
  addPassage: [],
  deleteSelected: ["Delete", "Backspace"],
  autoLayout: [],

  togglePlaytest: [],
  undoChoice: [],
  playAgain: [],
  restartPlaytest: [],
};

export type ParsedInput = { held: string; what: string; where?: string; takes: Takes };

export function parseInput(input: string): ParsedInput {
  const [combo, where] = input.split("@");
  const parts = combo.split("+");
  const what = parts.pop()!;
  return { held: parts.join("+"), what, where, takes: what in GESTURES ? GESTURES[what as Gesture].takes : "press" };
}

/** Finds the action for an input. One bound to the place it happened comes before one for anywhere. */
export function createLookup(bindings: Bindings) {
  const actions = new Map<string, Action>();
  for (const [action, inputs] of Object.entries(bindings) as [Action, readonly Input[]][]) {
    for (const input of inputs) actions.set(input, action);
  }
  return (held: ReadonlyArray<Modifier>, what: string, where?: Where): Action | undefined => {
    const combo = [...held, what].join("+");
    return (where && actions.get(`${combo}@${where}`)) ?? actions.get(combo);
  };
}

/** How to say an input to a person, such as "Shift+drag" or "Ctrl+Z". */
export function describeInput(input: Input, mac = false): string {
  const { held, what } = parseInput(input);
  const words = what in GESTURES ? GESTURES[what as Gesture].words : what;
  return [...(held ? held.split("+") : []), words].map((part) => (part === "Mod" ? (mac ? "Cmd" : "Ctrl") : part)).join("+");
}
