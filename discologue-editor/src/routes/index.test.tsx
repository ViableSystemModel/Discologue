// @vitest-environment happy-dom
import { createRouter } from "@solidjs/router";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationGraph, PassageNode, ResponseOption } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import Editor from "./index";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));
vi.mock("~/components/AuthControls", () => ({ AuthControls: () => null }));
vi.mock("~/backend/server", () => ({ server: {} }));
vi.mock("~/lib/account", () => ({
  useAccount: () => ({ account: () => ({ status: "signed-in", token: "x" }), profile: () => ({}), freshToken: async () => "x" }),
  loginUrl: () => "/login",
}));
let graph: ConversationGraph;
vi.mock("~/backend/conversation", () => ({
  openConversation: (_of: unknown, on: { changed: (opened: unknown) => void }) => {
    const access = { tag: "Write" };
    const tell = () => on.changed({
      phase: "open", graph, canEdit: true, saving: "saved", canUndo: false, canRedo: false,
      info: { conversationId: 1n, gameId: 1n, teamId: 1n, name: "Harbor", access, gameAccess: access },
    });
    queueMicrotask(tell);
    return {
      change: (make: (graph: ConversationGraph) => Partial<ConversationGraph>) => { graph = { ...graph, ...make(graph) }; tell(); },
      undo() {}, redo() {}, setProfile() {}, setPlace() {}, flush() {}, close() {},
    };
  },
}));

let stop = () => {};
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const button = (name: string) => [...document.querySelectorAll("button")].find((each) =>
  (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name)!;
const press = (name: string) => {
  button(name).click();
  flush();
};
const key = (name: string, { on = document.body as Element, repeat = false } = {}) => {
  const e = new KeyboardEvent("keydown", { key: name, code: `Key${name.toUpperCase()}`, repeat, bubbles: true, cancelable: true });
  on.dispatchEvent(e);
  flush();
  return e;
};
const release = (name: string, on: Element = document.body) => {
  on.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true }));
  flush();
};
const load = async () => {
  stop();
  const Router = createRouter({ routes: [{ path: "/", component: Editor }] });
  stop = render(() => <Router>{(props) => <>{props.children}</>}</Router>, document.body);
  await vi.waitFor(() => {
    flush();
    // Its name, once it's open.
    expect([...document.querySelectorAll("input")].map(({ value }) => value)).toContain("Harbor");
  });
};
const passages = () => graph.nodes.length;
const passage = (id: string, x: number, options: ResponseOption[] = []): PassageNode =>
  ({ id, title: id, voiceId: null, text: "", position: { x, y: 0 }, options });
const nothing = { mutations: [], signals: [] };

beforeEach(() => {
  graph = { ...EMPTY_GRAPH, title: "Harbor" };
  localStorage.clear();
  history.replaceState(null, "", "/?conversationId=1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  stop();
  stop = () => {};
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("does what someone chose at once and after a reload, once for every time they press it", async () => {
  await load();
  press("Keys, clicks and gestures");
  press("Add a way to do Add a Passage");
  key("j", { on: find("[role=application]") });
  release("j", document.activeElement!);
  press("Use it");
  press("Close keys, clicks and gestures");

  const before = passages();
  key("j");
  key("j", { repeat: true });
  expect(passages()).toBe(before + 1);
  release("j");

  await load();
  key("j");
  expect(passages()).toBe(before + 2);
});

it("loads and works where the browser's storage is blocked", async () => {
  vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => { throw new Error("Access is denied."); });
  await load();
  const before = passages();
  press("Theme: system. Activate to switch theme.");
  press("Theme: light. Activate to switch theme.");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  press("Keys, clicks and gestures");
  press("Remove F from Fit everything in view");
  expect(find("[role=dialog]").textContent).toContain("doesn’t keep settings");
  expect(passages()).toBe(before);
});

it("leaves the arrows to the tabs of the side panel", async () => {
  localStorage.setItem("discologue-input", JSON.stringify({ addPassage: ["ArrowRight"] }));
  await load();
  const before = passages();
  key("ArrowRight", { on: find("[role=tablist] [role=tab]") });
  expect(passages()).toBe(before);
  key("ArrowRight");
  expect(passages()).toBe(before + 1);
});

it("links the outcome whose dot was pulled", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  const check = { id: "c", name: "try", skillId: null, difficulty: 1, success: nothing, failure: nothing, failureTargetId: null };
  graph = {
    ...graph, startNodeId: "a",
    nodes: [passage("a", 0, [{ id: "o", text: "Go", targetId: null, ...nothing, check }]), passage("b", 600), passage("c", 1200)],
  };
  await load();
  const pull = (dot: string, x: number) => {
    const send = (type: string, clientX: number) => find(dot).dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: "mouse", button: 0, clientX, clientY: 160 }));
    send("pointerdown", 290);
    send("pointermove", x);
    send("pointerup", x);
    flush();
  };
  const leads = () => { const [option] = graph.nodes[0].options; return [option.targetId, option.check!.failureTargetId]; };
  // The view begins at 56 pixels from the left, at 56%.
  pull("[data-dot][data-failure]", 56 + 0.56 * 700);
  expect(leads()).toEqual([null, "b"]);
  pull("[data-dot]:not([data-failure])", 56 + 0.56 * 1300);
  expect(leads()).toEqual(["c", "b"]);
  pull("[data-dot][data-failure]", 56 + 0.56 * 100);
  expect(leads()).toEqual(["c", "a"]);
});
