import { expect, it } from "vitest";
import { START_WIDTH, arrange } from "./layout";
import { nodeIn } from "./nodes";
import { linkToPortal } from "./portals";
import { check, graphOf, option, options, passage } from "./testing";

const placed = (graph: ReturnType<typeof graphOf>, height = 100) => {
  const arranged = arrange(graph, () => height);
  return (id: string) => nodeIn(arranged, id)!.position;
};

it("puts everything after what leads to it, and the start before all", () => {
  const graph = graphOf("a", passage("a", "k"), check("k", "won", "lost"), passage("won", "end"), passage("lost"), passage("end"));
  const { startPosition, nodes } = arrange(graph, () => 100);
  const [a, k, won, lost, end] = nodes.map(({ position }) => position);
  expect([startPosition.x + START_WIDTH < a.x, a.x < k.x, k.x < won.x, won.x === lost.x, won.x < end.x]).toEqual(Array(5).fill(true));
  expect(graph.nodes[0].position).toEqual({ x: 0, y: 0 });
});

it("isn't confused by what leads back, nor by what nothing leads to", () => {
  const at = placed(graphOf("a", passage("a", "o"), options("o", option("1", "b"), option("2", "o")), passage("b", "o"), passage("stray", "stray")));
  expect(at("a").x).toBeLessThan(at("o").x);
  expect(at("o").x).toBeLessThan(at("b").x);
  for (const id of ["a", "o", "b", "stray"]) expect([at(id).x, at(id).y].every(Number.isFinite)).toBe(true);
});

it("leaves the same gap between Nodes of any height", () => {
  const graph = graphOf("o", options("o", option("1", "a"), option("2", "b"), option("3", "c")), passage("a"), passage("b"), passage("c"));
  const heights: Record<string, number> = { a: 50, b: 300, c: 120 };
  const { nodes } = arrange(graph, ({ id }) => heights[id] ?? 100);
  const [a, b, c] = nodes.slice(1).map(({ position }) => position.y);
  expect(b - (a + 50)).toBe(c - (b + 300));
});

it("puts an exit right before what it leads to, on top of nothing", () => {
  const row = graphOf("a", passage("a", "o"), passage("b", "o"), options("o", option("1", "a"), option("2", "b")));
  const { nodes } = arrange(linkToPortal(row, { nodeId: "b", key: "next" })!.graph);
  const at = (test: (node: (typeof nodes)[number]) => boolean) => nodes.find(test)!.position;
  expect(at(({ kind }) => kind === "exit").x).toBeLessThan(at(({ id }) => id === "o").x);
  expect(at(({ kind }) => kind === "portal").x).toBeGreaterThan(at(({ id }) => id === "b").x);
  expect(new Set(nodes.map(({ position }) => JSON.stringify(position))).size).toBe(nodes.length);
});
