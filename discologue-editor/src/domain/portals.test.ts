import { expect, it } from "vitest";
import { beginning } from "../playtest/rules";
import { loadRules } from "../playtest/testing";
import { copyNodes, nodeIn, removeNodes } from "./nodes";
import { addPortal, alongPortals, closePortals, linkToPortal } from "./portals";
import type { ConversationGraph, GraphNode, Kind } from "./schema";
import { exit, graphOf, option, options, passage, portal } from "./testing";

const { look } = await loadRules();
const position = { x: 0, y: 0 };
const next = (nodeId: string) => ({ nodeId, key: "next" });
const ofKind = <K extends Kind>(graph: ConversationGraph, kind: K) => graph.nodes.filter((node): node is Extract<GraphNode, { kind: K }> => node.kind === kind);
const row = graphOf("a", passage("a", "o"), passage("b", "o"), options("o", option("1", "a"), option("2", "b"), option("3")));
const began = (graph: ConversationGraph) => { const now = look(beginning(0), graph); return [now.standing, now.line?.id, now.options?.id, now.choices.length]; };

it("comes as a pair, between a link and what it led to, or on its own", () => {
  const { graph, id } = addPortal(row, position, next("a"));
  const [entrance, out] = graph.nodes.slice(-2);
  expect([entrance.kind, out.kind, id]).toEqual(["portal", "exit", entrance.id]);
  expect(nodeIn(graph, "a")).toMatchObject({ next: entrance.id });
  expect(entrance).toMatchObject({ exit: out.id });
  expect(out).toMatchObject({ next: "o" });
  const alone = addPortal(row, position);
  expect(alone.graph.nodes.slice(-2).map(({ kind }) => kind)).toEqual(["portal", "exit"]);
  expect(nodeIn(alone.graph, alone.id)).toMatchObject({ kind: "exit", next: null });
});

it("plays like links, also right from a line to its Options, and turns back into them", () => {
  const first = linkToPortal(row, next("a"))!;
  const { graph, id } = linkToPortal(first.graph, next("b"))!;
  expect([ofKind(graph, "portal").length, ofKind(graph, "exit").length]).toEqual([2, 1]);
  expect(began(graph)).toEqual(["open", "a", "o", 3]);
  expect(began(graph)).toEqual(began(row));
  expect(linkToPortal(graph, next("a"))).toBeUndefined();
  expect(alongPortals(graph, next("b"))).toEqual([next("b"), next(ofKind(graph, "exit")[0].id)]);
  const one = closePortals(graph, new Set([id]));
  expect(nodeIn(one, "b")).toMatchObject({ next: "o" });
  expect(ofKind(one, "exit")).toHaveLength(1);
  expect(closePortals(graph, new Set([ofKind(graph, "exit")[0].id])).nodes).toEqual(row.nodes);
});

it("never leaves one end without the other", () => {
  const { graph, id } = linkToPortal(row, next("a"))!;
  const [out] = ofKind(graph, "exit");
  for (const gone of [id, out.id]) expect(removeNodes(graph, new Set([gone])).nodes.map(({ kind }) => kind)).toEqual(["passage", "passage", "options"]);
  // Copied alone, it leads to the same exit. Together, they're a pair of their own.
  expect(copyNodes([nodeIn(graph, id)!], graph, position)).toMatchObject([{ kind: "portal", exit: out.id }]);
  expect(copyNodes([out], graph, position)).toEqual([]);
  const [entrance, other] = copyNodes([nodeIn(graph, id)!, out], graph, position);
  expect(entrance).toMatchObject({ exit: other.id });
  expect(other).toMatchObject({ kind: "exit", color: 1, next: "o" });
});

it("ends when portals only lead to each other, or their exit is gone", () => {
  const round = graphOf("p", portal("p", "x"), exit("x", "p"));
  expect(began(round)[0]).toBe("ended");
  expect(closePortals(round, new Set(["x"]))).toMatchObject({ start: null, nodes: [] });
  expect(began(graphOf("p", portal("p", "gone")))[0]).toBe("ended");
});
