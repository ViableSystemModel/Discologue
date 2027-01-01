// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createCanvas } from "~/canvas/canvas";
import { type ConversationGraph, type PassageNode, type ResponseOption, type Check, START_ID } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { targetOf } from "~/input/dom";
import { createInput } from "~/input/input";
import { GraphCanvas } from "./GraphCanvas";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const nothing = { mutations: [], signals: [] };
const passage = (id: string, x: number, options: ResponseOption[] = [], check?: Check): PassageNode =>
  ({ id, title: id, voiceId: null, text: "", position: { x, y: 0 }, options, check });
const option = (targetId: string | null, failureTargetId?: string | null): ResponseOption => ({
  id: "o", text: "Go", targetId, ...nothing,
  check: failureTargetId === undefined ? undefined
    : { id: "c", name: "try", voiceId: null, difficulty: 1, success: nothing, failure: nothing, failureTargetId },
});

let stop = () => {};
const draw = (first: ResponseOption, check?: Check, change: Partial<ConversationGraph> = {}) => {
  const graph: ConversationGraph = { ...EMPTY_GRAPH, startNodeId: "a", nodes: [passage("a", 0, [first], check), passage("b", 600), passage("c", 1200)], ...change };
  const canvas = createCanvas({ changed() {}, opened() {}, moved() {}, linked() {}, wanted() {} });
  stop = render(() => (
    <GraphCanvas
      canWrite graph={graph} presence={{}} playtestActive={false} playtestNodeId={null} diagnosticNodeIds={new Set()}
      canvas={canvas} state={canvas.state()} input={createInput(DEFAULT_BINDINGS, () => {})} bindings={DEFAULT_BINDINGS}
      onAction={() => {}} onDisconnect={() => {}}
    />
  ), document.body);
  flush();
};
/** Where each line that can be selected ends, and how it's drawn. Those from the start only when asked for. */
const lines = (from = `:not([data-line=${START_ID}])`) => [...document.querySelectorAll(`path[data-line]${from}`)].map((line) => {
  const shown = line.parentElement!.querySelector(`path[d="${line.getAttribute("d")}"]:not([data-line])`)!;
  const numbers = line.getAttribute("d")!.match(/-?[\d.]+/g)!.map(Number);
  return {
    failure: line.hasAttribute("data-failure"), dotted: shown.hasAttribute("stroke-dasharray"),
    badge: line.parentElement!.querySelector("[data-testid]")?.getAttribute("data-testid"), numbers,
  };
});
afterEach(() => { stop(); document.body.innerHTML = ""; });

it("draws a line for both outcomes of a Check, and tells them apart", () => {
  draw(option("b", "c"));
  const [success, failure] = lines();
  expect(lines()).toHaveLength(2);
  expect(success).toMatchObject({ failure: false, dotted: false, badge: "success-badge" });
  expect(success.numbers.at(-2)).toBe(600);
  expect(failure).toMatchObject({ failure: true, dotted: true, badge: "failure-badge" });
  expect(failure.numbers.at(-2)).toBe(1200);
});

it("draws links that lead back to their own Passage around it, each on its own", () => {
  draw(option("a", "a"));
  const drawn = lines();
  expect(drawn).toHaveLength(2);
  // Passages are in front of lines, so only what's outside of them can be seen and selected.
  const above = drawn.map(({ numbers }) => Math.min(...numbers));
  expect(Math.max(...above)).toBeLessThan(0);
  expect(above[0]).not.toBe(above[1]);
});

it("draws only the link of a Response Option with a Passive Check, as failure leads nowhere", () => {
  const { check, ...rest } = option("b", "c");
  draw({ ...rest, hideWhenUnmet: true, check: { ...check!, passive: true, success: { mutations: [], signals: [{ id: "s", name: "s", fields: [] }] } } });
  expect(lines()).toMatchObject([{ failure: false, dotted: false, badge: undefined }]);
  expect(document.querySelectorAll("[data-node-id=a] [data-dot]")).toHaveLength(1);
  const chip = document.querySelector("[data-testid=check-chip]")!;
  expect(chip.textContent).toBe("try· 1· Passive1");
  expect(chip.getAttribute("title")).toBe("Passive Check: try, otherwise hidden");
});

