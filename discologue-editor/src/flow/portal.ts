import { freeSpot } from "../canvas/view";
import { type Position, newStoredId } from "../domain/schema";
import { START_WIDTH, after, before, outletAt, usualHeight } from "./layout";
import { type ExitNode, type Flow, type FlowNode, type PortalNode, type Source, type Target, KINDS, freeColor, link, nodeIn, retarget, targetOf } from "./model";

/** Tells the ends of one portal from those of others. Used again when there are more. */
const COLORS = ["#e58fc4", "#6fcfc0", "#e8a268", "#93aef2", "#c3cf6b", "#c79bf0"];
export const portalColor = (flow: Flow, node: PortalNode | ExitNode): string => {
  const exit = node.kind === "exit" ? node : nodeIn(flow, node.exit);
  return COLORS[(exit?.kind === "exit" ? exit.color : 0) % COLORS.length];
};

type HeightOf = (node: FlowNode) => number;
const rects = (flow: Flow, heightOf: HeightOf) => [
  { ...flow.startPosition, width: START_WIDTH, height: 44 },
  ...flow.nodes.map((node) => ({ ...node.position, width: KINDS[node.kind].width, height: heightOf(node) })),
];
const newExit = (flow: Flow, position: Position, next: Target): ExitNode => ({ kind: "exit", id: newStoredId(), position, color: freeColor(flow), next });
const newPortal = (exit: string, position: Position): PortalNode => ({ kind: "portal", id: newStoredId(), position, exit });
const size = (heightOf: HeightOf, node: FlowNode) => ({ width: KINDS.portal.width, height: heightOf(node) });

/**
 * A portal and its exit. Drawn out of an outlet, the exit leads to what that led to and is right before it.
 * Otherwise they start out next to each other. Gives the id of the end that someone probably goes on with.
 */
export function addPortal(flow: Flow, position: Position, from?: Source, heightOf: HeightOf = usualHeight): { flow: Flow; id: string } {
  const target = nodeIn(flow, from && targetOf(flow, from));
  const exit = newExit(flow, position, target?.id ?? null);
  const portal = newPortal(exit.id, position);
  const taken = [...rects(flow, heightOf), { ...position, ...size(heightOf, portal) }];
  const beside = { x: position.x + KINDS.portal.width + 60, y: position.y, ...size(heightOf, exit) };
  const placed = { ...exit, position: target ? before(target.position, taken, heightOf(exit)) : freeSpot(taken, beside, 20) };
  const added = { ...flow, nodes: [...flow.nodes, portal, placed] };
  return { flow: from ? link(added, from, portal.id) : added, id: target ? portal.id : exit.id };
}

/**
 * Has a link go through a portal instead. When another portal leads to the same node already, they share
 * its exit. Undefined when there's no link, or it leads into a portal as it is.
 */
export function linkToPortal(flow: Flow, source: Source, heightOf: HeightOf = usualHeight): { flow: Flow; id: string } | undefined {
  const target = nodeIn(flow, targetOf(flow, source));
  const from = nodeIn(flow, source.nodeId);
  // From an exit, it would lead back into it.
  if (!target || target.kind === "portal" || from?.kind === "exit") return undefined;
  const exit = flow.nodes.find((node) => node.kind === "exit" && node.next === target.id);
  const portal = newPortal(exit?.id ?? "", flow.startPosition);
  const { x, y } = flow.startPosition;
  const position = after(from ? outletAt(from, source.key, heightOf) : { x: x + START_WIDTH, y: y + 21 }, rects(flow, heightOf), heightOf(portal));
  if (!exit) return addPortal(flow, position, source, heightOf);
  return { flow: link({ ...flow, nodes: [...flow.nodes, { ...portal, position }] }, source, portal.id), id: portal.id };
}

/** Puts links where portals were. An exit goes with all of its portals, and with the last of them. */
export function closePortals(flow: Flow, ids: ReadonlySet<string>): Flow {
  const portals = flow.nodes.filter((node) => node.kind === "portal");
  const closing = new Map(portals.filter(({ id, exit }) => ids.has(id) || ids.has(exit)).map((portal) => [portal.id, portal]));
  const through = (target: Target): Target => {
    const seen = new Set<string>();
    let at = target;
    for (let portal = closing.get(at ?? ""); portal; portal = closing.get(at ?? "")) {
      // Round in a circle, it never led anywhere.
      if (seen.has(portal.id)) return null;
      seen.add(portal.id);
      const exit = nodeIn(flow, portal.exit);
      at = exit?.kind === "exit" ? exit.next : null;
    }
    return at;
  };
  const isGone = (node: FlowNode) => closing.has(node.id) ||
    (node.kind === "exit" && (ids.has(node.id) || (portals.some(({ exit }) => exit === node.id) && portals.every((portal) => portal.exit !== node.id || closing.has(portal.id)))));
  return { ...flow, start: through(flow.start), nodes: flow.nodes.filter((node) => !isGone(node)).map((node) => retarget(node, through)) };
}

/** The links that a step went along, when it went through portals. */
export function alongPortals(flow: Flow, source: Source): Source[] {
  const way = [source];
  for (;;) {
    const portal = nodeIn(flow, targetOf(flow, way.at(-1)!));
    if (portal?.kind !== "portal" || way.some(({ nodeId }) => nodeId === portal.exit)) return way;
    way.push({ nodeId: portal.exit, key: "next" });
  }
}
