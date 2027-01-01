import { type Position, newStoredId } from "../domain/schema";
import { type EffectNode, type Flow, type FlowNode, type PassageNode, type StackItem, type StackNode, type Target, KINDS, nodeIn, outletsOf, retarget } from "./model";

/** Those with a single way out, so that a Stack never branches. */
type Stackable = PassageNode | EffectNode | StackNode;
export const isStackable = (node: FlowNode | undefined): node is Stackable =>
  node?.kind === "passage" || node?.kind === "effect" || node?.kind === "stack";

const asItem = ({ position: _, next: __, ...item }: PassageNode | EffectNode): StackItem => item as StackItem;
const itemsOf = (node: Stackable): ReadonlyArray<StackItem> => (node.kind === "stack" ? node.items : [asItem(node)]);
const nameOf = (node: Stackable) => (node.kind === "stack" ? node.name : undefined);

/** With every link leading where `to` says. */
const relink = (flow: Flow, to: (target: Target) => Target): Flow =>
  ({ ...flow, start: to(flow.start), nodes: flow.nodes.map((node) => retarget(node, to)) });

/** What's put in `flow` where `node` was. Links to it lead to the first of these. */
const replace = (flow: Flow, node: FlowNode, by: ReadonlyArray<FlowNode>): Flow => {
  const replaced = { ...flow, nodes: flow.nodes.flatMap((each) => (each.id === node.id ? by : [each])) };
  return by[0].id === node.id ? replaced : relink(replaced, (target) => (target === node.id ? by[0].id : target));
};

/** The same node as a Stack, so that more can go in. */
const asStack = (node: Stackable): StackNode => (node.kind === "stack" ? node
  : { kind: "stack", id: newStoredId(), position: node.position, items: itemsOf(node), next: node.next });

/**
 * Makes a Stack of each run of these nodes. In a run, each leads to the next and nothing else does, as
 * nothing can lead into the middle of a Stack. Gives the ids of the Stacks it made.
 */
export function stackRuns(flow: Flow, ids: ReadonlySet<string>): { flow: Flow; made: string[] } {
  const ways = new Map<string, number>();
  for (const target of [flow.start, ...flow.nodes.flatMap((node) => outletsOf(node).map((outlet) => outlet.target))]) {
    if (target !== null) ways.set(target, (ways.get(target) ?? 0) + 1);
  }
  const chosen = flow.nodes.filter((node): node is Stackable => ids.has(node.id) && isStackable(node));
  const after = new Map<string, Stackable>();
  for (const node of chosen) {
    const next = chosen.find(({ id }) => id === node.next);
    if (next && next !== node && ways.get(next.id) === 1) after.set(node.id, next);
  }
  const followers = new Set([...after.values()].map(({ id }) => id));
  const made: string[] = [];
  let result = flow;
  // Those that only lead round to each other have no first one, and stay as they are.
  for (const first of chosen.filter(({ id }) => after.has(id) && !followers.has(id))) {
    const run = [first];
    for (let next = after.get(first.id); next; next = after.get(next.id)) run.push(next);
    const stack: StackNode = { ...asStack(first), name: run.map(nameOf).find(Boolean), items: run.flatMap(itemsOf), next: run.at(-1)!.next };
    const gone = new Set(run.slice(1).map(({ id }) => id));
    result = replace({ ...result, nodes: result.nodes.filter(({ id }) => !gone.has(id)) }, first, [stack]);
    made.push(stack.id);
  }
  return { flow: result, made };
}

/** The ids of the nodes in the same run as this one, for when that's all someone selected. */
export function runAround(flow: Flow, id: string): Set<string> {
  const run = new Set([id]);
  const before = (at: string) => flow.nodes.find((node) => isStackable(node) && node.next === at && !run.has(node.id));
  for (let node = nodeIn(flow, id); isStackable(node); node = nodeIn(flow, node.next)) {
    if (run.has(node.id) && node.id !== id) break;
    run.add(node.id);
  }
  for (let node = before(id); node; node = before(node.id)) run.add(node.id);
  return run;
}

/** Where something lands in a node: linked ones keep their order, and others go where they're dropped. */
export function placeIn(flow: Flow, draggedId: string, ontoId: string, dropped: number): number {
  const [dragged, onto] = [nodeIn(flow, draggedId), nodeIn(flow, ontoId)];
  if (!isStackable(dragged) || !isStackable(onto)) return 0;
  const { length } = itemsOf(onto);
  return onto.next === draggedId ? length : dragged.next === ontoId ? 0 : Math.max(0, Math.min(dropped, length));
}

/** Takes a node out of where it was, and puts it in another. What led to it leads on to what came after it. */
export function stackOnto(flow: Flow, draggedId: string, ontoId: string, index: number): { flow: Flow; id: string } {
  const [dragged, onto] = [nodeIn(flow, draggedId), nodeIn(flow, ontoId)];
  if (!isStackable(dragged) || !isStackable(onto) || dragged === onto) return { flow, id: ontoId };
  const healed = relink(
    { ...flow, nodes: flow.nodes.filter(({ id }) => id !== draggedId) },
    (target) => (target === draggedId ? (dragged.next === draggedId ? null : dragged.next) : target),
  );
  const stack = asStack(nodeIn(healed, ontoId) as Stackable);
  const items = stack.items.toSpliced(placeIn(flow, draggedId, ontoId, index), 0, ...itemsOf(dragged));
  return { flow: replace(healed, onto, [{ ...stack, name: stack.name ?? nameOf(dragged), items }]), id: stack.id };
}

/** Another item at the end, which makes a Stack of a node that isn't one. */
export function stackMore(flow: Flow, id: string, item: StackItem): { flow: Flow; id: string } {
  const node = nodeIn(flow, id);
  if (!isStackable(node)) return { flow, id };
  const stack = asStack(node);
  return { flow: replace(flow, node, [{ ...stack, items: [...stack.items, item] }]), id: stack.id };
}

const GAP = 110;
/** Cuts a Stack before these items, and links the pieces. A piece with a single item is a node of its own. */
export function cut(flow: Flow, id: string, before: ReadonlyArray<number>): { flow: Flow; ids: string[] } {
  const stack = nodeIn(flow, id);
  const edges = stack?.kind === "stack" ? [0, ...before.filter((at) => at > 0 && at < stack.items.length), stack.items.length] : [];
  if (stack?.kind !== "stack" || stack.items.length === 0) return { flow, ids: [id] };
  let { x }: Position = stack.position;
  const pieces = edges.slice(1).map((end, index): Stackable => {
    const items = stack.items.slice(edges[index], end);
    const position = { x, y: stack.position.y };
    const piece: Stackable = items.length === 1 ? { ...items[0], position, next: null }
      : { kind: "stack", id: index === 0 ? id : newStoredId(), name: index === 0 ? stack.name : undefined, position, items, next: null };
    x += KINDS[piece.kind].width + GAP;
    return piece;
  });
  const linked = pieces.map((piece, index) => ({ ...piece, next: pieces[index + 1]?.id ?? stack.next }));
  return { flow: replace(flow, stack, linked), ids: pieces.map((piece) => piece.id) };
}
/** All of it as nodes of their own. */
export const takeApart = (flow: Flow, id: string) => {
  const stack = nodeIn(flow, id);
  return cut(flow, id, stack?.kind === "stack" ? stack.items.map((_, index) => index) : []);
};
