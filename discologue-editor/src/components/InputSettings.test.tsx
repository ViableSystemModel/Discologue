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
const focused = () => document.activeElement?.textContent;

beforeEach(() => {
  setChoices({});
  setOpen(true);
  stop = render(() => (
    <InputSettings open={open()} choices={choices()} onChange={(next) => { setChoices(next); return true; }} onClose={() => setOpen(false)} />
  ), document.body);
  flush();
});
afterEach(() => stop());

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
  await press("Add a way to do Move Passages");
  type("Escape");
  expect(heard()).toBeUndefined();
  expect(open()).toBe(true);
  expect(choices()).toEqual({});
});

it("doesn't let the last input go, and says why", async () => {
  await press("Remove Escape from Cancel what's being dragged");
  expect(choices()).toEqual({});
  expect([...dialog().querySelectorAll("[role=status]")].at(-1)?.textContent).toContain("has no button");
});
