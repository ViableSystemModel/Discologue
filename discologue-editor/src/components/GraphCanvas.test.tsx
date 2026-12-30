// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createCanvas } from "~/canvas/canvas";
import type { ConversationGraph, PassageNode, ResponseOption, SkillCheck } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { targetOf } from "~/input/dom";
import { createInput } from "~/input/input";
import { GraphCanvas } from "./GraphCanvas";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const nothing = { mutations: [], signals: [] };
const passage = (id: string, x: number, options: ResponseOption[] = [], check?: SkillCheck): PassageNode =>
  ({ id, title: id, voiceId: null, text: "", position: { x, y: 0 }, options, check });
const option = (targetId: string | null, failureTargetId?: string | null): ResponseOption => ({
  id: "o", text: "Go", targetId, ...nothing,
  check: failureTargetId === undefined ? undefined
    : { id: "c", name: "try", skillId: null, difficulty: 1, success: nothing, failure: nothing, failureTargetId },
});

let stop = () => {};
const draw = (first: ResponseOption, check?: SkillCheck) => {
  const graph: ConversationGraph = { ...EMPTY_GRAPH, startNodeId: "a", nodes: [passage("a", 0, [first], check), passage("b", 600), passage("c", 1200)] };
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
/** Where each line that can be selected ends, and how it's drawn. */
const lines = () => [...document.querySelectorAll("path[data-line]")].map((line) => {
  const shown = line.parentElement!.querySelector(`path[d="${line.getAttribute("d")}"]:not([data-line])`)!;
  const numbers = line.getAttribute("d")!.match(/-?[\d.]+/g)!.map(Number);
  return {
    failure: line.hasAttribute("data-failure"), dotted: shown.hasAttribute("stroke-dasharray"),
    badge: line.parentElement!.querySelector("[data-testid]")?.getAttribute("data-testid"), numbers,
  };
});
afterEach(() => { stop(); document.body.innerHTML = ""; });

it("draws a line for both outcomes of a Skill Check, and tells them apart", () => {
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

it("draws only the link of a Response Option with a Passive Skill Check, as failure leads nowhere", () => {
  const { check, ...rest } = option("b", "c");
  draw({ ...rest, hideWhenUnmet: true, check: { ...check!, passive: true, success: { mutations: [], signals: [{ id: "s", name: "s", fields: [] }] } } });
  expect(lines()).toMatchObject([{ failure: false, dotted: false, badge: undefined }]);
  expect(document.querySelectorAll("[data-dot]")).toHaveLength(1);
  const chip = document.querySelector("[data-testid=check-chip]")!;
  expect(chip.textContent).toBe("No skill· 1· Passive1");
  expect(chip.getAttribute("title")).toBe("Passive Skill Check: try, otherwise hidden");
});

it("draws where failing a Passage's own Skill Check leads, from a dot of its own", () => {
  const { check } = option(null, "c");
  draw(option("b"), { ...check!, passive: true });
  expect(lines()).toMatchObject([{ failure: true, dotted: true, badge: "failure-badge" }, { failure: false, badge: undefined }]);
  expect(lines()[0].numbers.at(-2)).toBe(1200);
  const dot = document.querySelector("[data-failure][data-dot]")!;
  expect(targetOf(dot)).toEqual({ on: "dot", cardId: "a", optionId: undefined, failure: true });
  expect(dot.getAttribute("aria-label")).toBe("Skill Check failure link handle, connected to c");
  stop();

  draw(option("b"), { ...check!, passive: true, failureTargetId: undefined });
  expect(lines()).toHaveLength(1);
  expect(document.body.textContent).toContain("choose a Passage");
});
