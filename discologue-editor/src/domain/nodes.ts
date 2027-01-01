import {
  type Case, type CheckNode, type ConditionExpr, type EffectNode, type Graph, type GraphNode, type Kind, type PassageNode, type PlayedNode, type Position,
  type ResponseOption, type StackItem, type StateMutation, type Target, type Turn, checksOf, newStoredId,
} from "./schema";
import { freeName } from "./checks";

/** What can be done with the Nodes of a Conversation. None of these change what they're given. */

export const KINDS: Record<Kind, { label: string; hint: string; width: number; color: string }> = {
  passage: { label: "Passage", hint: "One line from a Voice", width: 360, color: "var(--color-bone-300)" },
  options: { label: "Options", hint: "What the player can say", width: 360, color: "var(--color-brass-400)" },
  check: { label: "Check", hint: "The game decides: success or failure", width: 270, color: "var(--color-vermilion-400)" },
  branch: { label: "Branch", hint: "The first Condition that’s met decides", width: 320, color: "var(--color-violet-400)" },
  sequence: { label: "Sequence", hint: "Another way each time it’s reached", width: 240, color: "var(--valid-fg)" },
  effect: { label: "Effect", hint: "Changes state, sends Signals", width: 280, color: "var(--color-blue-400)" },
  stack: { label: "Stack", hint: "Passages and Effects in a row", width: 360, color: "var(--color-bone-300)" },
  portal: { label: "Portal", hint: "Goes on elsewhere, without a long link", width: 200, color: "var(--color-bone-200)" },
  exit: { label: "Portal exit", hint: "Where its portals lead", width: 200, color: "var(--color-bone-200)" },
};
/** What can be added. A portal comes with its exit. */
export const KIND_ORDER = ["passage", "options", "check", "branch", "sequence", "effect", "stack", "portal"] as const satisfies ReadonlyArray<Kind>;
export type Addable = (typeof KIND_ORDER)[number];

/** Where a playthrough waits for the player or the game. It goes through all the others by itself. */
export const isStop = (node: GraphNode) => node.kind === "passage" || node.kind === "options";

// ---- Outlets ----

/** The outlet of the start goes by this, as do those of Passages, Effects, Stacks and exits, which have only one. */
export const NEXT = "next";
export const OTHERWISE = "otherwise";

export type Outlet = { readonly key: string; readonly target: Target; readonly label: string };

const short = (text: string, length = 32) => {
  const line = text.replace(/\s+/g, " ").trim();
  return [...line].length > length ? `${[...line].slice(0, length - 1).join("").trimEnd()}…` : line;
};
export const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** Everything a Node can lead to, from top to bottom. */
export function outletsOf(node: GraphNode): Outlet[] {
  switch (node.kind) {
    case "passage": case "effect": case "stack": case "exit": return [{ key: NEXT, target: node.next, label: "Next" }];
    case "options": return node.options.map(({ id, text, next }, index) => ({ key: id, target: next, label: short(text) || `Option ${index + 1}` }));
    case "check": return [{ key: "success", target: node.success, label: "Success" }, { key: "failure", target: node.failure, label: "Failure" }];
    case "branch": return [
      ...node.cases.map(({ id, next }, index) => ({ key: id, target: next, label: `Case ${index + 1}` })),
      { key: OTHERWISE, target: node.otherwise, label: "Otherwise" },
    ];
    case "sequence": return node.turns.map(({ id, next }, index) => ({ key: id, target: next, label: `${ordinal(index + 1)} time` }));
    case "portal": return [];
  }
}

/** The node with every outlet leading where `to` says. */
export function retarget<N extends GraphNode>(node: N, to: (target: Target, key: string) => Target): N;
export function retarget(node: GraphNode, to: (target: Target, key: string) => Target): GraphNode {
  const each = <Part extends { readonly id: string; readonly next: Target }>(part: Part): Part => ({ ...part, next: to(part.next, part.id) });
  switch (node.kind) {
    case "passage": case "effect": case "stack": case "exit": return { ...node, next: to(node.next, NEXT) };
    case "options": return { ...node, options: node.options.map(each) };
    case "check": return { ...node, success: to(node.success, "success"), failure: to(node.failure, "failure") };
    case "branch": return { ...node, cases: node.cases.map(each), otherwise: to(node.otherwise, OTHERWISE) };
    case "sequence": return { ...node, turns: node.turns.map(each) };
    case "portal": return node;
  }
}

