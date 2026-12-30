import { type Action, infoOf } from "./actions";
import { type Bindings, type Modifier, type Where, createLookup } from "./bindings";

export type Point = { x: number; y: number };

/** What an input landed on. */
export type Target = {
  on: Where;
  cardId?: string;
  optionId?: string;
  /**
   * Whether it's where failure of a Skill Check leads, and not the option itself. Without an option,
   * that's the Passage's own Skill Check.
   */
  failure?: boolean;
};

/** One moment of an action being performed. Points are measured from the canvas's corner. */
export type Performed = {
  /** `once` for presses and scrolls. The rest go start, move…, then end or cancel. */
  phase: "once" | "start" | "move" | "end" | "cancel";
  at: Point;
  /** Where a drag began. */
  from: Point;
  on: Target;
  /** How far it scrolled or two fingers moved. */
  by: Point;
  /** How much two fingers spread since the last moment. */
  scale: number;
  /** Whether it's only because a key is still held down. */
  again?: boolean;
};

export type PointerInput = {
  id: number;
  touch: boolean;
  /** As in the DOM: 0 is left, 1 is middle, 2 is right. */
  button: number;
  at: Point;
  held: Held;
  /** For a finger, the closest link dot in reach, as it can't aim at one of a few pixels. */
  nearDot?: Target;
};
export type Held = { mod: boolean; shift: boolean; alt: boolean };

/** How far a press may wander and still be a press. Fingers are less steady. */
const SLOP = { mouse: 3, touch: 10 };
const DOUBLE_MS = 400;
const DOUBLE_DISTANCE = { mouse: 6, touch: 30 };
const LONG_PRESS_MS = 450;
const BUTTONS = ["", "Middle", "Right"];

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const isModKey = (name: string) => name === "Control" || name === "Meta";
const nowhere: Target = { on: "background" };
const still: Point = { x: 0, y: 0 };

type Press<Meaning> = {
  id: number;
  touch: boolean;
  button: number;
  from: Point;
  at: Point;
  on: Target;
  nearDot?: Target;
  held: Modifier[];
  /** Spent when a long press did something, so letting go does nothing more. */
  phase: "pressed" | "long" | "dragging" | "spent";
  action?: Meaning;
};

/**
 * Tells what people do with their hands: which keys, clicks and gestures. What each one means is up
 * to `find`, which says nothing for those that mean nothing.
 */
