// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createCanvas } from "~/canvas/canvas";
import { type ConversationGraph, START_ID } from "~/domain/schema";
import { branch, check, effect, exit, graphOf, line, option, options, passage, portal, sequence, stack } from "~/domain/testing";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { targetOf } from "~/input/dom";
import { createInput } from "~/input/input";
import { GraphCanvas } from "./GraphCanvas";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

let stop = () => {};
/** Each Node is 600 further to the right than the one before. */
const draw = (graph: ConversationGraph, change: Partial<Parameters<typeof GraphCanvas>[0]> = {}) => {
  const placed = { ...graph, nodes: graph.nodes.map((node, index) => ({ ...node, position: { x: index * 600, y: 0 } })) };
  const canvas = createCanvas({ changed() {}, opened() {}, moved() {}, linked() {}, wanted() {}, fits: () => false, putInto() {}, droppedLink() {} });
  stop = render(() => (
    <GraphCanvas
      canWrite graph={placed} presence={{}} playedId={null} playedItemId={null} trail={[]} problemIds={new Set()} adding={undefined}
      canvas={canvas} state={canvas.state()} input={createInput(DEFAULT_BINDINGS, () => {})} bindings={DEFAULT_BINDINGS}
      onAction={() => {}} onDisconnect={() => {}} onAdd={() => {}} onCancelAdd={() => {}} onPortal={() => {}} {...change}
    />
  ), document.body);
  flush();
};
/** Where each link comes from, and the x that it ends at. */
const links = () => Object.fromEntries([...document.querySelectorAll("path[data-line]")].map((drawn) => {
  const numbers = drawn.getAttribute("d")!.match(/-?[\d.]+/g)!.map(Number);
  return [`${drawn.getAttribute("data-line")} ${drawn.getAttribute("data-key")}`, { to: numbers.at(-2), top: Math.min(...numbers), isFollowed: drawn.parentElement!.querySelector(".spline-flow") !== null }];
}));
const card = (id: string) => document.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
afterEach(() => { stop(); document.body.innerHTML = ""; });

it("draws a link for every way out, each from a dot of its own", () => {
  draw(graphOf("a",
    passage("a", "o"), options("o", option("1", "k"), option("2")), check("k", "r", "s"), branch("r", "s", { id: "c", next: "a" }), sequence("s", "e", "a"), effect("e", "a"),
  ));
  expect(Object.entries(links()).map(([from, { to }]) => [from, to])).toEqual([
    [`${START_ID} next`, 0], ["a next", 600], ["o 1", 1200], ["k success", 1800], ["k failure", 2400], ["r c", 0], ["r otherwise", 2400], ["s s1", 3000], ["s s2", 0], ["e next", 0],
  ]);
  const dots = (id: string) => [...card(id).querySelectorAll("[data-dot]")].map((dot) => [targetOf(dot), dot.getAttribute("aria-label")]);
  expect(dots("k")).toEqual([
    [{ on: "dot", cardId: "k", key: "success" }, expect.stringMatching(/^Success link handle, connected to /)],
    [{ on: "dot", cardId: "k", key: "failure" }, expect.stringMatching(/^Failure link handle, connected to /)],
  ]);
  expect(dots("o")[1]).toEqual([{ on: "dot", cardId: "o", key: "2" }, expect.stringMatching(/unconnected$/)]);
});

it("shows the card that the keyboard gets to, but stays where it is for a click", () => {
  const canvas = createCanvas({ changed() {}, opened() {}, moved() {}, linked() {}, wanted() {}, fits: () => false, putInto() {}, droppedLink() {} });
  const reveal = vi.spyOn(canvas, "reveal");
  draw(graphOf("a", passage("a", "b"), passage("b")), { canvas });
  const isVisible = vi.spyOn(card("b"), "matches").mockReturnValue(false);
  card("b").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(reveal).not.toHaveBeenCalled();
  isVisible.mockReturnValue(true);
  card("b").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(reveal).toHaveBeenCalledWith("b");
});

