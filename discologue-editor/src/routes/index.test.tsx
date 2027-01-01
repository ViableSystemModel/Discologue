// @vitest-environment happy-dom
import { createRouter } from "@solidjs/router";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConversationGraph, type GraphNode, type NodeOf, START_ID } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { check, effect, itemsOf, option, options, passage, sequence } from "~/domain/testing";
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
/** Shows the graph as it is now, as when someone else changed it. */
let tell = () => {};
/** Whether something isn't saved yet, and what comes of waiting for it. */
let unsaved: Promise<"saved" | "refused" | "unsaved"> | undefined;
vi.mock("~/backend/conversation", () => ({
  openConversation: ({ conversationId }: { conversationId: bigint }, on: { changed: (opened: unknown) => void }) => {
    const access = { tag: "Write" };
    tell = () => on.changed({
      phase: "open", graph, canEdit: true, saving: "saved", canUndo: false, canRedo: false, unsaved: !!unsaved,
      info: { conversationId, gameId: 1n, teamId: 1n, name: "Harbor", access, gameAccess: access },
    });
    queueMicrotask(tell);
    return {
      change: (make: (graph: ConversationGraph) => Partial<ConversationGraph>) => { graph = { ...graph, ...make(graph) }; tell(); },
      undo() {}, redo() {}, setProfile() {}, setPlace() {}, flush() {}, close() {}, settle: async () => unsaved ?? "saved",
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
const appears = (name: string) => vi.waitFor(() => {
  flush();
  expect(button(name)).toBeDefined();
});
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
const drag = (on: string, from: number, to: number) => {
  const send = (type: string, clientX: number) => find(on).dispatchEvent(
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: "mouse", button: 0, clientX, clientY: 160 }));
  send("pointerdown", from);
  send("pointermove", to);
  send("pointerup", to);
  flush();
};
const click = (on: string) => drag(on, 80, 80);
const count = () => graph.nodes.length;
/** Where each Node is on the canvas, from left to right. */
const at = (x: number) => ({ position: { x, y: 0 } });
const inRow = (...nodes: GraphNode[]) => nodes.map((node, index) => ({ ...node, ...at(index * 600) }));
/** Of the page, for where a Node of `inRow` is. The view begins at 56 pixels from the left, at 56%. */
const over = (index: number) => 56 + 0.56 * (index * 600 + 100);
const node = <K extends GraphNode["kind"]>(id: string, _kind?: K) => graph.nodes.find((each) => each.id === id) as NodeOf<K>;
/** Something in the menu of what can be added. */
const pick = (label: string) => {
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((each) => each.textContent!.startsWith(label))!.click();
  flush();
};
const withCtrl = (name: string) => {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, code: `Key${name.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true }));
  flush();
};
/** What the panels say. */
const panel = () => find("[role=tabpanel]").textContent!;

beforeEach(() => {
  graph = { ...EMPTY_GRAPH, title: "Harbor" };
  localStorage.clear();
  unsaved = undefined;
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
  press("Add a way to do Add a Node");
  key("j", { on: find("[role=application]") });
  release("j", document.activeElement!);
  press("Use it");
  press("Close keys, clicks and gestures");

  key("j");
  key("j", { repeat: true });
  pick("Passage");
  expect(count()).toBe(1);
  release("j");

  await load();
  key("j");
  pick("Options");
  expect(graph.nodes.map(({ kind }) => kind)).toEqual(["passage", "options"]);
  // The first one is where it starts.
  expect(graph.start).toBe(graph.nodes[0].id);
});

it("loads and works where the browser's storage is blocked", async () => {
  vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => { throw new Error("Access is denied."); });
  await load();
  press("Theme: system. Activate to switch theme.");
  press("Theme: light. Activate to switch theme.");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  press("Keys, clicks and gestures");
  press("Remove F from Fit everything in view");
  expect(find("[role=dialog]").textContent).toContain("doesn’t keep settings");
});

it("leaves the arrows to the tabs of the side panel", async () => {
  localStorage.setItem("discologue-input", JSON.stringify({ addNode: ["ArrowRight"] }));
  await load();
  const isAdding = () => document.querySelector("[role=menu]") !== null;
  key("ArrowRight", { on: find("[role=tablist] [role=tab]") });
  expect(isAdding()).toBe(false);
  key("ArrowRight");
  expect(isAdding()).toBe(true);
  key("Escape");
  expect([isAdding(), count()]).toEqual([false, 0]);
});

describe("on the canvas", () => {
  beforeEach(() => { vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200); });
  const pull = (id: string, dot: string, x: number) => drag(`[data-node-id="${id}"] [data-dot="${dot}"]`, 290, x);

  it("links the outlet whose dot was pulled, and the start", async () => {
    graph = { ...graph, start: "k", nodes: inRow(check("k"), passage("b"), passage("c")) };
    await load();
    pull("k", "failure", over(1));
    expect(node("k", "check")).toMatchObject({ success: null, failure: "b" });
    pull("k", "success", over(2));
    expect(node("k", "check")).toMatchObject({ success: "c", failure: "b" });
    pull("k", "failure", over(0));
    expect(node("k", "check")).toMatchObject({ success: "c", failure: "k" });
    pull(START_ID, "next", over(1));
    expect(graph.start).toBe("b");
    press("Detach link: Success");
    expect(node("k", "check")).toMatchObject({ success: null, failure: "k" });
  });

  it("adds what comes next where a link is let go of, in between what it led to", async () => {
    graph = { ...graph, start: "a", voices: [reasoning], nodes: inRow(passage("a", "b", { voiceId: "v" }), passage("b")) };
    await load();
    pull("a", "next", over(1) - 0.56 * 180);
    pick("Check");
    const { next } = node("a", "passage");
    expect(node(next!, "check")).toMatchObject({ success: "b", failure: "b" });
    expect(find("[role=tablist]").textContent).toContain("Check");
    withCtrl("z");
  });

  it("stacks what follows each other, takes it apart, and cuts it in two", async () => {
    graph = { ...graph, start: "a", nodes: inRow(passage("a", "b"), effect("b", "c"), passage("c", "o"), options("o", option("1", "a"))) };
    await load();
    click("[data-node-id=b]");
    key("s");
    const [stack] = graph.nodes.filter(({ kind }) => kind === "stack");
    expect(itemsOf(stack)).toEqual(["a", "b", "c"]);
    expect([graph.start, node("o", "options").options[0].next]).toEqual([stack.id, stack.id]);
    press("Cut above Effect 2");
    expect(graph.nodes.map((each) => itemsOf(each) ?? each.id)).toEqual(expect.arrayContaining(["a", ["b", "c"], "o"]));
    click(`[data-node-id="${graph.nodes.find(({ kind }) => kind === "stack")!.id}"]`);
    press("Take the Stack apart");
    expect(graph.nodes.map(({ kind }) => kind).sort()).toEqual(["effect", "options", "passage", "passage"]);
    press("State");
    click("[data-node-id=o]");
    key("s");
    expect(document.body.textContent).toContain("Only Passages and Effects that lead straight to each other can be stacked.");
  });

  it("has a link go through portals, and turns them back into one", async () => {
    graph = { ...graph, start: "a", nodes: inRow(passage("a", "b"), passage("b")) };
    await load();
    click("[data-node-id=a]");
    key("p");
    expect(graph.nodes.map(({ kind }) => kind).sort()).toEqual(["exit", "passage", "passage", "portal"]);
    press("Turn it back into a link");
    expect([count(), node("a", "passage").next]).toEqual([2, "b"]);
  });

  it("moves the start, and keeps it when everything is deleted", async () => {
    graph = { ...graph, start: "a", startPosition: { x: -400, y: 0 }, nodes: inRow(passage("a"), passage("b")) };
    await load();
    drag(`[data-node-id=${START_ID}]`, 10, 66);
    expect(graph.startPosition).toEqual({ x: -300, y: 0 });
    key("Delete");
    expect(document.body.textContent).toContain("The start of a Conversation can’t be deleted.");
    click("[data-node-id=a]");
    key("Delete");
    expect([graph.start, graph.nodes.map(({ id }) => id)]).toEqual([null, ["b"]]);
  });
});

const choose = (label: string, value: string) => {
  const select = find(`select[aria-label="${label}"]`) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
};
const write = (label: string, text: string) => {
  const field = find(`[aria-label="${label}"]`) as HTMLTextAreaElement;
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};
const reasoning = { id: "v", name: "Reasoning", identifier: "reasoning", color: "#5cb0d6" };

it("picks where things lead in the panel, also for the start", async () => {
  graph = { ...graph, nodes: inRow(passage("a"), options("o", option("1"), option("2"))) };
  await load();
  // It's open from the beginning.
  choose("Start", "a");
  expect(graph.start).toBe("a");
  click("[data-node-id=a]");
  choose("Next", "o");
  expect(node("a", "passage").next).toBe("o");
  choose("Next", "");
  expect(node("a", "passage").next).toBe(null);
  click("[data-node-id=o]");
  choose("Where option 2 leads", "a");
  expect(node("o", "options").options.map(({ next }) => next)).toEqual([null, "a"]);
});

it("writes a whole run of lines without leaving the panel", async () => {
  graph = { ...graph, start: "a", voices: [reasoning], nodes: inRow(passage("a", null, { voiceId: "v" })) };
  await load();
  click("[data-node-id=a]");
  write("Passage text", "It’s quiet.");
  find("[title^='Put a Passage under it']").click();
  flush();
  write("Text of Passage 2", "For now.");
  find("[title^='Put an Effect under it']").click();
  flush();
  const [stack] = graph.nodes as NodeOf<"stack">[];
  expect(stack.items).toMatchObject([{ id: "a", text: "It’s quiet.", voiceId: "v" }, { text: "For now.", voiceId: "v" }, { kind: "effect" }]);
  expect(graph.start).toBe(stack.id);
  press("Move Passage 2 up");
  expect((graph.nodes[0] as NodeOf<"stack">).items[1].id).toBe("a");
});

it("asks whether an unavailable Response Option is hidden once it can be, and forgets it with the last reason", async () => {
  graph = {
    ...graph, start: "o", nodes: inRow(options("o", option("1")), check("k")),
    stateVariables: [{ id: "1", name: "trust", type: "number", scope: "global", defaultValue: 0 }],
  };
  await load();
  click("[data-node-id=o]");
  const first = () => node("o", "options").options[0];
  const asked = () => document.querySelectorAll("[aria-label='While it’s unavailable']").length;
  expect(asked()).toBe(0);
  press("+ only if…");
  press("+ if");
  expect(asked()).toBe(1);
  press("Hidden");
  choose("Where option 1 leads", "k");
  press("clear");
  // The Check behind it can still make it unavailable.
  expect([asked(), first().hideWhenUnmet, first().condition]).toEqual([1, true, undefined]);
  press("Locked");
  expect(first().hideWhenUnmet).toBeUndefined();
  choose("Where option 1 leads", "");
  expect(asked()).toBe(0);
});

it("duplicates a Node, with a Check code of its own", async () => {
  graph = { ...graph, start: "k", nodes: inRow(check("k", "k", null, { code: "sway" })) };
  await load();
  click("[data-node-id=k]");
  press("Duplicate");
  const [original, copy] = graph.nodes;
  expect(copy).toMatchObject({ code: "sway2", success: copy.id });
  expect(original).toMatchObject({ code: "sway", success: "k" });
});

it("copies, cuts and pastes with the keyboard, or the buttons on a phone", async () => {
  graph = { ...graph, start: "a", nodes: inRow(passage("a", "b"), passage("b")) };
  await load();
  const texts = () => graph.nodes.map((each) => (each.kind === "passage" ? each.text : each.kind));
  click("[data-node-id=a]");
  withCtrl("c");
  withCtrl("v");
  withCtrl("v");
  expect(texts()).toEqual(["a", "b", "a", "a"]);
  expect(new Set(graph.nodes.map(({ id }) => id)).size).toBe(4);
  // What's pasted leads to what the original did.
  expect(graph.nodes[2]).toMatchObject({ next: "b" });

  click("[data-node-id=b]");
  withCtrl("x");
  expect(texts()).toEqual(["a", "a", "a"]);
  press("Paste");
  expect(texts()).toEqual(["a", "a", "a", "b"]);
  click("[data-node-id=a]");
  press("Copy");
  press("Paste");
  expect(count()).toBe(5);
});

it("doesn't paste into another Conversation", async () => {
  graph = { ...graph, start: "a", nodes: inRow(passage("a")) };
  await load();
  click("[data-node-id=a]");
  withCtrl("c");
  history.replaceState(null, "", "/?conversationId=2");
  graph = { ...graph, nodes: [] };
  await load();
  withCtrl("v");
  expect(count()).toBe(0);
  expect(document.body.textContent).toContain("copied from another Conversation can’t be pasted here");
});

it("plays on the canvas, and shows what led there", async () => {
  // Each click is long after the one before.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
  graph = {
    ...graph, start: "a", voices: [reasoning],
    nodes: inRow(
      passage("a", "b", { text: "It’s quiet." }), passage("b", "o", { text: "For now." }), options("o", option("1", "k", { text: "Listen" })),
      check("k", "s", null, { voiceId: "v" }), sequence("s", "c", "e"), passage("c", "o", { text: "A bell." }), { ...effect("e"), signals: [{ id: "s", name: "bell", fields: [] }] },
    ),
  };
  await load();
  const at = () => [...document.querySelectorAll(".node-playtest-active")].map((each) => each.getAttribute("data-node-id"));
  const followed = () => [...document.querySelectorAll(".spline-flow")].map((each) => {
    const line = each.parentElement!.querySelector("[data-line]")!;
    return `${line.getAttribute("data-line")} ${line.getAttribute("data-key")}`;
  });
  const answer = (text: string) => { [...document.querySelectorAll<HTMLElement>("[data-testid=playtest-now] button")].find((each) => each.textContent!.includes(text))!.click(); flush(); };

  press("Playtest");
  await appears("Continue");
  expect(panel()).toContain("It’s quiet.");
  press("Continue");
  expect([at(), followed()]).toEqual([["o"], ["a next", "b next"]]);
  answer("Listen");
  expect([at(), followed()]).toEqual([["k"], ["o 1"]]);
  press("Success");
  expect([at(), followed()]).toEqual([["o"], ["k success", "s s1", "c next"]]);
  answer("Listen");
  press("Success");
  expect(at()).toEqual([]);
  expect(panel()).toContain("End of conversation");
  expect(document.body.textContent).toContain("godot signal · bell");
  press("Back");
  expect(at()).toEqual(["k"]);
});

it("goes on without the playtest when that can't be loaded, and can try again", async () => {
  await load();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  press("Playtest");
  await appears("Try again");
  expect(find("[role=tabpanel]").textContent).toContain("The playtest couldn’t be loaded.");
  press("Add a node");
  pick("Passage");
  expect(count()).toBe(1);

  vi.mocked(fetch).mockRestore();
  press("Playtest");
  await appears("Restart");
  expect(document.body.textContent).not.toContain("The playtest couldn’t be loaded.");
});

it("goes on when the playtest can't play the Conversation, and plays it once it can", async () => {
  const go = (op: string) => effect("a", null, { id: "m", variableId: "1", op: op as "set", value: 1 });
  graph = { ...graph, start: "a", nodes: [go("set")] };
  await load();
  press("Playtest");
  await appears("Restart");
  const become = (op: string) => {
    graph = { ...graph, nodes: [go(op)] };
    tell();
    flush();
  };
  become("from a newer version");
  expect(find("[role=tabpanel]").textContent).toContain("can’t be played as it is now");
  expect(find("[role=tabpanel]").textContent).not.toContain("Loading");
  press("Add a node");
  pick("Passage");
  expect(count()).toBe(2);
  press("Playtest");
  become("set");
  expect(button("Restart")).toBeDefined();
});

it("doesn't start in a Conversation that someone opened while the playtest was loading", async () => {
  graph = { ...graph, start: "a", nodes: [passage("a")] };
  await load();
  const { fetch } = globalThis;
  let arrive = () => {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => { arrive = resolve; });
    return fetch(...args);
  });
  for (const type of ["pointerdown", "pointerup"]) {
    find("[data-node-id=a]").dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 80, clientY: 160 }));
  }
  flush();
  find("[title='Playtest from here']").click();
  flush();
  graph = { ...graph, start: "x", nodes: [passage("x", null, { text: "Elsewhere" })] };
  history.pushState(null, "", "/?conversationId=2");
  dispatchEvent(new PopStateEvent("popstate"));
  await vi.waitFor(() => {
    flush();
    expect(find("[data-node-id=x]")).not.toBeNull();
  });
  arrive();
  await appears("Restart");
  expect(find("[role=tabpanel]").textContent).toContain("Elsewhere");
});

describe("leaving", () => {
  const asks = (answer: boolean) => {
    const confirm = vi.fn(() => answer);
    vi.stubGlobal("confirm", confirm);
    return confirm;
  };
  const leave = async () => {
    find('a[href="/"]').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
  };
  const isHere = () => location.search === "?conversationId=1";
  const wouldAsk = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

  it("asks nothing when all is saved, or is a moment later", async () => {
    const confirm = asks(false);
    await load();
    expect(wouldAsk()).toBe(false);
    let settle!: (outcome: "saved") => void;
    unsaved = new Promise((resolve) => { settle = resolve; });
    tell();
    flush();
    expect(wouldAsk()).toBe(true);
    await leave();
    expect(isHere()).toBe(true);
    settle("saved");
    await vi.waitFor(() => expect(isHere()).toBe(false));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks before it loses what can't be saved", async () => {
    const stays = asks(false);
    await load();
    unsaved = Promise.resolve("unsaved");
    tell();
    flush();
    await leave();
    expect(stays).toHaveBeenCalledTimes(1);
    expect(isHere()).toBe(true);
    const goes = asks(true);
    await leave();
    expect(goes).toHaveBeenCalledTimes(1);
    expect(isHere()).toBe(false);
  });

  it("stays when the server refused something, as only this page says so", async () => {
    const confirm = asks(true);
    await load();
    unsaved = Promise.resolve("refused");
    tell();
    flush();
    await leave();
    expect(isHere()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks once when they try twice, and only after the browser is back from Back", async () => {
    const confirm = asks(false);
    await load();
    let settle!: (outcome: "unsaved") => void;
    unsaved = new Promise((resolve) => { settle = resolve; });
    tell();
    flush();
    await leave();
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    const arrive = (by: number) => {
      history.replaceState({ _depth: history.state._depth + by }, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    arrive(-1);
    expect(go).toHaveBeenCalledWith(1);
    settle("unsaved");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(confirm).not.toHaveBeenCalled();
    arrive(1);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  });
});
