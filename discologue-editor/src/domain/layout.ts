import { type Position, type Scene, START_ID, beginningsOf, targetsOf } from "./schema";

export const NODE_WIDTH = 420;
export const START_WIDTH = 300;

const HORIZONTAL_GAP = 160;

/** Where the start of a Conversation is on the canvas. */
export function startPositionOf({ startPosition, startNodeId, nodes }: Pick<Scene, "nodes" | "startNodeId" | "startPosition">): Position {
  const { x, y } = nodes.find(({ id }) => id === startNodeId)?.position ?? { x: 0, y: 0 };
  return startPosition ?? { x: x - HORIZONTAL_GAP - START_WIDTH, y };
}

/** Keeps the start where people see it now, also when a change moves the Entry Point or picks another. */
export const withStartInPlace = <Graph extends Pick<Scene, "nodes" | "startNodeId" | "startPosition">>(graph: Graph): Graph =>
  graph.startPosition ? graph : { ...graph, startPosition: startPositionOf(graph) };

/**
 * Clean left-to-right BFS layered layout so connected splines flow clearly
 * across the canvas without crossing into chaos. Every column keeps the same gap between Passages,
 * whatever their heights. The start comes before the first column.
 */
export function computeAutoLayout<Graph extends Pick<Scene, "nodes" | "startNodeId" | "openings">>(
  graph: Graph,
  heightOf: (nodeId: string) => number,
): Graph & Pick<Scene, "startPosition"> {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const depths = new Map<string, number>();
  const queue: string[] = [];

  for (const id of beginningsOf(graph)) {
    if (!nodeMap.has(id) || depths.has(id)) continue;
    depths.set(id, 0);
    queue.push(id);
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const currentDepth = depths.get(currentId) ?? 0;
    const node = nodeMap.get(currentId);
    if (!node) continue;

    for (const targetId of targetsOf(node)) {
      if (nodeMap.has(targetId) && !depths.has(targetId)) {
        depths.set(targetId, currentDepth + 1);
        queue.push(targetId);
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

  const VERTICAL_GAP = 80;
  const START_X = 80;
  const CENTER_Y = 620;

  const positionMap = new Map<string, { x: number; y: number }>();

  for (const [colIndex, nodes] of columns.entries()) {
    const x = START_X + colIndex * (NODE_WIDTH + HORIZONTAL_GAP);
    const totalHeight =
      nodes.reduce((sum, n) => sum + heightOf(n.id), 0) +
      Math.max(0, nodes.length - 1) * VERTICAL_GAP;
    let cursorY = CENTER_Y - totalHeight / 2;

    for (const node of nodes) {
      positionMap.set(node.id, { x: Math.round(x), y: Math.round(cursorY) });
      cursorY += heightOf(node.id) + VERTICAL_GAP;
    }
  }

  return {
    ...graph,
    startPosition: { x: START_X - HORIZONTAL_GAP - START_WIDTH, y: Math.round(CENTER_Y - heightOf(START_ID) / 2) },
    nodes: graph.nodes.map((node) => ({
      ...node,
      position: positionMap.get(node.id) ?? node.position,
    })),
  };
}
