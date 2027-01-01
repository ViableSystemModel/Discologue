import { type Action, type Takes, infoOf } from "./actions";

/** What someone does with a mouse, trackpad, finger or pen. A pen counts as a mouse. */
export const GESTURES = {
  Click: { takes: "press", words: "click" },
  DoubleClick: { takes: "press", words: "double-click" },
  RightClick: { takes: "press", words: "right-click" },
  MiddleClick: { takes: "press", words: "middle-click" },
  Tap: { takes: "press", words: "tap", touch: true },
  DoubleTap: { takes: "press", words: "double-tap", touch: true },
  LongPress: { takes: "press", words: "long press", touch: true },
  Drag: { takes: "drag", words: "drag" },
  RightDrag: { takes: "drag", words: "right-drag" },
  MiddleDrag: { takes: "drag", words: "middle-drag" },
  TouchDrag: { takes: "drag", words: "drag with one finger", touch: true },
  LongPressDrag: { takes: "drag", words: "long press and drag", touch: true },
  Scroll: { takes: "scroll", words: "scroll" },
  ScrollSideways: { takes: "scroll", words: "scroll sideways" },
  Pinch: { takes: "pinch", words: "pinch", touch: true },
} as const satisfies Record<string, { takes: Takes; words: string; touch?: true }>;

export type Gesture = keyof typeof GESTURES;

/** What's under the pointer, or has the keyboard's focus. */
export const PLACES = { background: "on the background", card: "on a Passage", dot: "on a link dot", line: "on a link" } as const;
export type Where = keyof typeof PLACES;

type Letter =
  | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M"
  | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z";
const NAMED_KEYS = ["Enter", "Space", "Escape", "Delete", "Backspace", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
type Key = Letter | (typeof NAMED_KEYS)[number];

/** Mod is Ctrl, or Cmd on a Mac. Space can be held like the others, but only for gestures. */
export type Modifier = "Mod" | "Shift" | "Alt" | "Space";
const HELD = ["", "Mod+", "Shift+", "Alt+", "Space+", "Mod+Shift+", "Mod+Alt+", "Shift+Alt+"] as const;
type Held = (typeof HELD)[number];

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
  copyPassages: ["Mod+C"],
  cutPassages: ["Mod+X"],
  pastePassages: ["Mod+V"],
  stackSelected: ["S"],
  portalSelected: ["P"],
  deleteSelected: ["Delete", "Backspace"],
  autoLayout: [],

  togglePlaytest: [],
  undoChoice: [],
  continueConversation: [],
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

const isKey = (what: string) => /^[A-Z]$/.test(what) || NAMED_KEYS.some((key) => key === what);

/** Whether it's written the way the input layer says it, and is something it can tell apart. */
export function isInput(text: unknown): text is Input {
  if (typeof text !== "string") return false;
  const { held, what, where } = parseInput(text);
  if (text !== `${held && `${held}+`}${what}${where === undefined ? "" : `@${where}`}`) return false;
  if (!HELD.some((each) => each === (held && `${held}+`))) return false;
  if (where !== undefined && !Object.hasOwn(PLACES, where)) return false;
  // A link can't have the keyboard's focus, and Space can only be held for gestures.
  if (isKey(what)) return held !== "Space" && where !== "line";
  if (!Object.hasOwn(GESTURES, what)) return false;
  // These do the same wherever they happen.
  if ((what === "Pinch" || what.startsWith("Scroll")) && where !== undefined) return false;
  // Holding Shift is another way to scroll sideways, and pinching doesn't look at what's held.
  return !(what === "Pinch" && held) && !(what === "ScrollSideways" && held.includes("Shift"));
}

/** Whether it's done with fingers, and not with a mouse or keyboard. */
export function isTouch(input: Input): boolean {
  const { what } = parseInput(input);
  return what in GESTURES && "touch" in GESTURES[what as Gesture];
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
  const words = what in GESTURES ? GESTURES[what as Gesture].words : what.replace(/^Arrow(.+)/, "$1 arrow");
  return [...(held ? held.split("+") : []), words].map((part) => (part === "Mod" ? (mac ? "Cmd" : "Ctrl") : part)).join("+");
}

/** How to say what triggers an action, with where it happens unless that's always the same. */
export function describeUse(action: Action, input: Input, mac = false): string {
  const { where } = parseInput(input);
  return where && !infoOf(action).on ? `${describeInput(input, mac)} ${PLACES[where as Where]}` : describeInput(input, mac);
}

/** How to do something with a mouse or keyboard, for a hint. */
export function waysTo(bindings: Bindings, action: Action, mac = false): string {
  const inputs = bindings[action].filter((input) => !isTouch(input));
  // Not every mouse has a middle button that's easy to use.
  const usual = inputs.filter((input) => !input.includes("Middle"));
  return [...new Set((usual.length > 0 ? usual : inputs).map((input) => describeInput(input, mac)))].join(" or ");
}

/** What a button does, and how to do the same without it. */
export function titled(bindings: Bindings, label: string, action: Action, mac = false): string {
  const ways = waysTo(bindings, action, mac);
  return ways ? `${label} (${ways})` : label;
}

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
