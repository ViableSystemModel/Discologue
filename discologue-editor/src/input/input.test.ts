import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, type Action } from "./actions";
import { type Bindings, DEFAULT_BINDINGS, describeInput, parseInput } from "./bindings";
import { type Held, type Performed, type Target, createInput } from "./input";

const NONE: Held = { mod: false, shift: false, alt: false };
const background: Target = { on: "background" };
const card: Target = { on: "card", cardId: "a" };

function setup(bindings: Bindings = DEFAULT_BINDINGS) {
  const seen: [Action, Performed][] = [];
  const input = createInput(bindings, (action, moment) => seen.push([action, moment]));
  const press = (on: Target, { id = 1, touch = false, button = 0, held = NONE, x = 0, y = 0 } = {}) =>
    input.down({ id, touch, button, held, at: { x, y } }, on);
  const click = (on: Target, options: Parameters<typeof press>[1] = {}) => {
    press(on, options);
    input.up(options.id ?? 1, { x: options.x ?? 0, y: options.y ?? 0 });
  };
  /** What was done since the last time, without the moves. */
  const done = () => seen.splice(0).filter(([, { phase }]) => phase !== "move").map(([action, { phase }]) => (phase === "once" ? action : `${action} ${phase}`));
  return { ...input, seen, press, click, done };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the default bindings", () => {
  const all = Object.entries(DEFAULT_BINDINGS).flatMap(([action, inputs]) =>
    inputs.map((input) => ({ action: action as Action, input, ...parseInput(input) })));

  it("give every input only one thing to do, of a kind it can do", () => {
    expect(new Set(all.map(({ input }) => input)).size).toBe(all.length);
    for (const { action, input, takes } of all) expect(takes, input).toBe(ACTIONS[action].takes);
  });

  it("leave nothing out of reach on a touch screen", () => {
    const byTouch = /^(Tap|DoubleTap|LongPress|TouchDrag|LongPressDrag|Pinch)$/;
    // Pinching moves and zooms, a second finger cancels, and long presses select several.
    const otherwise: Partial<Record<Action, Action>> = {
      scrollView: "pinchView", scrollZoom: "pinchView", cancel: "pinchView", toggleCard: "pickCards", addSelectBox: "pickCards",
    };
    const reachable = (action: Action): boolean =>
      "button" in ACTIONS[action] || all.some((each) => each.action === action && byTouch.test(each.what) && !each.held);
    for (const action of Object.keys(ACTIONS) as Action[]) {
      expect(reachable(action) || reachable(otherwise[action] ?? action), action).toBe(true);
    }
  });
});

it("says how to do something", () => {
  expect(describeInput("Mod+Shift+Z")).toBe("Ctrl+Shift+Z");
  expect(describeInput("Mod+Z", true)).toBe("Cmd+Z");
  expect(describeInput("Space+Drag")).toBe("Space+drag");
  expect(describeInput("DoubleClick@background")).toBe("double-click");
});

it("does what other bindings say", () => {
  const { press, move, done } = setup({ ...DEFAULT_BINDINGS, moveView: ["Drag@background"], selectBox: [], fitView: ["Shift+Click@card"] });
  press(background);
  move(1, { x: 50, y: 0 });
  expect(done()).toEqual(["moveView start"]);
});

