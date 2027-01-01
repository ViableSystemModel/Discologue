import type { Position } from "../domain/schema";
import { type Flow, type FlowNode, KINDS, nodeIn, outletsOf } from "./model";

export const START_WIDTH = 150;
const [COLUMN_GAP, ROW_GAP] = [110, 44];

/** About how tall a node is, for before it has been drawn. */
export function usualHeight(node: FlowNode): number {
  switch (node.kind) {
    case "passage": return 190;
    case "options": return 60 + node.options.length * 64;
    case "check": return 190;
    case "branch": return 90 + node.cases.length * 62;
    case "sequence": return 90 + node.turns.length * 38;
    case "effect": return 80 + (node.mutations.length + node.signals.length) * 26;
    case "stack": return 30 + node.items.reduce((sum, item) => sum + (item.kind === "passage" ? 110 : 24 + (item.mutations.length + item.signals.length) * 26), 0);
  }
}

/**
 * Left to right, with everything after whatever leads to it. Links that lead back, as to a hub, don't
 * count for that. In each column, nodes are about as high as what leads to them.
 */
export function arrange(flow: Flow, heightOf: (node: FlowNode) => number = usualHeight): Flow {
  const column = new Map<string, number>();
  const into = new Map<string, string[]>();
  const order: FlowNode[] = [];
  const state = new Map<string, "open" | "done">();
  // The reverse of the order in which a depth-first walk leaves them has everything after what leads to it.
  const visit = (node: FlowNode) => {
    state.set(node.id, "open");
    for (const { target } of outletsOf(node).toReversed()) {
      const next = nodeIn(flow, target);
      if (!next || state.get(next.id) === "open") continue;
      if (!state.has(next.id)) visit(next);
      into.set(next.id, [...into.get(next.id) ?? [], node.id]);
    }
    state.set(node.id, "done");
    order.unshift(node);
  };
  const first = nodeIn(flow, flow.start);
  const roots = [...(first ? [first] : []), ...flow.nodes];
  const strays = new Set<string>();
  for (const root of roots) {
    if (state.has(root.id)) continue;
    const before = new Set(state.keys());
    visit(root);
    if (root !== first) for (const id of state.keys()) if (!before.has(id)) strays.add(id);
  }

  const columns: FlowNode[][] = [];
  for (const node of order) {
    const at = Math.max(-1, ...(into.get(node.id) ?? []).filter((id) => strays.has(id) === strays.has(node.id)).map((id) => column.get(id) ?? -1)) + 1;
    column.set(node.id, at);
    (columns[at] ??= []).push(node);
  }

  const placed = new Map<string, Position>();
  const middle = (node: FlowNode) => {
    const from = (into.get(node.id) ?? []).flatMap((id) => {
      const [position, source] = [placed.get(id), nodeIn(flow, id)];
      if (!position || !source) return [];
      const outlets = outletsOf(source);
      const index = outlets.findIndex(({ target }) => target === node.id);
      return [position.y + (heightOf(source) * (index + 1)) / (outlets.length + 1)];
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
  return { ...flow, startPosition: { x: 0, y: first ? placed.get(first.id)!.y : 0 }, nodes: flow.nodes.map((node) => ({ ...node, position: placed.get(node.id)! })) };
}
