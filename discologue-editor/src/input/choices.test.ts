import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, type Action } from "./actions";
import { type Bindings, DEFAULT_BINDINGS, isInput, titled, waysTo } from "./bindings";
import {
  type Choices, STORAGE_KEY, addInput, canChange, clash, clashesWith, combine, keepChoices, lostBy, readChoices, refusal,
  removeInput, resetAction, swapInput, validChoices, whyKept,
} from "./choices";

const actions = Object.keys(ACTIONS) as Action[];

it("accepts every default", () => {
  for (const action of actions) for (const input of DEFAULT_BINDINGS[action]) {
    expect(isInput(input), input).toBe(true);
    expect(refusal(action, input), input).toBeUndefined();
    expect(clashesWith(DEFAULT_BINDINGS, action, input), input).toEqual([]);
  }
  expect(lostBy(DEFAULT_BINDINGS, DEFAULT_BINDINGS)).toEqual([]);
  // Otherwise nothing would protect them.
  const none = Object.fromEntries(actions.map((action) => [action, []])) as unknown as Bindings;
  const lost = lostBy(DEFAULT_BINDINGS, none);
  for (const action of actions) expect(lost.filter((each) => each.action === action).length).toBe("button" in ACTIONS[action] ? 0 : 2);
});

it("knows what the editor can tell apart", () => {
  for (const input of ["K", "Mod+Shift+Z", "Shift+Alt+Click@dot", "Space+Scroll", "Enter@card", "Mod+Tap"]) expect(isInput(input), input).toBe(true);
  for (const input of [
    "k", "5", "F5", "", "@card", "Z@", "Z@card@dot", "Z@nowhere", "Shift+Mod+Z", "Mod+Shift+Alt+Z", "Space+Z", "Z@line", "Scroll@card",
    "Shift+ScrollSideways", "Mod+Pinch", "toString", "Click@toString", 7, null,
  ]) expect(isInput(input), String(input)).toBe(false);
});

describe("what an action can't have", () => {
  it("is another kind of input", () => {
    expect(refusal("moveView", "K")).toBe("This takes a drag, and that was “K”.");
    expect(refusal("undo", "Shift+Drag@card")).toBe("This takes a key, click or tap, and that was “Shift+drag”.");
    expect(refusal("scrollZoom", "Pinch")).toMatch("This takes scrolling");
    expect(refusal("pinchView", "Scroll")).toMatch("This takes a pinch");
    expect(refusal("undo", "Mod+K")).toBeUndefined();
    expect(refusal("moveView", "Alt+TouchDrag@line")).toBeUndefined();
  });

  it("is something the browser keeps, or that's needed for text", () => {
    expect(refusal("undo", "Mod+W")).toBe("The browser or the computer keeps “Ctrl+W” for itself.");
    expect(refusal("undo", "Mod+W", true)).toMatch("Cmd+W");
    expect(refusal("focusCard", "Mod+Tab@card")).toMatch("for itself");
    expect(refusal("undo", "Mod+C")).toBe("“Ctrl+C” is needed for editing text.");
    expect(refusal("copyPassages", "Mod+C")).toBeUndefined();
    expect(refusal("copyPassages", "Mod+X")).toBe("“Ctrl+X” is needed for editing text.");
    expect(refusal("cutPassages", "Mod+X")).toBeUndefined();
    expect(refusal("cutPassages", "Mod+C")).toBe("“Ctrl+C” is needed for editing text.");
    expect(refusal("deleteSelected", "Mod+Backspace")).toMatch("editing text");
    expect(refusal("undo", "Mod+Shift+ArrowLeft")).toMatch("“Ctrl+Shift+Left arrow”");
    expect(refusal("undo", "Mod+Alt+C")).toBeUndefined();
  });

  it("is a key or combination that the editor doesn't know", () => {
    for (const key of ["5", "F5", "Ä", "toString"]) expect(refusal("undo", key)).toMatch("That key can’t be used");
    expect(refusal("undo", "Mod+Shift+Alt+K")).toMatch("more than can be held");
    expect(refusal("moveView", "Shift+Space+Drag")).toMatch("more than can be held");
  });

  it("is a click or gesture for what's only done while something is dragged", () => {
    expect(refusal("cancel", "RightClick")).toMatch("This takes a key");
    expect(refusal("cancel", "DoubleTap@background")).toMatch("This takes a key");
    expect(refusal("cancel", "K")).toBeUndefined();
    expect(canChange("cancel", "touch")).toBe(false);
    expect(canChange("cancel", "mouse")).toBe(true);
  });

  it("is something in the wrong place", () => {
    expect(refusal("selectCard", "RightClick@background")).toBe("This only works on a Passage.");
    expect(refusal("drawLink", "RightDrag@card")).toBe("This only works on a link dot.");
    expect(refusal("selectCard", "K@card")).toBeUndefined();
    expect(refusal("createHere", "K")).toMatch("mouse or a finger");
    expect(refusal("selectLine", "Escape")).toMatch("mouse or a finger");
  });
});

