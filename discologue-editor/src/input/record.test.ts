import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, type Action } from "./actions";
import { type Input, DEFAULT_BINDINGS, isInput } from "./bindings";
import { combine, refusal, takesKeys } from "./choices";
import { keyName } from "./dom";
import { type Hands, type Held, type Target, createInput } from "./input";
import { createRecorder } from "./record";

const NONE: Held = { mod: false, shift: false, alt: false };
const background: Target = { on: "background" };
const card: Target = { on: "card", cardId: "a" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Doing = (hands: Hands) => void;
const press = (on: Target, { id = 1, touch = false, button = 0, held = NONE, x = 0 } = {}): Doing =>
  ({ down }) => down({ id, touch, button, held, at: { x, y: 0 } }, on);
const move = (x: number, id = 1): Doing => (hands) => hands.move(id, { x, y: 0 });
const lift = (x = 0, id = 1): Doing => (hands) => hands.up(id, { x, y: 0 });
const wait = (ms: number): Doing => () => { vi.advanceTimersByTime(ms); };
const key = (name: string, held = NONE): Doing => ({ keyDown, keyUp }) => { keyDown(name, held, card); keyUp(name, NONE); };
const scroll = (x: number, y: number, held = NONE): Doing => (hands) => hands.scroll({ x: 0, y: 0 }, { x, y }, held);
const touch = { touch: true };
const shift = { ...NONE, shift: true };

function record(action: Action, ...doings: Doing[]) {
  const heard: string[] = [];
  const recorder = createRecorder(action, (input) => { if (heard.at(-1) !== input) heard.push(input); });
  for (const each of doings) each(recorder);
  return heard;
}

const RECORDINGS: [string, Action, Doing[], string][] = [
  ["a key", "undo", [key("k", { ...NONE, mod: true })], "Mod+K"],
  ["a key for a Passage", "selectCard", [key("Enter", shift)], "Shift+Enter@card"],
  ["Escape", "undo", [key("Escape", shift)], "Shift+Escape"],
  ["Space", "undo", [key(" ")], "Space"],
  ["a click", "undo", [press(card, { button: 1 }), lift()], "MiddleClick@card"],
  ["a drag", "moveView", [press(background, { button: 2, held: shift }), move(40), move(80), lift(80)], "Shift+RightDrag@background"],
  ["a drag with Space", "moveCards", [({ keyDown }) => { keyDown(" ", NONE); }, press(card), move(40), lift(40), ({ keyUp }) => keyUp(" ", NONE)], "Space+Drag@card"],
  ["scrolling with Space", "scrollView", [({ keyDown }) => { keyDown(" ", NONE); }, scroll(0, 50), ({ keyUp }) => keyUp(" ", NONE)], "Space+Scroll"],
  ["a tap", "undo", [press(background, touch), lift()], "Tap@background"],
  ["a long press", "undo", [press(background, touch), wait(500), move(40), lift(40)], "LongPress@background"],
  ["a long press and drag", "addSelectBox", [press(card, touch), wait(500), move(40), lift(40)], "LongPressDrag@card"],
  ["a drag with a finger", "moveView", [press(card, touch), move(40), lift(40)], "TouchDrag@card"],
  ["a pinch", "pinchView", [press(card, touch), press(card, { ...touch, id: 2, x: 90 }), move(140, 2), lift(140, 2), lift()], "Pinch"],
  ["a pinch on a trackpad", "pinchView", [scroll(0, 5, { ...NONE, mod: true })], "Pinch"],
];

describe("records what the editor then recognizes:", () => {
  it.each(RECORDINGS)("%s", (_name, action, doings, input) => {
    expect(record(action, ...doings)).toEqual([input]);
    expect(refusal(action, input)).toBeUndefined();
    expect(isInput(input)).toBe(true);

    const done: Action[] = [];
    const editor = createInput(combine({ [action]: [input as Input] }), (each) => { if (done.at(-1) !== each) done.push(each); });
    for (const each of doings) each(editor);
    expect(done).toEqual([action]);
  });
});

it("hears a double-click after its first click", () => {
  expect(record("undo", press(card), lift(), press(card), lift())).toEqual(["Click@card", "DoubleClick@card"]);
  expect(record("undo", press(card, touch), lift(), press(card, touch), lift())).toEqual(["Tap@card", "DoubleTap@card"]);
});

it("hears nothing until there's more than keys that are held", () => {
  expect(record("undo", key("Shift", shift), key("Control", { ...NONE, mod: true }), key("Meta", { ...NONE, mod: true }))).toEqual([]);
});

it("takes one turn of the wheel as one input", () => {
  const heard: string[] = [];
  const recorder = createRecorder("scrollZoom", (input) => heard.push(input));
  for (const each of [scroll(0, 50), scroll(0, 50), scroll(9, 2), wait(100), scroll(0, 50), wait(400), scroll(9, 2), scroll(9, 2)]) each(recorder);
  expect(heard).toEqual(["Scroll", "ScrollSideways"]);
});

it("hears what the action can't have too, to say why", () => {
  expect(record("moveView", key("k"))).toEqual(["K"]);
  expect(record("undo", key("F5"))).toEqual(["F5"]);
  expect(record("undo", press(card), move(40), lift(40))).toEqual(["Drag@card"]);
});

it("does something else from the moment it's told to", () => {
  const done: Action[] = [];
  const editor = createInput(DEFAULT_BINDINGS, (action) => done.push(action));
  editor.keyDown("f", NONE);
  editor.rebind(combine({ zoomIn: ["F"] }));
  editor.keyDown("f", NONE);
  expect(done).toEqual(["fitView", "zoomIn"]);
});

it("does only some things over and over while a key is held", () => {
  const overAndOver = (Object.keys(ACTIONS) as Action[]).filter(takesKeys).filter((action) => {
    let times = 0;
    const editor = createInput(combine({ [action]: ["K"] }), () => { times++; });
    // The browser should leave it alone either way.
    for (const again of [false, true, true]) expect(editor.keyDown("k", NONE, card, again)).toBe(true);
    return times === 3;
  });
  expect(overAndOver).toEqual(["undo", "redo", "zoomIn", "zoomOut"]);
});

it("knows which letter was pressed on any keyboard", () => {
  const name = (key: string, code: string, altKey = false) => keyName({ key, code, altKey });
  // Where the letters are elsewhere, it's what they say on the keys that counts.
  expect(name("a", "KeyQ")).toBe("a");
  expect(name(",", "KeyM")).toBe(",");
  // Alt on a Mac.
  expect(name("ƒ", "KeyF", true)).toBe("F");
  expect(name("Dead", "KeyE", true)).toBe("E");
  expect(name("f", "KeyF", true)).toBe("f");
  // Other scripts.
  expect(name("я", "KeyZ")).toBe("Z");
  expect(name("ä", "Quote")).toBe("ä");
  expect(name("Enter", "Enter", true)).toBe("Enter");
});
