import { describe, expect, it } from "vitest";
import { computeAutoLayout, NODE_WIDTH, START_WIDTH, startPositionOf } from "./layout";
import type { ConversationGraph, PassageNode } from "./schema";

const node = (id: string, targetId: string | null = null): PassageNode => ({
  id, title: id, voiceId: "spk", text: "", position: { x: -1, y: -1 },
  options: targetId ? [{ id: `o-${id}`, text: "next", targetId, mutations: [], signals: [] }] : [],
});

const graph = (nodes: PassageNode[]): ConversationGraph => ({
  schemaVersion: 6, id: "1", deletedPassages: [], deletedChecks: [], damagedTexts: [], title: "Test", identifier: "test", subtitle: "",
  startNodeId: "a", stateVariables: [], voices: [], nodes,
});

describe("computeAutoLayout", () => {
  it("places connected nodes in increasing BFS columns", () => {
    const input = graph([node("a", "b"), node("b", "c"), node("c")]);
    const output = computeAutoLayout(input, () => 100);

    expect(output.nodes.map(({ position }) => position.x)).toEqual([80, 80 + NODE_WIDTH + 160, 80 + 2 * (NODE_WIDTH + 160)]);
    expect(input.nodes[0].position).toEqual({ x: -1, y: -1 });
  });

  it("follows both outcomes of a Check", () => {
    const nothing = { mutations: [], signals: [] };
    const check = { id: "c", name: "try", voiceId: "spk", difficulty: 1, success: nothing, failure: nothing, failureTargetId: "c" };
    const start = { ...node("a", "b"), options: [{ ...node("a", "b").options[0], check }] };
    const [, b, c, orphan] = computeAutoLayout(graph([start, node("b"), node("c"), node("orphan")]), () => 100).nodes;
    expect(c.position.x).toBe(b.position.x);
    expect(orphan.position.x).toBeGreaterThan(c.position.x);
  });

  it("follows failure from a Passage, but not from a Passive one on a Response Option", () => {
    const nothing = { mutations: [], signals: [] };
    const check = { id: "c", name: "try", passive: true, voiceId: "spk", difficulty: 1, success: nothing, failure: nothing, failureTargetId: "c" };
    const xs = (start: PassageNode) => computeAutoLayout(graph([start, node("b"), node("c")]), () => 100).nodes.map(({ position }) => position.x);
    const [, b, c] = xs({ ...node("a", "b"), check });
    expect(c).toBe(b);
    const [, d, e] = xs({ ...node("a", "b"), options: [{ ...node("a", "b").options[0], check }] });
    expect(e).toBeGreaterThan(d);
  });

  it("isn't confused by Passages that lead back to themselves", () => {
    const twice = { ...node("a", "a"), options: [...node("a", "a").options, { ...node("a", "b").options[0], id: "o2" }] };
    const looping = computeAutoLayout(graph([twice, node("b", "b"), node("orphan", "orphan")]), () => 100);
    const straight = computeAutoLayout(graph([node("a", "b"), node("b"), node("orphan")]), () => 100);
    expect(looping.nodes.map(({ position }) => position)).toEqual(straight.nodes.map(({ position }) => position));
  });

  it("places unreachable nodes after the reachable columns", () => {
    const output = computeAutoLayout(graph([node("a"), node("orphan")]), () => 100);
    expect(output.nodes[1].position.x).toBe(80 + NODE_WIDTH + 160);
  });

  it("puts the start before the first column, with every Passage it can begin with in that", () => {
    const openings = [{ id: "1", condition: { kind: "check" as const, checkId: "c", result: "failed" as const }, targetId: "c" }, { id: "2", targetId: "b" }];
    const { startPosition, nodes: [a, b, c] } = computeAutoLayout({ ...graph([node("a"), node("b"), node("c")]), openings }, () => 100);
    expect(a.position.x).toBe(c.position.x);
    expect(b.position.x).toBeGreaterThan(a.position.x);
    expect(startPosition!.x + START_WIDTH).toBeLessThan(a.position.x);
  });

  it("has the start beside the Entry Point until someone moves it", () => {
    const unmoved = graph([node("b"), { ...node("a"), position: { x: 1000, y: 50 } }]);
    expect(startPositionOf(unmoved)).toEqual({ x: 1000 - 160 - START_WIDTH, y: 50 });
    expect(startPositionOf({ ...unmoved, startPosition: { x: 3, y: 4 } })).toEqual({ x: 3, y: 4 });
  });

  it("leaves the same gap between Passages of any height", () => {
    const heights: Record<string, number> = { a: 100, b: 380, c: 150 };
    const start = { ...node("a", "b"), options: [...node("a", "b").options, { ...node("a", "c").options[0], id: "o2" }] };
    const [, b, c] = computeAutoLayout(graph([start, node("b"), node("c")]), (id) => heights[id]).nodes;
    expect(b.position.x).toBe(c.position.x);
    expect(c.position.y - (b.position.y + 380)).toBe(80);
  });
});