it("draws where failing a Passage's own Check leads, from a dot of its own", () => {
  const { check } = option(null, "c");
  draw(option("b"), { ...check!, passive: true });
  expect(lines()).toMatchObject([{ failure: true, dotted: true, badge: "failure-badge" }, { failure: false, badge: undefined }]);
  expect(lines()[0].numbers.at(-2)).toBe(1200);
  const dot = document.querySelector("[data-failure][data-dot]")!;
  expect(targetOf(dot)).toEqual({ on: "dot", cardId: "a", optionId: undefined, failure: true });
  expect(dot.getAttribute("aria-label")).toBe("Check failure link handle, connected to c");
  stop();

  draw(option("b"), { ...check!, passive: true, failureTargetId: undefined });
  expect(lines()).toHaveLength(1);
  expect(document.body.textContent).toContain("choose a Passage");
});

it("draws the start with a line for each way to begin, and says what's unfinished", () => {
  draw(option(null), undefined, {
    stateVariables: [{ id: "1", name: "met", type: "boolean", scope: "global", defaultValue: false }],
    openings: [
      { id: "first", condition: { kind: "compare", variableId: "1", op: "eq", value: false }, targetId: "b" },
      { id: "second", targetId: null },
      { id: "third", condition: { kind: "compare", variableId: "1", op: "eq", value: true }, targetId: "gone" },
    ],
    deletedPassages: [{ id: "gone", title: "Cellar" }],
  });
  // To "b", and to the Entry Point.
  expect(lines(`[data-line=${START_ID}]`).map(({ numbers }) => numbers.at(-2))).toEqual([600, 0]);
  const card = document.querySelector<HTMLElement>(`[data-node-id=${START_ID}]`)!;
  const rows = [...card.querySelectorAll("[data-option]")].map((row) => row.textContent);
  expect(rows[0]).toMatch(/^1\.if .*met.*→ b$/);
  expect(rows.slice(1)).toEqual(["2.needs a Condition→ choose a Passage", expect.stringMatching(/→ deleted Cellar$/), "otherwise→ a"]);
  // Nothing leads to it, and it always has somewhere to begin.
  expect(card.querySelector("[data-port=in]")).toBeNull();
  expect([...card.querySelectorAll("[aria-label^='Detach']")].map((each) => each.getAttribute("aria-label")))
    .toEqual(["Detach link: Opening 1", "Detach link: Opening 3"]);
  expect(targetOf(card.querySelector("[data-dot=otherwise]"))).toEqual({ on: "dot", cardId: START_ID, optionId: "otherwise", failure: false });
});

it("says that a Passage has Alternates", () => {
  const alternates = [{ id: "1", text: "Back again?" }];
  draw(option(null), undefined, { nodes: [{ ...passage("a", 0), alternates }] });
  expect(document.querySelector("[data-node-id=a]")!.textContent).toContain("1 Alternate");
});

it("draws where a Passage without Response Options goes on, from a dot of its own", () => {
  const row = () => document.querySelector("[data-node-id=a] [data-option=next]");
  draw(option(null), undefined, { nodes: [{ ...passage("a", 0), targetId: "b" }, passage("b", 600)] });
  expect(lines()).toMatchObject([{ failure: false, dotted: false, badge: undefined }]);
  expect(lines()[0].numbers.at(-2)).toBe(600);
  expect(row()!.textContent).toBe("Continues→ b");
  const dot = row()!.querySelector("[data-dot]")!;
  expect(targetOf(dot)).toEqual({ on: "dot", cardId: "a", optionId: "next", failure: false });
  expect(dot.getAttribute("aria-label")).toBe("Next Passage link handle, connected to b");
  stop();

  draw(option(null), undefined, { nodes: [passage("a", 0)] });
  expect(row()!.textContent).toBe("No responsesends it here");
  stop();

  draw(option("b"));
  expect(row()).toBeNull();
});