export function createHands<Meaning extends string>(
  find: (held: ReadonlyArray<Modifier>, what: string, where?: Where) => Meaning | undefined,
  perform: (action: Meaning, moment: Performed) => void,
) {
  const fingers = new Map<number, Point>();
  let press: Press<Meaning> | undefined;
  let pinch: { action?: Meaning; at: Point; spread: number } | undefined;
  let longPress: ReturnType<typeof setTimeout> | undefined;
  let last: { what: string; time: number; at: Point; on: Target } | undefined;
  let space: { on?: Target; used: boolean } | undefined;
  let modKeyDown = false;

  const heldNow = (held: Held): Modifier[] => [
    ...(held.mod ? ["Mod" as const] : []),
    ...(held.shift ? ["Shift" as const] : []),
    ...(held.alt ? ["Alt" as const] : []),
    ...(space ? ["Space" as const] : []),
  ];

  const tell = (action: Meaning | undefined, moment: Partial<Performed> & Pick<Performed, "phase" | "at">) => {
    if (action) perform(action, { from: moment.at, on: nowhere, by: still, scale: 1, ...moment });
    return action !== undefined;
  };

  const tellDrag = (phase: Performed["phase"]) => {
    if (press) tell(press.action, { phase, at: press.at, from: press.from, on: press.on });
  };

  const beginDrag = (what: string) => {
    if (!press) return;
    clearTimeout(longPress);
    press.phase = "dragging";
    // Only for pulling, so that tapping the edge of a Passage still selects it.
    const pulled = what === "TouchDrag" && press.nearDot ? find(press.held, what, "dot") : undefined;
    if (pulled) press.on = press.nearDot!;
    press.action = pulled ?? find(press.held, what, press.on.on);
    tellDrag("start");
    tellDrag("move");
  };

  const pinchNow = () => {
    const [a, b] = [...fingers.values()];
    return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.max(1, distance(a, b)) };
  };

  const release = (at: Point) => {
    if (!press || press.phase !== "pressed") return;
    const { touch, on, held } = press;
    const kind = touch ? "touch" : "mouse";
    const single = touch ? "Tap" : `${BUTTONS[press.button] ?? ""}Click`;
    const what = [...held, single].join("+");
    const again = last && last.what === what && Date.now() - last.time < DOUBLE_MS &&
      distance(last.at, at) < DOUBLE_DISTANCE[kind] && last.on.on === on.on && last.on.cardId === on.cardId;
    const double = again && press.button === 0 ? find(held, touch ? "DoubleTap" : "DoubleClick", on.on) : undefined;
    last = double ? undefined : { what, time: Date.now(), at, on };
    tell(double ?? find(held, single, on.on), { phase: "once", at, on });
  };

  const isDragging = () => press?.phase === "dragging" && press.action !== undefined;

  /** Stops what's being dragged, and says whether anything was. */
  const cancel = (): boolean => {
    clearTimeout(longPress);
    const dragging = isDragging();
    if (dragging) tellDrag("cancel");
    if (press) Object.assign(press, { phase: "spent", action: undefined });
    return dragging;
  };

  return {
    /** Says whether this may become something, so that the pointer should be followed. */
    down: (pointer: PointerInput, on: Target): void => {
      if (pointer.touch) {
        fingers.set(pointer.id, pointer.at);
        if (fingers.size === 2) {
          cancel();
          press = undefined;
          pinch = { ...pinchNow(), action: find([], "Pinch") };
          tell(pinch.action, { phase: "start", at: pinch.at });
        }
        if (fingers.size > 1) return;
      }
      if (press) return;
      if (space) space.used = true;
      press = {
        id: pointer.id, touch: pointer.touch, button: pointer.button, from: pointer.at, at: pointer.at, on,
        nearDot: pointer.nearDot, held: heldNow(pointer.held), phase: "pressed",
      };
      if (!pointer.touch) return;
      clearTimeout(longPress);
      longPress = setTimeout(() => {
        if (press?.phase !== "pressed") return;
        press.phase = tell(find(press.held, "LongPress", on.on), { phase: "once", at: press.at, on }) ? "spent" : "long";
      }, LONG_PRESS_MS);
    },

    move: (id: number, at: Point): void => {
      if (fingers.has(id)) fingers.set(id, at);
      if (pinch && fingers.size === 2) {
        const now = pinchNow();
        tell(pinch.action, {
          phase: "move", at: now.at, from: pinch.at,
          by: { x: now.at.x - pinch.at.x, y: now.at.y - pinch.at.y }, scale: now.spread / pinch.spread,
        });
        pinch = { ...now, action: pinch.action };
        return;
      }
      if (!press || press.id !== id) return;
      press.at = at;
      if (press.phase === "dragging") {
        tellDrag("move");
      } else if (press.phase !== "spent" && distance(press.from, at) > SLOP[press.touch ? "touch" : "mouse"]) {
        beginDrag(press.phase === "long" ? "LongPressDrag" : press.touch ? "TouchDrag" : `${BUTTONS[press.button] ?? ""}Drag`);
      }
    },

    up: (id: number, at: Point): void => {
      fingers.delete(id);
      if (pinch) {
        tell(pinch.action, { phase: "end", at: pinch.at });
        // The other finger does nothing more until it's lifted too.
        pinch = undefined;
      }
      if (!press || press.id !== id) return;
      clearTimeout(longPress);
      press.at = at;
      if (press.phase === "dragging") tellDrag("end");
      else release(at);
      press = undefined;
    },

    /** The system took the pointer away. */
    lost: (id: number): void => {
      fingers.delete(id);
      pinch = undefined;
      if (press?.id !== id) return;
      cancel();
      press = undefined;
    },

    scroll: (at: Point, by: Point, held: Held): void => {
      // Browsers report pinching on a trackpad as scrolling with Ctrl held. Only the key tells them apart.
      if (held.mod && !modKeyDown) {
        const scale = Math.exp(-Math.max(-15, Math.min(15, by.y)) * 0.01);
        tell(find([], "Pinch"), { phase: "move", at, scale });
        return;
      }
      const modifiers = heldNow(held);
      if (space) space.used = true;
      // Holding Shift makes some browsers scroll sideways by themselves, and others not.
      const sideways = !held.shift && Math.abs(by.x) > Math.abs(by.y);
      tell(find(modifiers, sideways ? "ScrollSideways" : "Scroll"), {
        phase: "once", at,
        by: held.shift ? { x: by.y || by.x, y: 0 } : sideways ? { x: by.x, y: 0 } : by,
      });
    },

    /** Says whether the key did something, and the browser should leave it alone. */
    keyDown: (name: string, held: Held, on?: Target, again = false): boolean => {
      if (isModKey(name)) modKeyDown = true;
      const key = name === " " ? "Space" : name.length === 1 ? name.toUpperCase() : name;
      if (key === "Space") {
        space ??= { on, used: false };
        return true;
      }
      return tell(find(heldNow(held).filter((each) => each !== "Space"), key, on?.on), { phase: "once", at: still, on, again });
    },
    /** Space only counts as a key once it's let go without having been held for something else. */
    keyUp: (name: string, held: Held): void => {
      if (isModKey(name)) modKeyDown = false;
      if (name !== " " || !space) return;
      const { on, used } = space;
      space = undefined;
      if (!used) tell(find(heldNow(held), "Space", on?.on), { phase: "once", at: still, on });
    },

    /** Whether Space is held, for showing that dragging does something else. */
    spaceHeld: () => space !== undefined,
    isDragging,
    cancel,
    /** The window lost sight of what's held. */
    reset: (): void => {
      cancel();
      press = undefined;
      pinch = undefined;
      space = undefined;
      modKeyDown = false;
      fingers.clear();
    },
  };
}

/** Turns keys, pointers and scrolling into actions, without knowing what the actions mean. */
export function createInput(bindings: Bindings, perform: (action: Action, moment: Performed) => void) {
  let find = createLookup(bindings);
  /** A drag can be cancelled whatever else is held, as that may be for the drag. */
  const cancels = (what: string, where?: Where) =>
    hands.isDragging() && find([], what, where) === "cancel" ? "cancel" : undefined;
  const hands: ReturnType<typeof createHands<Action>> = createHands<Action>(
    (held, what, where) => find(held, what, where) ?? cancels(what, where),
    (action, moment) => {
      if (!moment.again || infoOf(action).repeats) perform(action, moment);
    },
  );
  return {
    ...hands,
    /** From now on, inputs do what these say. */
    rebind: (next: Bindings): void => { find = createLookup(next); },
  };
}

export type Hands = ReturnType<typeof createHands>;
export type EditorInput = ReturnType<typeof createInput>;
