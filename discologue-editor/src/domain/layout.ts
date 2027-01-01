import { freeSpot } from "../canvas/view";
import { KINDS, nodeIn, outletsOf } from "./nodes";
import type { ExitNode, Graph, GraphNode, Position } from "./schema";

/** About how wide most are, for a new one that could be of any kind. */
export const NODE_WIDTH = KINDS.passage.width;
export const START_WIDTH = 150;
const [COLUMN_GAP, ROW_GAP] = [110, 44];

const linesOf = (text: string) => Math.max(1, Math.min(5, Math.ceil(text.length / 34)));
/** About how tall a Node is, for before it has been drawn. */
export function usualHeight(node: GraphNode): number {
  switch (node.kind) {
    case "passage": return 52 + linesOf(node.text) * 26 + (node.next === null ? 24 : 0);
    case "options": return 60 + node.options.length * 64;
    case "check": return 190;
    case "branch": return 90 + node.cases.length * 62;
    case "sequence": return 90 + node.turns.length * 38;
    case "effect": return 80 + (node.mutations.length + node.signals.length) * 26;
    case "portal": case "exit": return 42;
    case "stack": return node.items.reduce((sum, item) => sum + (item.kind === "passage" ? 44 + linesOf(item.text) * 25 : 24 + (item.mutations.length + item.signals.length) * 26), 0);
  }
}

type Placed = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
const [PORTAL_GAP, ROOM] = [56, 14];
const HIGH = 1e6;
const portalAt = (wanted: Position, taken: ReadonlyArray<Placed>, height: number): Position => {
  const { x, y } = freeSpot(taken, { ...wanted, width: KINDS.portal.width, height }, ROOM);
  return { x: Math.round(x), y: Math.round(y) };
};
/** For an exit: right before what it leads to, or as near to that as there's room, but never past it. */
export const before = (target: Position, taken: ReadonlyArray<Placed>, height: number): Position =>
  portalAt({ x: target.x - KINDS.exit.width - PORTAL_GAP, y: target.y }, [...taken, { x: target.x - 16, y: target.y - HIGH, width: HIGH, height: 2 * HIGH }], height);
/** For a portal: right after the outlet that leads into it, and never before it. */
export const after = (outlet: Position, taken: ReadonlyArray<Placed>, height: number): Position =>
  portalAt({ x: outlet.x + PORTAL_GAP, y: outlet.y - height / 2 }, [...taken, { x: outlet.x - HIGH, y: outlet.y - HIGH, width: HIGH + 16, height: 2 * HIGH }], height);

/** About where an outlet is on the canvas. */
export function outletAt(node: GraphNode, key: string, heightOf: (node: GraphNode) => number, { x, y }: Position = node.position): Position {
  const outlets = outletsOf(node);
  const height = heightOf(node);
  const index = outlets.findIndex((outlet) => outlet.key === key);
  // That of a Stack is next to the last thing in it.
  const down = node.kind === "stack" ? Math.max(height / 2, height - 40) : (height * (index + 1)) / (outlets.length + 1);
  return { x: x + KINDS[node.kind].width, y: y + down };
}

/**
 * Left to right, with everything after whatever leads to it. Links that lead back, as to a hub, don't
 * count for that. In each column, nodes are about as high as what leads to them. What's only reached by a
 * portal starts over below the rest, and each exit is right before what it leads to. Portals
 * are right after what leads into them.
 */