/** Where a link comes from. The start has no node. */
export type Source = { readonly nodeId: string | null; readonly key: string };

export function link<G extends Graph>(graph: G, { nodeId, key }: Source, target: Target): G {
  if (nodeId === null) return { ...graph, start: target };
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (node.id === nodeId ? retarget(node, (old, each) => (each === key ? target : old)) : node)),
  };
}

export const targetOf = (graph: Graph, { nodeId, key }: Source): Target => {
  if (nodeId === null) return graph.start;
  const node = graph.nodes.find(({ id }) => id === nodeId);
  return (node && outletsOf(node).find((outlet) => outlet.key === key)?.target) ?? null;
};

// ---- Making, copying and deleting ----

export const newOption = (next: Target = null): ResponseOption => ({ id: newStoredId(), text: "", next });
export const newCase = (next: Target = null): Case => ({ id: newStoredId(), next });
export const newTurn = (next: Target = null): Turn => ({ id: newStoredId(), next });

/** This name, or with a number after it when another Check has it. */
export const freeCode = (wanted: string, { nodes }: Pick<Graph, "nodes">, exceptId?: string): string =>
  freeName(wanted, checksOf(nodes).filter(({ id }) => id !== exceptId).map(({ code }) => code));

/** A new node that leads to `next` whichever way it goes, as far as that's sensible before anyone filled it in. */
export function newNode(kind: Exclude<Addable, "portal">, position: Position, graph: Graph, next: Target = null, voiceId: string | null = null): GraphNode {
  const common = { id: newStoredId(), position };
  switch (kind) {
    case "passage": return { ...common, kind, voiceId, text: "", next };
    case "options": return { ...common, kind, options: [newOption(next)] };
    case "check": return { ...common, kind, code: freeCode("check", graph), voiceId: null, difficulty: 10, success: next, failure: next };
    case "branch": return { ...common, kind, cases: [newCase()], otherwise: next };
    case "sequence": return { ...common, kind, turns: [newTurn(next), newTurn()], after: "stay" };
    case "effect": return { ...common, kind, mutations: [], signals: [], next };
    case "stack": return { ...common, kind, items: [newItem("passage", voiceId)], next };
  }
}
export function newItem(kind: StackItem["kind"], voiceId: string | null = null): StackItem {
  const { position: _, next: __, ...item } = newNode(kind, { x: 0, y: 0 }, { start: null, startPosition: { x: 0, y: 0 }, nodes: [] }, null, voiceId) as PassageNode | EffectNode;
  return item as StackItem;
}
/** Who spoke last in a Node, and probably goes on. */
export const lastVoice = (node: GraphNode | undefined): string | null | undefined => {
  const last = node?.kind === "stack" ? node.items.findLast((item) => item.kind === "passage") : node;
  return last?.kind === "passage" ? last.voiceId : undefined;
};

/**
 * Adds a Node. When it's drawn out of an outlet, it goes between that and what it led to. The Voice is for
 * when nobody spoke before.
 */
export function addNode<G extends Graph>(graph: G, kind: Exclude<Addable, "portal">, position: Position, from?: Source, voiceId: string | null = null): { graph: G; id: string } {
  const source = from?.nodeId ? graph.nodes.find(({ id }) => id === from.nodeId) : undefined;
  const node = newNode(kind, position, graph, from && targetOf(graph, from), lastVoice(source) ?? voiceId);
  const added = { ...graph, nodes: [...graph.nodes, node] };
  return { graph: from ? link(added, from, node.id) : added, id: node.id };
}

/** The first that no other exit has. */
export function freeColor({ nodes }: Pick<Graph, "nodes">): number {
  const taken = new Set(nodes.flatMap((node) => (node.kind === "exit" ? [node.color] : [])));
  let color = 0;
  while (taken.has(color)) color++;
  return color;
}