it("draws links that lead back to their own Node around it, each on its own", () => {
  draw(graphOf("o", options("o", option("1", "o"), option("2", "o"))));
  const tops = ["o 1", "o 2"].map((from) => links()[from].top);
  // Cards are in front of links, so only what's outside of them can be seen and selected.
  expect(Math.max(...tops)).toBeLessThan(0);
  expect(tops[0]).not.toBe(tops[1]);
});

it("says what each kind does", () => {
  const isReady = { kind: "compare" as const, variableId: "1", op: "eq" as const, value: true };
  draw({
    ...graphOf("a",
      passage("a", null, { voiceId: "7", text: "Fog." }), options("o", option("1", "k", { text: "Go", condition: isReady, hideWhenUnmet: true }), option("2", "l")),
      check("k", null, null, { code: "sway", difficulty: 12 }), check("l", null, null, { code: "spot", secret: true }), branch("r", null, { id: "c", condition: isReady, next: null }, { id: "d", next: null }),
      { ...effect("e", null, { id: "m", variableId: "1", op: "toggle", value: true }), signals: [{ id: "s", name: "horn", fields: [] }] },
    ),
    voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" }],
    stateVariables: [{ id: "1", name: "ready", type: "boolean", scope: "global", defaultValue: false }],
  });
  const text = (id: string) => card(id).textContent!;
  expect(text("a")).toMatch(/Mara.*Fog\./);
  expect(text("o")).toContain("Go");
  expect(card("o").querySelector("[title='Attempts sway']")).not.toBeNull();
  expect(card("o").querySelector("[title$='otherwise hidden']")).not.toBeNull();
  expect(text("k")).toMatch(/sway.*12/);
  expect(text("l")).toMatch(/spot.*Secret/);
  expect(card("o").querySelector("[title^='Attempts spot in secret']")).not.toBeNull();
  expect(text("r")).toMatch(/ready.*needs a Condition/);
  expect(text("e")).toMatch(/ready.*horn/);
});

it("has a Stack say everything that's in it, with one way out", () => {
  draw(graphOf("s", stack("s", "a", line("one"), line("two")), passage("a")), { playedId: "s", playedItemId: "two" });
  const items = [...card("s").querySelectorAll("[data-item]")];
  expect(items.map((item) => [item.textContent!.includes("one"), item.textContent!.includes("two"), item.className.includes("bg-brass-500/14")])).toEqual([[true, false, false], [false, true, true]]);
  expect(card("s").querySelectorAll("[data-dot]")).toHaveLength(1);
  expect(card("s").classList).toContain("node-playtest-active");
  expect(links()["s next"].to).toBe(600);
});

it("draws no link between portals and their exit, and lights up what was followed", () => {
  draw(graphOf("a", passage("a", "p"), passage("b"), portal("p", "x"), exit("x", "b")), { trail: [{ nodeId: "a", key: "next" }, { nodeId: "x", key: "next" }] });
  expect(Object.keys(links())).toEqual([`${START_ID} next`, "a next", "x next"]);
  expect(links()).toMatchObject({ "a next": { to: 1200, isFollowed: true }, "x next": { to: 600, isFollowed: true }, [`${START_ID} next`]: { isFollowed: false } });
  // Nothing can be linked to an exit.
  expect(card("x").querySelector("[data-port=in]")).toBeNull();
});

it("says what's damaged and what was deleted", () => {
  draw({
    ...graphOf("a", passage("a", null, { voiceId: "8", text: "Fo" })), damagedTexts: [{ of: "passage", id: "a" }],
    voices: [{ id: "8", name: "Ivo", identifier: "ivo", color: "#5cb0d6", deleted: true }],
  }, { problemIds: new Set(["a"]) });
  expect(card("a").textContent).toMatch(/Ivo \(deleted\).*Fo is damaged/);
  expect(card("a").querySelector("[title='Something here needs attention']")).not.toBeNull();
});