describe("clashes", () => {
  it("are between inputs that happen at the same time and place", () => {
    expect(clash("Mod+Z", "Mod+Z")).toBe(true);
    expect(clash("Drag", "Drag@card")).toBe(true);
    expect(clash("Drag@card", "Drag")).toBe(true);
    expect(clash("LongPress@background", "LongPressDrag@background")).toBe(true);
    expect(clash("Drag@background", "Drag@card")).toBe(false);
    expect(clash("Mod+Z", "Mod+Shift+Z")).toBe(false);
    expect(clash("Click@card", "DoubleClick@card")).toBe(false);
  });

  it("are pointed out, but not with the action itself", () => {
    expect(clashesWith(DEFAULT_BINDINGS, "addPassage", "Mod+Y")).toEqual([{ action: "redo", input: "Mod+Y" }]);
    expect(clashesWith(DEFAULT_BINDINGS, "redo", "Mod+Y")).toEqual([]);
    expect(clashesWith(DEFAULT_BINDINGS, "moveView", "Drag").map(({ action }) => action)).toEqual(["selectBox", "moveCards", "drawLink"]);
  });
});

describe("changing inputs", () => {
  it("adds, replaces and removes them, and keeps only what's different", () => {
    let choices = addInput({}, "fitView", "Mod+K");
    expect(choices).toEqual({ fitView: ["F", "Mod+K"] });
    choices = addInput(choices, "fitView", "G", "F");
    expect(choices).toEqual({ fitView: ["G", "Mod+K"] });
    choices = removeInput(addInput(choices, "fitView", "F", "G"), "fitView", "Mod+K");
    expect(choices).toEqual({});
    expect(removeInput({}, "fitView", "F")).toEqual({ fitView: [] });
  });

  it("takes an input from the action that had it, which gets it back once it's free", () => {
    const taken = addInput({}, "addPassage", "Mod+Y");
    // Redo wasn't changed by the person, so it still gets new defaults.
    expect(taken).toEqual({ addPassage: ["Mod+Y"] });
    expect(combine(taken).redo).toEqual(["Mod+Shift+Z"]);
    expect(combine(resetAction(taken, "addPassage", "mouse")).redo).toEqual(DEFAULT_BINDINGS.redo);

    const twice = addInput(addInput({}, "zoomIn", "K"), "zoomOut", "K");
    expect(twice).toEqual({ zoomOut: ["K"] });
    expect(combine(addInput({ autoLayout: ["K", "L"] }, "zoomIn", "K"))).toMatchObject({ autoLayout: ["L"], zoomIn: ["K"] });
  });

  it("lets one for anywhere replace the action's own for one place", () => {
    const bindings = combine(addInput({}, "moveView", "TouchDrag"));
    expect(bindings.moveView).toEqual(["RightDrag", "MiddleDrag", "Space+Drag", "TouchDrag"]);
    expect(bindings.moveCards).toEqual(["Drag@card"]);
  });

  it("puts one action or all back, except for what another was given", () => {
    const choices = addInput(removeInput({}, "redo", "Mod+Shift+Z"), "undo", "Mod+Y", "Mod+Z");
    expect(combine(choices)).toMatchObject({ undo: ["Mod+Y"], redo: [] });
    expect(combine(resetAction(choices, "redo", "mouse"))).toMatchObject({ undo: ["Mod+Y"], redo: ["Mod+Shift+Z"] });
    expect(combine(resetAction(choices, "undo", "mouse"))).toMatchObject({ undo: ["Mod+Z"], redo: [] });
    expect(combine({})).toEqual(DEFAULT_BINDINGS);
  });

  it("puts an action back on one device, and leaves the other alone", () => {
    const choices = addInput(addInput({}, "fitView", "K", "F"), "fitView", "LongPress@dot");
    expect(resetAction(choices, "fitView", "mouse")).toEqual({ fitView: ["LongPress@dot", "F"] });
    expect(resetAction(choices, "fitView", "touch")).toEqual({ fitView: ["K"] });
    expect(resetAction(resetAction(choices, "fitView", "touch"), "fitView", "mouse")).toEqual({});
  });

  it("swaps an input with the one another action has", () => {
    const swapped = swapInput({}, "focusCard", "Click@card", "DoubleClick@card")!;
    expect(swapped.other).toBe("selectCard");
    expect(combine(swapped.choices)).toMatchObject({
      focusCard: expect.arrayContaining(["Click@card"]), selectCard: expect.arrayContaining(["DoubleClick@card"]),
    });
    expect(whyKept(DEFAULT_BINDINGS, combine(swapped.choices))).toBeUndefined();
    // Nothing else has it, several have it, or the other one can't use what it would get.
    expect(swapInput({}, "undo", "K", "Mod+Z")).toBeUndefined();
    expect(swapInput({}, "moveView", "Drag", "RightDrag")).toBeUndefined();
    expect(swapInput({}, "undo", "DoubleClick@background", "Mod+Z")).toBeUndefined();
  });
});

