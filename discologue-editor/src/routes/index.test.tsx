// @vitest-environment happy-dom
import { createRouter } from "@solidjs/router";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConversationGraph, type PassageNode, type ResponseOption, type Check, START_ID } from "~/domain/schema";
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
/** Shows the graph as it is now, as when someone else changed it. */
let tell = () => {};
/** Whether something isn't saved yet, and what comes of waiting for it. */
let unsaved: Promise<"saved" | "refused" | "unsaved"> | undefined;
vi.mock("~/backend/conversation", () => ({
  openConversation: (_of: unknown, on: { changed: (opened: unknown) => void }) => {
    const access = { tag: "Write" };
    tell = () => on.changed({
      phase: "open", graph, canEdit: true, saving: "saved", canUndo: false, canRedo: false, unsaved: !!unsaved,
      info: { conversationId: 1n, gameId: 1n, teamId: 1n, name: "Harbor", access, gameAccess: access },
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
const passages = () => graph.nodes.length;
const passage = (id: string, x: number, options: ResponseOption[] = []): PassageNode =>
  ({ id, title: id, voiceId: null, text: "", position: { x, y: 0 }, options });
const nothing = { mutations: [], signals: [] };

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
  const check = { id: "c", name: "try", voiceId: null, difficulty: 1, success: nothing, failure: nothing, failureTargetId: null };
  graph = {
    ...graph, startNodeId: "a",
    nodes: [passage("a", 0, [{ id: "o", text: "Go", targetId: null, ...nothing, check }]), passage("b", 600), passage("c", 1200)],
  };
  await load();
  const pull = (dot: string, x: number) => drag(`[data-node-id=a] ${dot}`, 290, x);
  const leads = () => { const [option] = graph.nodes[0].options; return [option.targetId, option.check!.failureTargetId]; };
  // The view begins at 56 pixels from the left, at 56%.
  pull("[data-dot][data-failure]", 56 + 0.56 * 700);
  expect(leads()).toEqual([null, "b"]);
  pull("[data-dot]:not([data-failure])", 56 + 0.56 * 1300);
  expect(leads()).toEqual(["c", "b"]);
  pull("[data-dot][data-failure]", 56 + 0.56 * 100);
  expect(leads()).toEqual(["c", "a"]);
});

it("links a Passage to the next without a Response Option, and plays on from one to the other", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  graph = { ...graph, startNodeId: "a", nodes: [
    { ...passage("a", 0), text: "It’s quiet." }, { ...passage("b", 600), text: "For now.", targetId: "c" }, { ...passage("c", 1200), text: "Listen." },
  ] };
  await load();
  drag("[data-node-id=a] [data-dot=next]", 290, 56 + 0.56 * 700);
  expect(graph.nodes[0].targetId).toBe("b");

  const at = () => document.querySelector(".node-playtest-active")?.getAttribute("data-node-id");
  const isLit = (id: string) => find(`[data-node-id=${id}] [data-option=next]`).classList.contains("bg-brass-500/14");
  press("Playtest");
  await appears("Continue");
  const way = button("Continue");
  press("Continue");
  expect([at(), isLit("a"), isLit("b")]).toEqual(["b", true, false]);
  // The same button, so that the keyboard's place on the page stays there.
  expect(button("Continue")).toBe(way);
  press("Continue");
  expect([at(), isLit("a"), isLit("b")]).toEqual(["c", false, true]);
  expect(button("Continue")).toBeUndefined();
  const tape = find("[role=tabpanel]").textContent!;
  for (const line of ["It’s quiet.", "For now.", "Listen.", "End of conversation"]) expect(tape).toContain(line);
});

it("picks the Passage that comes next in the inspector, unless there are Response Options", async () => {
  const option = { id: "o", text: "Go", targetId: null, ...nothing };
  graph = { ...graph, startNodeId: "a", nodes: [passage("a", 0), passage("b", 600), { ...passage("c", 1200, [option]), targetId: "a" }] };
  await load();
  const next = () => document.querySelector<HTMLSelectElement>("[aria-label='Passage that comes next']");
  click("[data-node-id=a]");
  next()!.value = "b";
  next()!.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
  expect(graph.nodes[0].targetId).toBe("b");
  next()!.value = "end";
  next()!.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
  expect(graph.nodes[0].targetId).toBeUndefined();
  stop();

  graph = { ...graph, startNodeId: "c" };
  await load();
  click("[data-node-id=c]");
  expect(button("Add Option")).toBeDefined();
  expect(next()).toBeNull();
});

const met = { id: "1", name: "met", type: "boolean" as const, scope: "global" as const, defaultValue: false };
const choose = (label: string, value: string) => {
  const select = find(`[aria-label="${label}"]`) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
};

it("sets up how a Conversation begins, in the panel of its start", async () => {
  graph = { ...graph, startNodeId: "a", stateVariables: [met], nodes: [passage("a", 0), passage("b", 600), passage("c", 1200)] };
  await load();
  click(`[data-node-id=${START_ID}]`);
  expect(find("[role=tablist]").textContent).toContain("Start");
  press("Add Opening");
  press("Add Opening");
  expect(graph.openings).toMatchObject([{ targetId: null }, { targetId: null }]);
  expect(find("[aria-label='Opening 1']").textContent).toContain("never begins with it without a Condition");

  press("+ if");
  choose("Passage that Opening 1 leads to", "b");
  choose("Passage that Opening 2 leads to", "c");
  expect(graph.openings).toMatchObject([{ condition: { rules: [{ variableId: "1" }] }, targetId: "b" }, { targetId: "c" }]);
  press("Move Opening 2 up");
  expect(graph.openings!.map(({ targetId }) => targetId)).toEqual(["c", "b"]);
  choose("Entry Point", "b");
  expect(graph.startNodeId).toBe("b");
  press("Remove Opening 1");
  press("Remove Opening 1");
  expect(graph.openings).toBeUndefined();
});

it("links from the start, moves it, and keeps it when it's deleted with others", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  graph = {
    ...graph, startNodeId: "a", openings: [{ id: "first", targetId: null }],
    nodes: [passage("a", 0), passage("b", 600), passage("c", 1200)],
  };
  await load();
  // The view begins at 56 pixels from the left, at 56%.
  drag("[data-dot=first]", 10, 56 + 0.56 * 700);
  expect(graph.openings).toMatchObject([{ targetId: "b" }]);
  // Nothing can lead to the start itself.
  drag("[data-dot=first]", 10, 56 - 0.56 * 300);
  expect(graph.openings).toMatchObject([{ targetId: "b" }]);
  press("Detach link: Opening 1");
  expect(graph.openings).toMatchObject([{ targetId: null }]);

  // It stays where it is when the Entry Point is another one or moves, and moves by itself.
  expect(graph.startPosition).toBeUndefined();
  drag("[data-dot=otherwise]", 10, 56 + 0.56 * 1300);
  expect([graph.startNodeId, graph.startPosition]).toEqual(["c", { x: -460, y: 0 }]);
  drag(`[data-node-id=${START_ID}]`, 10, 66);
  expect(graph.startPosition).toEqual({ x: -360, y: 0 });
  expect(graph.nodes[2].position).toEqual({ x: 1200, y: 0 });

  key("Delete");
  expect(document.body.textContent).toContain("The start of a Conversation can’t be deleted.");
  expect(passages()).toBe(3);
});

it("writes Alternates of a Passage's text, in the order they're tried", async () => {
  graph = { ...graph, startNodeId: "a", stateVariables: [met], nodes: [passage("a", 0)] };
  await load();
  const write = (label: string, text: string) => {
    const field = find(`[aria-label="${label}"]`) as HTMLTextAreaElement;
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
  };
  press("Add Alternate");
  expect(find("[aria-label=Alternates]").textContent).toContain("Players never see it without a Condition.");
  press("+ if");
  write("Text of Alternate 1", "You again.");
  press("Add Alternate");
  write("Text of Alternate 2", "It's you.");
  expect(graph.nodes[0].alternates).toMatchObject([{ text: "You again.", condition: { rules: [{ variableId: "1" }] } }, { text: "It's you." }]);
  press("Move Alternate 2 up");
  expect(graph.nodes[0].alternates!.map(({ text }) => text)).toEqual(["It's you.", "You again."]);
  press("Remove Alternate 1");
  press("Remove Alternate 1");
  expect(graph.nodes[0].alternates).toBeUndefined();
});

const reasoning = { id: "v", name: "Reasoning", identifier: "reasoning", color: "#5cb0d6" };
const check = (id: string, change: Partial<Check> = {}): Check =>
  ({ id, name: id, passive: true, voiceId: "v", difficulty: 1, success: nothing, failure: nothing, failureTargetId: null, ...change });

it("asks once whether an unavailable Response Option is hidden, and forgets it with the last reason", async () => {
  graph = {
    ...graph, startNodeId: "a", nodes: [passage("a", 0, [{ id: "o", text: "Go", targetId: null, ...nothing }])],
    stateVariables: [{ id: "1", name: "trust", type: "number", scope: "global", defaultValue: 0 }],
  };
  await load();
  const option = () => graph.nodes[0].options[0];
  const asked = () => document.querySelectorAll("[aria-label='While it’s unavailable']").length;
  /** The first is for the Passage's own. */
  const addCheck = () => { [...document.querySelectorAll("button")].filter((each) => each.textContent?.trim() === "+ check").at(-1)!.click(); flush(); };
  expect(asked()).toBe(0);

  // Active or Passive, it's the same choice.
  addCheck();
  expect(asked()).toBe(1);
  press("Passive");
  press("Hidden");
  press("Active");
  expect(asked()).toBe(1);
  press("+ if");
  expect(asked()).toBe(1);
  press("Remove Check");
  expect(option()).toMatchObject({ hideWhenUnmet: true, check: undefined });
  addCheck();
  press("clear");
  expect(option()).toMatchObject({ hideWhenUnmet: true, condition: undefined });

  press("Remove Check");
  expect(asked()).toBe(0);
  press("+ if");
  expect(option().hideWhenUnmet).toBeUndefined();
  press("Hidden");
  press("Locked");
  expect(option().hideWhenUnmet).toBeUndefined();
  press("Hidden");
  press("clear");
  addCheck();
  expect(option().hideWhenUnmet).toBeUndefined();
});

it("duplicates a Passage with a Check of its own", async () => {
  graph = {
    ...graph, startNodeId: "a", voices: [reasoning],
    nodes: [{ ...passage("a", 0, [{ id: "o", text: "Go", targetId: "a", ...nothing, check: check("ask") }]), check: check("notice", { failureTargetId: "a" }) }],
  };
  await load();
  press("Duplicate passage");
  const [original, copy] = graph.nodes;
  expect(copy).toMatchObject({ title: "a (copy)", check: { name: "notice2", failureTargetId: copy.id }, options: [{ targetId: copy.id, check: { name: "ask2" } }] });
  expect(copy.check!.id).not.toBe(original.check!.id);
  expect(original.check).toEqual(check("notice", { failureTargetId: "a" }));
});

it("copies the selected Passage with Ctrl+C, and pastes it with Ctrl+V as a new one", async () => {
  graph = { ...graph, startNodeId: "a", nodes: [passage("a", 0), passage("b", 400)] };
  await load();
  const withCtrl = (name: string) => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, code: `Key${name.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true }));
    flush();
  };
  click("[data-node-id=a]");
  withCtrl("c");
  withCtrl("v");
  expect(graph.nodes).toHaveLength(3);
  expect(graph.nodes[2]).toMatchObject({ title: "a (copy)", options: [] });
  withCtrl("v");
  expect(new Set(graph.nodes.map(({ id }) => id)).size).toBe(4);
  expect(graph.nodes.map(({ title }) => title)).toEqual(["a", "b", "a (copy)", "a (copy)"]);
});

it("cuts the selected Passage with Ctrl+X, and pastes it back as a copy", async () => {
  graph = { ...graph, startNodeId: "a", nodes: [passage("a", 0), passage("b", 400)] };
  await load();
  click("[data-node-id=b]");
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "x", code: "KeyX", ctrlKey: true, bubbles: true, cancelable: true }));
  flush();
  expect(graph.nodes.map(({ title }) => title)).toEqual(["a"]);
  press("Paste the copied Passages");
  expect(graph.nodes.map(({ title }) => title)).toEqual(["a", "b (copy)"]);
});

it("copies and pastes Passages with the buttons, for a phone without a keyboard", async () => {
  graph = { ...graph, startNodeId: "a", nodes: [passage("a", 0), passage("b", 400)] };
  await load();
  click("[data-node-id=a]");
  press("Copy the selected Passages");
  press("Paste the copied Passages");
  expect(graph.nodes.map(({ title }) => title)).toEqual(["a", "b", "a (copy)"]);
});

it("keeps the title of a copy as short as the server wants it", async () => {
  graph = { ...graph, startNodeId: "a", nodes: [{ ...passage("a", 0), title: "🎲".repeat(200) }] };
  await load();
  press("Duplicate passage");
  expect(graph.nodes[1].title).toBe(`${"🎲".repeat(193)} (copy)`);
});

it("shows on the canvas where the playtest is, and what led there", async () => {
  // Each click is long after the one before.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
  graph = {
    ...graph, startNodeId: "a", voices: [reasoning],
    nodes: [
      passage("a", 0, [{ id: "go", text: "Go", targetId: "b", ...nothing }, { id: "see", text: "See", targetId: null, ...nothing, check: check("see") }]),
      { ...passage("b", 600), check: check("enter", { failureTargetId: "c" }) },
      { ...passage("c", 1200), check: check("fall") },
    ],
  };
  await load();
  const at = () => [...document.querySelectorAll(".node-playtest-active")].map((each) => each.getAttribute("data-node-id"));
  /** Of a Response Option, or a Passage's own Check. */
  const isLit = (nodeId: string, optionId = "") => {
    const row = find(`[data-node-id=${nodeId}] [data-option="${optionId}"]`);
    return (optionId ? row : row.parentElement!).classList.contains("bg-brass-500/14");
  };
  const lit = () => [["a", "go"], ["a", "see"], ["b"], ["c"]].filter(([node, option]) => isLit(node, option)).map((each) => each.join());

  press("Playtest");
  await appears("Success");
  // It comes before the Passage.
  expect([at(), lit()]).toEqual([["a"], []]);
  press("Success");
  expect([at(), lit()]).toEqual([["a"], []]);
  [...document.querySelectorAll<HTMLElement>("[data-testid=playtest-now] button")].find((each) => each.textContent!.includes("Go"))!.click();
  flush();
  expect([at(), lit()]).toEqual([["b"], ["a,go"]]);
  press("Failure");
  expect([at(), lit()]).toEqual([["c"], ["b"]]);
  // It only shows the Passage that failure led to already.
  press("Success");
  expect([at(), lit()]).toEqual([["c"], ["b"]]);
});

it("goes on without the playtest when that can't be loaded, and can try again", async () => {
  await load();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  press("Playtest");
  await appears("Try again");
  expect(find("[role=tabpanel]").textContent).toContain("The playtest couldn’t be loaded.");
  const before = passages();
  press("Passage");
  expect(passages()).toBe(before + 1);

  vi.mocked(fetch).mockRestore();
  press("Playtest");
  await appears("Restart");
  expect(document.body.textContent).not.toContain("The playtest couldn’t be loaded.");
});

it("goes on when the playtest can't play the Conversation, and plays it once it can", async () => {
  const go = (op: string) => passage("a", 0, [{ id: "o", text: "Go", targetId: "a", signals: [], mutations: [{ id: "m", variableId: "1", op: op as "set", value: 1 }] }]);
  graph = { ...graph, startNodeId: "a", nodes: [go("set")] };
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
  const before = passages();
  press("Passage");
  expect(passages()).toBe(before + 1);
  press("Playtest");
  become("set");
  expect(button("Restart")).toBeDefined();
});

it("doesn't start in a Conversation that someone opened while the playtest was loading", async () => {
  graph = { ...graph, startNodeId: "a", nodes: [passage("a", 0)] };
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
  find("[title='Playtest starting from this passage']").click();
  flush();
  graph = { ...graph, startNodeId: "x", nodes: [{ ...passage("x", 0), text: "Elsewhere" }] };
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
