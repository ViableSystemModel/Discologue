import { freeSpot } from "../canvas/view";
import { START_WIDTH, after, before, outletAt, usualHeight } from "./layout";
import { type Source, KINDS, freeColor, link, nodeIn, retarget, targetOf } from "./nodes";
import { type ExitNode, type Graph, type GraphNode, type PortalNode, type Position, type Target, newStoredId } from "./schema";

/** Tells the ends of one portal from those of others. Used again when there are more. */
const COLORS = ["#e58fc4", "#6fcfc0", "#e8a268", "#93aef2", "#c3cf6b", "#c79bf0"];
export const portalColor = (graph: Graph, node: PortalNode | ExitNode): string => {
  const exit = node.kind === "exit" ? node : nodeIn(graph, node.exit);
  return COLORS[(exit?.kind === "exit" ? exit.color : 0) % COLORS.length];
};

type HeightOf = (node: GraphNode) => number;
const rects = (graph: Graph, heightOf: HeightOf) => [
  { ...graph.startPosition, width: START_WIDTH, height: 44 },
  ...graph.nodes.map((node) => ({ ...node.position, width: KINDS[node.kind].width, height: heightOf(node) })),
];
const newExit = (graph: Graph, position: Position, next: Target): ExitNode => ({ kind: "exit", id: newStoredId(), position, color: freeColor(graph), next });
const newPortal = (exit: string, position: Position): PortalNode => ({ kind: "portal", id: newStoredId(), position, exit });
const size = (heightOf: HeightOf, node: GraphNode) => ({ width: KINDS.portal.width, height: heightOf(node) });

/**
 * A portal and its exit. Drawn out of an outlet, the exit leads to what that led to and is right before it.
 * Otherwise they start out next to each other. Gives the id of the end that someone probably goes on with.
 */
export function addPortal<G extends Graph>(graph: G, position: Position, from?: Source, heightOf: HeightOf = usualHeight): { graph: G; id: string } {
  const target = nodeIn(graph, from && targetOf(graph, from));
  const exit = newExit(graph, position, target?.id ?? null);
  const portal = newPortal(exit.id, position);
  const taken = [...rects(graph, heightOf), { ...position, ...size(heightOf, portal) }];
  const beside = { x: position.x + KINDS.portal.width + 60, y: position.y, ...size(heightOf, exit) };
  const placed = { ...exit, position: target ? before(target.position, taken, heightOf(exit)) : freeSpot(taken, beside, 20) };
  const added = { ...graph, nodes: [...graph.nodes, portal, placed] };
  return { graph: from ? link(added, from, portal.id) : added, id: target ? portal.id : exit.id };
}

/**
 * Has a link go through a portal instead. When another portal leads to the same node already, they share
 * its exit. Undefined when there's no link, or it leads into a portal as it is.
 */
export function linkToPortal<G extends Graph>(graph: G, source: Source, heightOf: HeightOf = usualHeight): { graph: G; id: string } | undefined {
  const target = nodeIn(graph, targetOf(graph, source));
  const from = nodeIn(graph, source.nodeId);
  // From an exit, it would lead back into it.
  if (!target || target.kind === "portal" || from?.kind === "exit") return undefined;
  const exit = graph.nodes.find((node) => node.kind === "exit" && node.next === target.id);
  const portal = newPortal(exit?.id ?? "", graph.startPosition);
  const { x, y } = graph.startPosition;
  const position = after(from ? outletAt(from, source.key, heightOf) : { x: x + START_WIDTH, y: y + 21 }, rects(graph, heightOf), heightOf(portal));
  if (!exit) return addPortal(graph, position, source, heightOf);
  return { graph: link({ ...graph, nodes: [...graph.nodes, { ...portal, position }] }, source, portal.id), id: portal.id };
}

/** Puts links where portals were. An exit goes with all of its portals, and with the last of them. */
export function closePortals<G extends Graph>(graph: G, ids: ReadonlySet<string>): G {
  const portals = graph.nodes.filter((node) => node.kind === "portal");
  const closing = new Map(portals.filter(({ id, exit }) => ids.has(id) || ids.has(exit)).map((portal) => [portal.id, portal]));
  const through = (target: Target): Target => {
    const seen = new Set<string>();
    let at = target;
    for (let portal = closing.get(at ?? ""); portal; portal = closing.get(at ?? "")) {
      // Round in a circle, it never led anywhere.
      if (seen.has(portal.id)) return null;
      seen.add(portal.id);
      const exit = nodeIn(graph, portal.exit);
      at = exit?.kind === "exit" ? exit.next : null;
    }
    return at;
  };
  const isGone = (node: GraphNode) => closing.has(node.id) ||
    (node.kind === "exit" && (ids.has(node.id) || (portals.some(({ exit }) => exit === node.id) && portals.every((portal) => portal.exit !== node.id || closing.has(portal.id)))));
  return { ...graph, start: through(graph.start), nodes: graph.nodes.filter((node) => !isGone(node)).map((node) => retarget(node, through)) };
}

/** The links that a step went along, when it went through portals. */
export function alongPortals(graph: Graph, source: Source): Source[] {
  const way = [source];
  for (;;) {
    const portal = nodeIn(graph, targetOf(graph, way.at(-1)!));
    if (portal?.kind !== "portal" || way.some(({ nodeId }) => nodeId === portal.exit)) return way;
    way.push({ nodeId: portal.exit, key: "next" });
  }
}