describe("the last input", () => {
  const after = (choices: Choices) => whyKept(DEFAULT_BINDINGS, combine(choices));

  it("stays, separately for touch and for mouse and keyboard", () => {
    expect(after(removeInput({}, "focusCard", "DoubleClick@card"))).toBe("“Zoom to a Passage” has no button, so it needs a way to do it with a mouse or keyboard.");
    expect(after(removeInput({}, "focusCard", "DoubleTap@card"))).toMatch("on a touch screen");
    expect(after(addInput({}, "focusCard", "MiddleClick@card", "DoubleTap@card"))).toMatch("on a touch screen");
    // Fingers can't hold Shift.
    expect(after(addInput({}, "focusCard", "Shift+DoubleTap@card", "DoubleTap@card"))).toMatch("on a touch screen");
    expect(after(addInput({}, "focusCard", "K@card", "DoubleClick@card"))).toBeUndefined();
    expect(after({ fitView: [], undo: [] })).toBeUndefined();
  });

  it("can't be taken by another action either", () => {
    expect(after(addInput({}, "clearSelection", "DoubleClick"))).toMatch("“Zoom to a Passage”");
  });

  it("may go when another action covers for it, which then keeps its own", () => {
    expect(after(removeInput({}, "cancel", "Escape"))).toMatch("mouse or keyboard");
    expect(after(removeInput({}, "pickCards", "LongPress@card"))).toMatch("“Start picking several Passages”");
    expect(after(removeInput({}, "pinchView", "Pinch"))).toMatch("on a touch screen");
    const extra = combine(addInput({}, "pickCards", "K@card"));
    expect(whyKept(extra, DEFAULT_BINDINGS)).toBeUndefined();
    const tapped = combine(addInput({}, "toggleCard", "DoubleTap@background"));
    expect(whyKept(tapped, DEFAULT_BINDINGS)).toBeUndefined();
  });

  it("doesn't stop other changes when it was gone already", () => {
    const before = combine({}, { ...DEFAULT_BINDINGS, focusCard: [] });
    expect(whyKept(before, { ...before, fitView: [] })).toBeUndefined();
  });
});