/** With what's no use without them: the portals of an exit, and an exit whose last portal goes. */
export function withPartners(graph: Graph, ids: ReadonlySet<string>): Set<string> {
  const portals = graph.nodes.filter((node) => node.kind === "portal");
  const all = new Set([...ids, ...portals.filter(({ exit }) => ids.has(exit)).map(({ id }) => id)]);
  for (const { id, exit } of portals) if (all.has(id) && portals.every((other) => other.exit !== exit || all.has(other.id))) all.add(exit);
  return all;
}

/** Whatever led to them ends the Conversation. */
export function removeNodes<G extends Graph>(graph: G, chosen: ReadonlySet<string>): G {
  const ids = withPartners(graph, chosen);
  const still = (target: Target) => (target !== null && ids.has(target) ? null : target);
  return {
    ...graph,
    start: still(graph.start),
    nodes: graph.nodes.filter(({ id }) => !ids.has(id))
      .map((node) => (outletsOf(node).some(({ target }) => target !== null && ids.has(target)) ? retarget(node, still) : node)),
  };
}

/**
 * Copies with ids of their own. Links and Conditions between them are about the copies, and links to others
 * stay. So a copied portal leads to the same exit, unless that's copied too. An exit alone isn't copied.
 */
export function copyNodes(chosen: ReadonlyArray<GraphNode>, graph: Graph, by: Position): GraphNode[] {
  const nodes = chosen.filter((node) => (node.kind === "exit" ? chosen.some((other) => other.kind === "portal" && other.exit === node.id)
    : node.kind !== "portal" || [...chosen, ...graph.nodes].some(({ id }) => id === node.exit)));
  const ids = new Map(nodes.map(({ id }) => [id, newStoredId()]));
  const there = new Set(graph.nodes.map(({ id }) => id));
  const copied = (target: Target) => (target === null ? null : ids.get(target) ?? (there.has(target) ? target : null));
  const inRule = (rule: ConditionExpr): ConditionExpr =>
    rule.kind === "group" ? { ...rule, rules: rule.rules.map(inRule) }
    : rule.kind === "check" ? { ...rule, checkId: ids.get(rule.checkId) ?? rule.checkId }
    : rule;
  const inPart = <Part extends { readonly id: string; readonly condition?: ConditionExpr }>(part: Part): Part =>
    ({ ...part, id: newStoredId(), condition: part.condition && inRule(part.condition) });
  const inMutation = (each: StateMutation): StateMutation => ("checkId" in each ? { ...each, checkId: ids.get(each.checkId) ?? each.checkId } : each);
  let named: Pick<Graph, "nodes"> = graph;
  return nodes.map((original) => {
    const moved = { x: original.position.x + by.x, y: original.position.y + by.y };
    const node = { ...retarget(structuredClone(original), copied), id: ids.get(original.id)!, position: moved };
    const copy: GraphNode =
      node.kind === "options" ? { ...node, options: node.options.map(inPart) }
      : node.kind === "branch" ? { ...node, cases: node.cases.map(inPart) }
      : node.kind === "sequence" ? { ...node, turns: node.turns.map((turn) => ({ ...turn, id: newStoredId() })) }
      : node.kind === "check" ? { ...node, code: freeCode(node.code, named) }
      : node.kind === "effect" ? { ...node, mutations: node.mutations.map(inMutation) }
      : node.kind === "stack" ? {
        ...node,
        items: node.items.map((item) => ({ ...item, id: newStoredId(), ...(item.kind === "effect" && { mutations: item.mutations.map(inMutation) }) })),
      }
      : node.kind === "portal" ? { ...node, exit: ids.get(node.exit) ?? node.exit }
      : node.kind === "exit" ? { ...node, color: freeColor(named) }
      : node;
    named = { nodes: [...named.nodes, copy] };
    return copy;
  });
}

// ---- What's in it ----

export const nodeIn = <N extends { readonly id: string }>({ nodes }: { readonly nodes: ReadonlyArray<N> }, id: string | null | undefined): N | undefined =>
  nodes.find((node) => node.id === id);

/** A Node that isn't only for writing. */
export type OnCanvas = Extract<GraphNode, { kind: PlayedNode["kind"] }>;
const isPlayed = (node: GraphNode): node is OnCanvas => node.kind !== "stack" && node.kind !== "portal" && node.kind !== "exit";

