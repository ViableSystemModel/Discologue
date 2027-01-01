import { expect, it } from "vitest";
import { addNode, copyNodes, link, nodeIn, outletsOf, removeNodes, unfolded } from "./nodes";
import { branch, check, graphOf, line, option, options, passage, stack } from "./testing";

const position = { x: 5, y: 5 };

it("puts a new Node between an outlet and what it led to", () => {
  const { graph, id } = addNode(graphOf("a", passage("a", "b"), passage("b")), "check", position, { nodeId: "a", key: "next" });
  expect(nodeIn(graph, "a")).toMatchObject({ next: id });
  expect(outletsOf(nodeIn(graph, id)!).map(({ target }) => target)).toEqual(["b", "b"]);
});

it("links one outlet and no other", () => {
  const graph = graphOf(null, options("o", option("1", "x"), option("2", "y")), check("k", "x", "x"), passage("x"), passage("y"));
  expect(link(graph, { nodeId: "o", key: "2" }, "o").nodes[0]).toMatchObject({ options: [{ next: "x" }, { next: "o" }] });
  expect(link(graph, { nodeId: "k", key: "failure" }, null).nodes[1]).toMatchObject({ success: "x", failure: null });
  expect(link(graph, { nodeId: null, key: "next" }, "y").start).toBe("y");
});

it("leaves no link to what was deleted", () => {
  const after = removeNodes(graphOf("a", passage("a", "b"), passage("b", "a")), new Set(["a"]));
  expect(after).toMatchObject({ start: null, nodes: [{ id: "b", next: null }] });
});

it("copies links and Conditions between what's copied, with Check codes of their own", () => {
  const graph = graphOf("r", branch("r", "a", { id: "c", condition: { kind: "check", checkId: "k", result: "failed" }, next: "k" }), check("k"), passage("a"));
  const [copy, copiedCheck] = copyNodes(graph.nodes.slice(0, 2), graph, position);
  expect(copy).toMatchObject({ cases: [{ condition: { checkId: copiedCheck.id }, next: copiedCheck.id }], otherwise: "a", position });
  expect(copiedCheck).toMatchObject({ code: "k2" });
  const ids = [copy, copiedCheck, ...(copy.kind === "branch" ? copy.cases : [])].map(({ id }) => id);
  expect(new Set([...ids, "r", "k", "c"]).size).toBe(6);
});

it("gives what's in a copied Stack ids of its own", () => {
  const graph = graphOf("s", stack("s", null, line("a"), line("b")));
  const all = unfolded({ ...graph, nodes: [...graph.nodes, ...copyNodes(graph.nodes, graph, position)] }).graph.nodes.map(({ id }) => id);
  expect(new Set(all).size).toBe(4);
});
