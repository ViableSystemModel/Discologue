import type { Scene } from "./schema";

export const NODE_WIDTH = 420;

export function estimateNodeHeight(node: {
  options: ReadonlyArray<{
    condition?: unknown;
    mutations?: ReadonlyArray<unknown>;
    signals?: ReadonlyArray<unknown>;
    toneTag?: string;
  }>;
  skillCheck?: string;
}): number {
  const headerAndBody = 256 + (node.skillCheck ? 48 : 0);
  const optionsHeight =
    node.options.length === 0
      ? 68
      : node.options.reduce((sum, opt) => {
          const hasChips =
            Boolean(opt.condition) ||
            (opt.mutations?.length ?? 0) + (opt.signals?.length ?? 0) + (opt.toneTag ? 1 : 0) > 0;
          return sum + (hasChips ? 132 : 76);
        }, 24);
  return headerAndBody + optionsHeight;
}

/**
 * Clean left-to-right BFS layered layout so connected splines flow clearly
 * across the canvas without crossing into chaos.
 */
export function computeAutoLayout<Graph extends Pick<Scene, "nodes" | "startNodeId">>(graph: Graph): Graph {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const depths = new Map<string, number>();
  const queue: string[] = [];

  if (nodeMap.has(graph.startNodeId)) {
    depths.set(graph.startNodeId, 0);
    queue.push(graph.startNodeId);
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const currentDepth = depths.get(currentId) ?? 0;
    const node = nodeMap.get(currentId);
    if (!node) continue;

    for (const option of node.options) {
      if (option.targetId && nodeMap.has(option.targetId) && !depths.has(option.targetId)) {
        depths.set(option.targetId, currentDepth + 1);
        queue.push(option.targetId);
      }
    }
  }

  // Place any unreachable nodes in the rightmost column
  const maxDepth = depths.size > 0 ? Math.max(...depths.values()) : 0;
  for (const node of graph.nodes) {
    if (!depths.has(node.id)) {
      depths.set(node.id, maxDepth + 1);
    }
  }

  const columns = new Map<number, typeof graph.nodes>();
  for (const node of graph.nodes) {
    const d = depths.get(node.id) ?? 0;
    const list = columns.get(d) ? [...columns.get(d)!] : [];
    list.push(node);
    columns.set(d, list);
  }

  const HORIZONTAL_GAP = 160;
  const VERTICAL_GAP = 80;
  const START_X = 80;
  const CENTER_Y = 620;

  const positionMap = new Map<string, { x: number; y: number }>();

  for (const [colIndex, nodes] of columns.entries()) {
    const x = START_X + colIndex * (NODE_WIDTH + HORIZONTAL_GAP);
    const totalHeight =
      nodes.reduce((sum, n) => sum + estimateNodeHeight(n), 0) +
      Math.max(0, nodes.length - 1) * VERTICAL_GAP;
    let cursorY = CENTER_Y - totalHeight / 2;

    for (const node of nodes) {
      positionMap.set(node.id, { x: Math.round(x), y: Math.round(cursorY) });
      cursorY += estimateNodeHeight(node) + VERTICAL_GAP;
    }
  }

  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      position: positionMap.get(node.id) ?? node.position,
    })),
  };
}