describe("with other defaults than when they were chosen", () => {
  const choices: Choices = { fitView: ["Mod+K"], autoLayout: [] };

  it("follows new and changed defaults of what wasn't changed", () => {
    const defaults: Bindings = { ...DEFAULT_BINDINGS, fitView: ["G"], autoLayout: ["L"], zoomIn: ["I"], undo: ["U"] };
    expect(combine(choices, defaults)).toEqual({ ...defaults, ...choices });
  });

  it("lets what someone chose win from a new default", () => {
    const defaults: Bindings = { ...DEFAULT_BINDINGS, zoomIn: ["Mod+K", "I"], focusCard: ["Mod+K@card", "DoubleClick@card"] };
    expect(combine(choices, defaults)).toMatchObject({ fitView: ["Mod+K"], zoomIn: ["I"], focusCard: ["DoubleClick@card"] });
  });
});

describe("what was stored", () => {
  it("loses only what isn't valid anymore", () => {
    expect(validChoices({ fitView: ["Mod+K", "F13", 5, "Drag", "Mod+W"], gone: ["K"], undo: "Mod+U", autoLayout: [], zoomIn: ["Bogus"] }))
      .toEqual({ fitView: ["Mod+K"] });
    expect(validChoices({ fitView: [] })).toEqual({ fitView: [] });
    expect(validChoices({ zoomIn: ["K"], zoomOut: ["K", "J", "J"] })).toEqual({ zoomIn: ["K"], zoomOut: ["J"] });
    for (const stored of [null, 5, "undo", [["K"]], { toString: ["K"], undo: null }]) expect(validChoices(stored)).toEqual({});
  });

  it("can't take away the last way to do something", () => {
    expect(validChoices({ focusCard: [], fitView: ["G"] })).toEqual({ fitView: ["G"] });
    expect(validChoices({ focusCard: ["K@card"] })).toEqual({});
    expect(validChoices({ pinchView: [], undo: [] })).toEqual({ undo: [] });
    // By having what another action needs.
    expect(validChoices({ zoomIn: ["DoubleClick@card"] })).toEqual({});
    expect(validChoices({ zoomIn: ["K", "DoubleClick"], zoomOut: ["J"] })).toEqual({ zoomIn: ["K"], zoomOut: ["J"] });
  });

  describe("in the browser", () => {
    const kept = new Map<string, string>();
    beforeEach(() => {
      kept.clear();
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("comes back, and is only there when something was changed", () => {
      expect(readChoices()).toEqual({});
      expect(keepChoices({ fitView: ["G"] })).toBe(true);
      expect(readChoices()).toEqual({ fitView: ["G"] });
      keepChoices({});
      expect(kept.size).toBe(0);
      kept.set(STORAGE_KEY, "{oops");
      expect(readChoices()).toEqual({});
    });

    it("can be missing", () => {
      const refuse = () => { throw new Error("Storage is turned off."); };
      vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
      expect(readChoices()).toEqual({});
      expect(keepChoices({ fitView: ["G"] })).toBe(false);
    });
  });
});

it("says in hints what was chosen", () => {
  expect(waysTo(DEFAULT_BINDINGS, "moveView")).toBe("right-drag or Space+drag");
  expect(waysTo({ ...DEFAULT_BINDINGS, moveView: ["MiddleDrag", "TouchDrag"] }, "moveView")).toBe("middle-drag");
  expect(titled(combine({ undo: ["Mod+U"] }), "Undo", "undo", true)).toBe("Undo (Cmd+U)");
  expect(titled(DEFAULT_BINDINGS, "Zoom in", "zoomIn")).toBe("Zoom in");
});
