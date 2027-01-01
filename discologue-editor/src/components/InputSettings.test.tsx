// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACTIONS } from "~/input/actions";
import type { Choices } from "~/input/choices";
import { InputSettings } from "./InputSettings";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const [choices, setChoices] = createSignal<Choices>({});
const [open, setOpen] = createSignal(false);
let keeps: boolean;
let stop: () => void;

const dialog = () => document.querySelector("[role=dialog]")!;
const button = (name: string) =>
  [...dialog().querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name)!;
const press = async (name: string) => {
  button(name).click();
  flush();
  // Focus goes where it belongs in the next frame.
  await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
};
const type = (key: string, options: KeyboardEventInit = {}) => {
  for (const kind of ["keydown", "keyup"]) {
    document.activeElement!.dispatchEvent(new KeyboardEvent(kind, { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, ...options }));
    flush();
  }
};
const heard = () => dialog().querySelector("#recorder-result")?.textContent;
const pad = () => dialog().querySelector("[role=application]")!;
/** What someone does with a mouse or finger in the picture. */
const point = (on: Element, name: string, x = 0, options = {}) => {
  on.dispatchEvent(Object.assign(new Event(name, { bubbles: true, cancelable: true }),
    { pointerId: 1, pointerType: "mouse", button: 0, clientX: x, clientY: 0, ...options }));
  flush();
};
const click = (on: Element, options = {}) => {
  point(on, "pointerdown", 0, options);
  point(on, "pointerup", 0, options);
};
const status = () => [...dialog().querySelectorAll("[role=status]")].at(-1)?.textContent;
const useIt = () => dialog().querySelector<HTMLButtonElement>("[aria-describedby=recorder-result]")!;
const focused = () => document.activeElement?.textContent;

beforeEach(() => {
  setChoices({});
  keeps = true;
  setOpen(true);
  stop = render(() => (
    <InputSettings open={open()} choices={choices()} onChange={(next) => { setChoices(next); return keeps; }} onClose={() => setOpen(false)} />
  ), document.body);
  flush();
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

it("lists every action, also those without an input", () => {
  const rows = [...dialog().querySelectorAll('[data-row^="mouse-"]')].map((row) => row.querySelector("span")?.textContent);
  expect(rows).toEqual(Object.values(ACTIONS).map(({ label }) => label));
});

it("records a key, points out what it does already, and uses it when the person says so", async () => {
  await press("Add a way to do Zoom in");
  type("5", { code: "Digit5" });
  expect(heard()).toContain("That key can’t be used");
  type("y", { ctrlKey: true });
  expect(heard()).toContain("This does “Redo” now.");
  expect(choices()).toEqual({});
  await press("Use it here instead");
  expect(choices()).toEqual({ zoomIn: ["Mod+Y"] });
  expect(dialog().querySelector('[data-row="mouse-redo"]')?.textContent).not.toContain("Ctrl+Y");
});

it("lets people with only a keyboard out, also where Escape can be recorded", async () => {
  await press("Add a way to do Undo");
  type("Tab");
  expect(heard()).toContain("Tab");
  expect(focused()).toBe("Use it");
  dialog().querySelector<HTMLElement>("[role=application]")!.focus();
  type("Escape");
  expect(heard()).toContain("Cancel what's being dragged");
  expect(focused()).toBe("Cancel");
  type("Escape");
  expect(heard()).toBeUndefined();

  // These take no keys, so Escape is just the way out.
  await press("Add a way to do Move Nodes, or put one into another");
  type("Escape");
  expect(heard()).toBeUndefined();
  expect(open()).toBe(true);
  expect(choices()).toEqual({});
});

it("doesn't let the last input go, and says why", async () => {
  await press("Remove Escape from Cancel what's being dragged");
  expect(choices()).toEqual({});
  expect(status()).toContain("has no button");
  // Only one action has it, and it's the last way to do that.
  await press("Add a way to do Undo");
  type("Escape");
  expect(useIt().disabled).toBe(true);
});

it("records what's done with a mouse, only there or anywhere", async () => {
  await press("Add a way to do Fit everything in view");
  const node = pad().querySelector("[data-node-id]")!;
  expect(useIt().disabled).toBe(true);
  click(node, { button: 1 });
  expect(heard()).toContain("middle-click on a Node");
  const [there, anywhere] = dialog().querySelectorAll<HTMLInputElement>("[type=radio]");
  expect(there!.checked).toBe(true);
  anywhere!.click();
  flush();
  expect(heard()).toContain("middle-click anywhere");
  await press("Use it");
  expect(choices()).toEqual({ fitView: ["F", "MiddleClick"] });

  await press("Add a way to do Fit everything in view");
  click(pad().querySelector("[data-node-id]")!, { button: 2 });
  await press("Use it");
  expect(choices().fitView).toContain("RightClick@card");

  // This always needs a Node.
  await press("Add a way to do Zoom to a Node");
  click(pad().querySelector("[data-node-id]")!, { button: 1, clientX: 90 });
  expect(heard()).toContain("middle-click");
  expect(dialog().querySelector("[type=radio]")).toBeNull();
});

it("keeps what was recorded when someone scrolls on, or holds the key", async () => {
  await press("Add a way to do Undo");
  type("u");
  point(pad(), "wheel", 0, { deltaX: 0, deltaY: 50, deltaMode: 0 });
  expect(heard()).toBe("U");
  expect(focused()).toBe("Use it");
  const again = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(again);
  expect(again.defaultPrevented).toBe(true);
});

it("says that Tab then no longer goes to the next button", async () => {
  await press("Add a way to do Undo");
  type("Tab");
  expect(heard()).toContain("no longer moves to the next button");
  expect(useIt().disabled).toBe(false);
});

it("offers to swap with the action that has it", async () => {
  await press("Change F for Fit everything in view");
  type("y", { ctrlKey: true });
  expect(heard()).toContain("“F” will do that");
  await press("Swap them");
  expect(choices()).toEqual({ fitView: ["Mod+Y"], redo: ["Mod+Shift+Z", "F"] });
  expect(status()).toBe("“Ctrl+Y” now does “Fit everything in view”. “F” now does “Redo”.");
});

it("resets one action on one device, or everything, which can be undone", async () => {
  const own: Choices = { fitView: ["G", "Tap@dot"], undo: ["U"] };
  setChoices(own);
  flush();
  const mouseRow = dialog().querySelector('[data-row="mouse-fitView"]')!;
  mouseRow.querySelector<HTMLElement>("[aria-label^=Reset]")!.click();
  flush();
  expect(choices().fitView?.toSorted()).toEqual(["F", "Tap@dot"]);
  expect(choices().undo).toEqual(["U"]);
  const before = choices();
  await press("Reset all");
  expect(choices()).toEqual({});
  await press("Undo");
  expect(choices()).toEqual(before);
});

it("says when the browser doesn't keep what was chosen", async () => {
  await press("Remove F from Fit everything in view");
  expect(status()).not.toContain("doesn’t keep");
  keeps = false;
  await press("Reset all");
  expect(status()).toContain("doesn’t keep settings");
});

it("starts with what the person has: a touch screen, or a mouse and keyboard", () => {
  const first = () => dialog().querySelector("h3")?.textContent;
  expect(first()).toBe("With a mouse and keyboard");
  setOpen(false);
  flush();
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(pointer: coarse)" }) as MediaQueryList);
  setOpen(true);
  flush();
  expect(first()).toBe("On a touch screen");
});