export function arrange<G extends Graph>(whole: G, heightOf: (node: GraphNode) => number = usualHeight): G {
  const exits = whole.nodes.filter((node): node is ExitNode => node.kind === "exit");
  const portals = whole.nodes.flatMap((node) => {
    const from = node.kind === "portal" ? whole.nodes.find((other) => outletsOf(other).some(({ target }) => target === node.id)) : undefined;
    return from && from.kind !== "exit" ? [{ node, from, key: outletsOf(from).find(({ target }) => target === node.id)!.key }] : [];
  });
  const apart = new Set<GraphNode>([...exits, ...portals.map(({ node }) => node)]);
  const graph = { ...whole, nodes: whole.nodes.filter((node) => !apart.has(node)) };
  const column = new Map<string, number>();
  const into = new Map<string, string[]>();
  const order: GraphNode[] = [];
  const state = new Map<string, "open" | "done">();
  // The reverse of the order in which a depth-first walk leaves them has everything after what leads to it.
  const visit = (node: GraphNode) => {
    state.set(node.id, "open");
    for (const { target } of outletsOf(node).toReversed()) {
      const next = nodeIn(graph, target);
      if (!next || state.get(next.id) === "open") continue;
      if (!state.has(next.id)) visit(next);
      into.set(next.id, [...into.get(next.id) ?? [], node.id]);
    }
    state.set(node.id, "done");
    order.unshift(node);
  };
  const first = nodeIn(graph, graph.start);
  const roots = [...(first ? [first] : []), ...graph.nodes];
  const strays = new Set<string>();
  for (const root of roots) {
    if (state.has(root.id)) continue;
    const before = new Set(state.keys());
    visit(root);
    if (root !== first) for (const id of state.keys()) if (!before.has(id)) strays.add(id);
  }

  const columns: GraphNode[][] = [];
  for (const node of order) {
    const at = Math.max(-1, ...(into.get(node.id) ?? []).filter((id) => strays.has(id) === strays.has(node.id)).map((id) => column.get(id) ?? -1)) + 1;
    column.set(node.id, at);
    (columns[at] ??= []).push(node);
  }

  const placed = new Map<string, Position>();
  const middle = (node: GraphNode) => {
    const from = (into.get(node.id) ?? []).flatMap((id) => {
      const [position, source] = [placed.get(id), nodeIn(graph, id)];
      if (!position || !source) return [];
      return [outletAt(source, outletsOf(source).find(({ target }) => target === node.id)!.key, heightOf, position).y];
    });
    return from.length > 0 ? from.reduce((sum, y) => sum + y, 0) / from.length : 0;
  };
  let x = START_WIDTH + COLUMN_GAP;
  for (const nodes of columns) {
    const wanted = nodes.map((node) => ({ node, middle: strays.has(node.id) ? Infinity : middle(node), height: heightOf(node) })).sort((a, b) => a.middle - b.middle);
    const known = wanted.filter((each) => Number.isFinite(each.middle));
    const total = wanted.reduce((sum, { height }) => sum + height + ROW_GAP, -ROW_GAP);
    const centre = known.length > 0 ? known.reduce((sum, each) => sum + each.middle, 0) / known.length : 0;
    let y = centre - total / 2;
    for (const { node, height } of wanted) {
      placed.set(node.id, { x, y: Math.round(y) });
      y += height + ROW_GAP;
    }
    x += Math.max(...nodes.map((node) => KINDS[node.kind].width)) + COLUMN_GAP;
  }
  const startPosition = { x: 0, y: first ? placed.get(first.id)!.y : 0 };
  const taken: Placed[] = [
    { ...startPosition, width: START_WIDTH, height: 44 },
    ...graph.nodes.map((node) => ({ ...placed.get(node.id)!, width: KINDS[node.kind].width, height: heightOf(node) })),
  ];
  for (const { node, from, key } of portals) {
    const position = after(outletAt(from, key, heightOf, placed.get(from.id)), taken, heightOf(node));
    placed.set(node.id, position);
    taken.push({ ...position, width: KINDS.portal.width, height: heightOf(node) });
  }
  for (const exit of exits) {
    const target = nodeIn(whole, exit.next);
    const height = heightOf(exit);
    // Those that lead nowhere yet are all at the bottom.
    const position = target && placed.has(target.id) ? before(placed.get(target.id)!, taken, height)
      : freeSpot(taken, { x: 0, y: Math.max(...taken.map((each) => each.y + each.height)) + ROW_GAP, width: KINDS.exit.width, height }, 20);
    placed.set(exit.id, position);
    taken.push({ ...position, width: KINDS.exit.width, height });
  }
  return { ...whole, startPosition, nodes: whole.nodes.map((node) => ({ ...node, position: placed.get(node.id)! })) };
}
