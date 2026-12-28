import { describe, expect, it } from "vitest";
import { computeAutoLayout, NODE_WIDTH } from "./layout";
import type { ConversationGraph, PassageNode } from "./schema";

const node = (id: string, targetId: string | null = null): PassageNode => ({
  id, title: id, voiceId: "spk", text: "", position: { x: -1, y: -1 },
  options: targetId ? [{ id: `o-${id}`, text: "next", targetId, mutations: [], signals: [] }] : [],
});

const graph = (nodes: PassageNode[]): ConversationGraph => ({
  schemaVersion: 2, title: "Test", subtitle: "", branch: "", revision: "1",
  startNodeId: "a", stateSchema: [], voices: [], nodes,
});

describe("computeAutoLayout", () => {
  it("places connected nodes in increasing BFS columns", () => {
    const input = graph([node("a", "b"), node("b", "c"), node("c")]);
    const output = computeAutoLayout(input);

    expect(output.nodes.map(({ position }) => position.x)).toEqual([80, 80 + NODE_WIDTH + 160, 80 + 2 * (NODE_WIDTH + 160)]);
    expect(input.nodes[0].position).toEqual({ x: -1, y: -1 });
  });

  it("places unreachable nodes after the reachable columns", () => {
    const output = computeAutoLayout(graph([node("a"), node("orphan")]));
    expect(output.nodes[1].position.x).toBe(80 + NODE_WIDTH + 160);
  });
});
