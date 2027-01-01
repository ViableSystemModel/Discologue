import { expect, it } from "vitest";
import { type Playthrough, beginning } from "../playtest/rules";
import { loadRules } from "../playtest/testing";
import { newItem, nodeIn } from "./nodes";
import { cut, runAround, stackMore, stackOnto, stackRuns, takeApart } from "./stacks";
import type { ConversationGraph } from "./schema";
import { allIn, check, effect, graphOf, itemsOf, line, option, options, passage, stack } from "./testing";

const rules = await loadRules();
/** Everything that's said from the start, and whether it ends. */
const whole = (graph: ConversationGraph) => {
  const read = (play: Playthrough): Playthrough => {
    const next = rules.proceed(play, graph, 0);
    return "refused" in next ? play : read(next);
  };
  const { log, standing, choices } = rules.look(read(beginning(0)), graph);
  return [log.flatMap((entry) => (entry.is === "line" ? [entry.text] : [])), standing, choices.length];
};
const row = graphOf("a", passage("a", "b"), passage("b", "c"), passage("c", "o"), options("o", option("1", "a"), option("2")));

it("takes in what follows each other, but nothing that's led to from elsewhere", () => {
  const { graph, made } = stackRuns(row, allIn(row));
  expect(made).toHaveLength(1);
  expect(itemsOf(nodeIn(graph, made[0]))).toEqual(["a", "b", "c"]);
  expect(graph).toMatchObject({ start: made[0], nodes: [{ next: "o" }, { options: [{ next: made[0] }, { next: null }] }] });
  const hub = graphOf("a", passage("a", "b"), passage("b", "c"), passage("c"), options("o", option("1", "b")));
  const cutShort = stackRuns(hub, allIn(hub));
  expect(itemsOf(nodeIn(cutShort.graph, cutShort.made[0]))).toEqual(["b", "c"]);
  expect(nodeIn(cutShort.graph, "a")).toMatchObject({ next: cutShort.made[0] });
  const round = graphOf(null, passage("a", "b"), passage("b", "a"));
  expect(stackRuns(round, allIn(round)).made).toEqual([]);
  expect([...runAround(hub, "c")].sort()).toEqual(["a", "b", "c"]);
  // What leads to something that can't be stacked isn't around it.
  expect([...runAround(row, "o")]).toEqual(["o"]);
});

it("plays like what's in it, and can be taken apart again", () => {
  const { graph, made: [id] } = stackRuns(row, allIn(row));
  expect(whole(graph)).toEqual([["a", "b", "c"], "open", 2]);
  expect(whole(graph)).toEqual(whole(row));
  const apart = takeApart(graph, id).graph;
  expect(apart.nodes.map(({ id, kind }) => [id, kind])).toEqual(row.nodes.map(({ id, kind }) => [id, kind]));
  expect(whole(apart)).toEqual(whole(row));
  const { graph: halves, ids } = cut(graph, id, [1]);
  expect(ids[0]).toBe("a");
  expect(itemsOf(nodeIn(halves, ids[1]))).toEqual(["b", "c"]);
  expect(whole(halves)).toEqual(whole(row));
});

it("keeps the order of linked Nodes when one is dropped on the other", () => {
  for (const [dragged, onto] of [["a", "b"], ["b", "a"]]) {
    for (const index of [0, 1]) {
      const { graph, id } = stackOnto(row, dragged, onto, index);
      expect(itemsOf(nodeIn(graph, id))).toEqual(["a", "b"]);
      expect(whole(graph)).toEqual(whole(row));
    }
  }
});

it("closes the gap that a Node leaves, and puts others where they're dropped", () => {
  const { graph, id } = stackOnto(graphOf("a", passage("a", "b"), passage("b", "c"), passage("c"), passage("x")), "b", "x", 0);
  expect(itemsOf(nodeIn(graph, id))).toEqual(["b", "x"]);
  expect(nodeIn(graph, "a")).toMatchObject({ next: "c" });
});

it("grows from a single Node", () => {
  const { graph, id } = stackMore(graphOf("a", passage("a", "b"), passage("b")), "a", newItem("effect"));
  expect(nodeIn(graph, id)).toMatchObject({ kind: "stack", items: [{ id: "a" }, { kind: "effect" }], next: "b" });
  expect(graph.start).toBe(id);
});

it("goes straight through an empty one, and survives those that lead to each other", () => {
  expect(whole(graphOf("s", stack("s", "t"), stack("t", "a"), passage("a")))).toEqual([["a"], "ended", 0]);
  expect(whole(graphOf("s", stack("s", "t"), stack("t", "s")))).toEqual([[], "ended", 0]);
});

it("shows the Check behind Effects in one", () => {
  const graph = graphOf("o", options("o", option("1", "s")), stack("s", "k", { kind: "effect", id: "e", mutations: [], signals: [] }), check("k", "o", "o"));
  expect(rules.look(beginning(0), graph).choices[0].check?.id).toBe("k");
  expect(stackRuns(graphOf("a", passage("a", "e"), effect("e")), new Set(["a", "e"])).made).toHaveLength(1);
  expect(whole(graphOf("s", stack("s", null, line("a"), line("b"))))[0]).toEqual(["a", "b"]);
});