describe("with a mouse", () => {
  it("tells clicks, double-clicks and drags apart", async () => {
    const { press, click, move, up, done, seen } = setup();
    click(card);
    expect(done()).toEqual(["selectCard"]);
    click(card, { x: 2 });
    expect(done()).toEqual(["focusCard"]);
    click(card);
    click({ ...card, cardId: "b" });
    expect(done()).toEqual(["selectCard", "selectCard"]);
    await vi.advanceTimersByTimeAsync(500);
    click({ ...card, cardId: "b" });
    expect(done()).toEqual(["selectCard"]);

    press(card, { x: 10 });
    move(1, { x: 12, y: 0 });
    expect(seen).toEqual([]);
    move(1, { x: 30, y: 0 });
    expect(seen.map(([, moment]) => [moment.phase, moment.from.x, moment.at.x])).toEqual([["start", 10, 30], ["move", 10, 30]]);
    up(1, { x: 30, y: 0 });
    expect(done()).toEqual(["moveCards start", "moveCards end"]);
  });

  it("goes by the keys and buttons that are held", () => {
    const { press, click, move, up, keyDown, keyUp, done } = setup();
    const drag = (on: Target, options: Parameters<typeof press>[1]) => {
      press(on, options);
      move(1, { x: 99, y: 0 });
      up(1, { x: 99, y: 0 });
      return done()[0];
    };
    click(card, { held: { ...NONE, mod: true } });
    expect(done()).toEqual(["toggleCard"]);
    expect(drag(card, { button: 2 })).toBe("moveView start");
    expect(drag(background, { button: 1 })).toBe("moveView start");
    expect(drag(background, {})).toBe("selectBox start");
    expect(drag(background, { held: { ...NONE, shift: true } })).toBe("addSelectBox start");
    expect(drag({ on: "dot", cardId: "a", optionId: "o" }, {})).toBe("drawLink start");

    // Space moves the view, and only counts as a key when it wasn't held for that.
    keyDown(" ", NONE, card);
    expect(drag(card, {})).toBe("moveView start");
    keyUp(" ", NONE);
    expect(done()).toEqual([]);
    keyDown(" ", NONE, card);
    keyUp(" ", NONE);
    expect(done()).toEqual(["selectCard"]);
  });

  it("stops a drag for good when it's cancelled", () => {
    const { press, move, up, lost, keyDown, cancel, done } = setup();
    press(card);
    move(1, { x: 50, y: 0 });
    expect(cancel()).toBe(true);
    move(1, { x: 90, y: 0 });
    up(1, { x: 90, y: 0 });
    expect(done()).toEqual(["moveCards start", "moveCards cancel"]);
    expect(cancel()).toBe(false);

    press(card);
    move(1, { x: 50, y: 0 });
    lost(1);
    expect(done()).toEqual(["moveCards start", "moveCards cancel"]);
    expect(keyDown("Escape", NONE)).toBe(true);
    expect(done()).toEqual(["cancel"]);
  });

  it("cancels a drag whatever else is held, unless that means something itself", () => {
    const { press, move, up, keyDown, rebind, done } = setup();
    const shift = { ...NONE, shift: true };
    press(background, { held: shift });
    move(1, { x: 50, y: 0 });
    expect(keyDown("Escape", shift)).toBe(true);
    expect(done()).toEqual(["addSelectBox start", "cancel"]);
    expect(keyDown("f", shift)).toBe(false);

    rebind({ ...DEFAULT_BINDINGS, fitView: ["Shift+Escape"] });
    keyDown("Escape", shift);
    keyDown("Escape", { ...shift, mod: true });
    expect(done()).toEqual(["fitView", "cancel"]);

    // With nothing to cancel, it's left to the browser, such as for selecting all of a text.
    up(1, { x: 50, y: 0 });
    done();
    rebind({ ...DEFAULT_BINDINGS, cancel: ["A"] });
    expect(keyDown("a", { ...NONE, mod: true })).toBe(false);
    expect(keyDown("a", NONE)).toBe(true);
    expect(done()).toEqual(["cancel"]);
  });

  it("knows which way it scrolls, and a pinch on a trackpad from Ctrl", () => {
    const { scroll, keyDown, keyUp, seen } = setup();
    const ctrl = { ...NONE, mod: true };
    const last = () => { const [[action, { by, scale }]] = seen.splice(0); return [action, by, scale]; };
    const at = { x: 5, y: 5 };
    scroll(at, { x: 2, y: -40 }, NONE);
    expect(last()).toEqual(["scrollZoom", { x: 2, y: -40 }, 1]);
    scroll(at, { x: 30, y: 4 }, NONE);
    expect(last()).toEqual(["scrollView", { x: 30, y: 0 }, 1]);
    scroll(at, { x: 0, y: 100 }, { ...NONE, shift: true });
    expect(last()).toEqual(["scrollView", { x: 100, y: 0 }, 1]);
    scroll(at, { x: 0, y: -5 }, ctrl);
    expect(last()).toEqual(["pinchView", { x: 0, y: 0 }, Math.exp(0.05)]);
    keyDown("Control", ctrl);
    scroll(at, { x: 0, y: 100 }, ctrl);
    expect(last()).toEqual(["scrollZoom", { x: 0, y: 100 }, 1]);
    keyUp("Control", NONE);
  });
});

describe("with fingers", () => {
  const touch = { touch: true };

  it("tells taps, long presses and drags apart", async () => {
    const { press, click, move, up, done } = setup();
    click(card, touch);
    click(card, touch);
    expect(done()).toEqual(["selectCard", "focusCard"]);

    press(card, touch);
    move(1, { x: 6, y: 0 });
    await vi.advanceTimersByTimeAsync(500);
    expect(done()).toEqual(["pickCards"]);
    move(1, { x: 80, y: 0 });
    up(1, { x: 80, y: 0 });
    expect(done()).toEqual([]);

    press(background, touch);
    move(1, { x: 40, y: 0 });
    up(1, { x: 40, y: 0 });
    expect(done()).toEqual(["moveView start", "moveView end"]);
    press(background, touch);
    await vi.advanceTimersByTimeAsync(500);
    move(1, { x: 40, y: 0 });
    up(1, { x: 40, y: 0 });
    expect(done()).toEqual(["selectBox start", "selectBox end"]);
  });

  it("zooms and moves with two, and puts back what the first had begun", () => {
    const { press, move, up, done, seen } = setup();
    press(card, touch);
    move(1, { x: 40, y: 0 });
    press(background, { ...touch, id: 2, x: 140 });
    expect(done()).toEqual(["moveCards start", "moveCards cancel", "pinchView start"]);
    move(2, { x: 240, y: 0 });
    expect(seen).toMatchObject([["pinchView", { at: { x: 140, y: 0 }, by: { x: 50, y: 0 }, scale: 2 }]]);
    up(2, { x: 240, y: 0 });
    seen.length = 0;
    move(1, { x: 90, y: 0 });
    up(1, { x: 90, y: 0 });
    expect(done()).toEqual([]);
    move(1, { x: 90, y: 0 });
    press(card, touch);
    up(1, { x: 0, y: 0 });
    expect(done()).toEqual(["selectCard"]);
  });
});

it("pulls a link from the dot that a finger landed next to, and leaves tapping there alone", () => {
  const nearDot: Target = { on: "dot", cardId: "a", optionId: "o", failure: true };
  const { down, move, up, seen, done } = setup();
  const land = () => down({ id: 1, touch: true, button: 0, at: { x: 0, y: 0 }, held: NONE, nearDot }, card);
  land();
  up(1, { x: 0, y: 0 });
  expect(done()).toEqual(["selectCard"]);
  land();
  move(1, { x: 50, y: 0 });
  expect(seen[0]).toMatchObject(["drawLink", { on: nearDot }]);
  up(1, { x: 50, y: 0 });

  const other = setup({ ...DEFAULT_BINDINGS, drawLink: ["Drag@dot"] });
  other.down({ id: 1, touch: true, button: 0, at: { x: 0, y: 0 }, held: NONE, nearDot }, card);
  other.move(1, { x: 50, y: 0 });
  expect(other.seen[0]).toMatchObject(["moveCards", { on: card }]);
});