/** A graph without Stacks and portals, which plays the same. */
export type Unfolded<G extends Graph = Graph> = {
  readonly graph: Omit<G, "nodes"> & { readonly nodes: ReadonlyArray<OnCanvas> };
  /** What a link to this Node leads to. */
  readonly entry: (target: Target) => Target;
  /** The Stack that something is in, or the Node itself. */
  readonly home: (id: string) => string;
};
const cache = new WeakMap<Graph, Unfolded>();

/**
 * Every Stack as the nodes that are in it, each leading to the next, and every link into a portal as one to
 * what comes after its exit. An empty Stack leads straight on.
 */
export function unfolded<G extends Graph>(graph: G): Unfolded<G> {
  const before = cache.get(graph);
  if (before) return before as Unfolded<G>;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const homes = new Map(graph.nodes.flatMap((node) => (node.kind === "stack" ? node.items.map((item) => [item.id, node.id] as const) : [])));
  const entry = (target: Target): Target => {
    // A link to nowhere stays one. Only a file that someone else wrote has those.
    if (target !== null && !byId.has(target)) return target;
    const seen = new Set<string>();
    let at = target;
    for (let node = byId.get(at ?? ""); node; node = byId.get(at ?? "")) {
      if (isPlayed(node)) return node.id;
      if (node.kind === "stack" && node.items.length > 0) return node.items[0].id;
      // Those that only lead to each other lead nowhere.
      if (seen.has(node.id)) return null;
      seen.add(node.id);
      at = node.kind === "portal" ? node.exit : node.next;
    }
    // A portal's exit may be gone.
    return null;
  };
  const nodes = graph.nodes.flatMap((node): OnCanvas[] => {
    if (isPlayed(node)) return [retarget(node, entry)];
    if (node.kind !== "stack") return [];
    return node.items.map((item, index) => ({ ...item, position: node.position, next: node.items[index + 1]?.id ?? entry(node.next) }));
  });
  const plain = { graph: { ...graph, start: entry(graph.start), nodes }, entry, home: (id: string) => homes.get(id) ?? id };
  cache.set(graph, plain);
  return plain;
}

/** The Check that choosing this attempts, past any Effects on the way to it. */
export function checkBehind(stackedGraph: Graph, target: Target): CheckNode | undefined {
  const { graph, entry } = unfolded(stackedGraph);
  const seen = new Set<string>();
  let node = nodeIn(graph, entry(target));
  while (node?.kind === "effect" && !seen.has(node.id)) {
    seen.add(node.id);
    node = nodeIn(graph, node.next);
  }
  return node?.kind === "check" ? node : undefined;
}

/** What to call a Node where there's only room for a few words. */
export function labelOf(node: GraphNode | StackItem, graph?: Graph): string {
  if (node.name?.trim()) return node.name.trim();
  switch (node.kind) {
    case "passage": return short(node.text) || "Empty Passage";
    case "options": return node.options.length > 0 ? `${short(node.options[0].text, 24) || "Empty option"}${node.options.length > 1 ? ` +${node.options.length - 1}` : ""}` : "No options";
    case "check": return node.code;
    case "branch": return `${node.cases.length + 1} ways`;
    case "sequence": return `${node.turns.length} turns`;
    case "effect": return [
      node.mutations.length > 0 && `${node.mutations.length} change${node.mutations.length === 1 ? "" : "s"}`,
      ...node.signals.map(({ name }) => name || "signal"),
    ].filter(Boolean).join(", ") || "Nothing yet";
    case "stack": {
      const first = node.items.find((item) => item.kind === "passage") ?? node.items[0];
      return first ? `${labelOf(first)}${node.items.length > 1 ? ` +${node.items.length - 1}` : ""}` : "Empty";
    }
    // Both ends are called the same: after where they lead, until someone gives the exit a name.
    case "portal": {
      const exit = graph && nodeIn(graph, node.exit);
      return exit ? labelOf(exit, graph) : "Nowhere";
    }
    case "exit": {
      const next = graph && nodeIn(graph, node.next);
      return !next ? "Nowhere yet" : next.kind === "portal" ? "Another portal" : labelOf(next, graph);
    }
  }
}
export const titleOf = (node: GraphNode, graph?: Graph) => (node.kind === "passage" ? labelOf(node) : `${KINDS[node.kind].label}: ${labelOf(node, graph)}`);
