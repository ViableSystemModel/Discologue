import {
  type Check, type ConditionExpr, type ConversationGraph, type PassageNode as OldPassage, type Position, type References, type Signal,
  type StateMutation, type StateVariable, type Voice, buildReferences, formatCondition, newStoredId, usable,
} from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";

/**
 * A Conversation as a graph of nodes that each do one thing. Whatever a node can lead to is one of its
 * outlets, and an outlet leads to one node or ends the Conversation. See docs/visual-dsl.md.
 */

/** The id of a node. Null ends the Conversation. */
export type Target = string | null;

type Common = {
  readonly id: string;
  readonly position: Position;
  /** What the writer calls it. Without one, it goes by what's in it. */
  readonly name?: string;
};

/** One line from a Voice. */
export type PassageNode = Common & { readonly kind: "passage"; readonly voiceId: string | null; readonly text: string; readonly next: Target };

export type Option = {
  readonly id: string;
  readonly text: string;
  readonly toneTag?: string;
  readonly condition?: ConditionExpr;
  /** While it's unavailable, players don't see it at all. Otherwise they see it as locked. */
  readonly hideWhenUnmet?: boolean;
  readonly next: Target;
};
/** What the player can say. Any number of nodes can lead to the same list. */
export type OptionsNode = Common & { readonly kind: "options"; readonly options: ReadonlyArray<Option> };

/** The game decides whether it succeeds. */
export type CheckNode = Common & {
  readonly kind: "check";
  /** What game code calls it. Unique within the Conversation. */
  readonly code: string;
  readonly voiceId: string | null;
  readonly difficulty: number;
  readonly onceOnly?: boolean;
  readonly success: Target;
  readonly failure: Target;
};

export type Case = { readonly id: string; readonly condition?: ConditionExpr; readonly next: Target };
/** Goes the way of the first case whose Condition is met. */
export type BranchNode = Common & { readonly kind: "branch"; readonly cases: ReadonlyArray<Case>; readonly otherwise: Target };

export type Turn = { readonly id: string; readonly next: Target };
/** Goes another way each time. */
export type SequenceNode = Common & {
  readonly kind: "sequence";
  readonly turns: ReadonlyArray<Turn>;
  /** After the last one: that one again every time, or all of them from the first. */
  readonly after: "stay" | "loop";
};

/** Changes State Variables and Check Locks, and sends Signals. */
export type EffectNode = Common & {
  readonly kind: "effect";
  readonly mutations: ReadonlyArray<StateMutation>;
  readonly signals: ReadonlyArray<Signal>;
  readonly next: Target;
};

type InStack<N> = Omit<N, "next" | "position">;
/** Leads to the one below it, and the last one to what the Stack leads to. */
export type StackItem = InStack<PassageNode> | InStack<EffectNode>;
/**
 * Several nodes that follow each other, in the room of one. Nothing leads to one in the middle. Only for
 * writing: playing it is the same as playing what's in it one by one. See `unfolded`.
 */
export type StackNode = Common & { readonly kind: "stack"; readonly items: ReadonlyArray<StackItem>; readonly next: Target };

/**
 * Goes on at its exit, without a link that runs there. Any number of them can share one. Only for writing:
 * playing goes straight to what the exit leads to. See `unfolded`.
 */
export type PortalNode = Common & { readonly kind: "portal"; readonly exit: string };
/** Nothing links to it, as its portals lead there. `color` is which of the colors tells them from others. */
export type ExitNode = Common & { readonly kind: "exit"; readonly color: number; readonly next: Target };

export type FlowNode = PassageNode | OptionsNode | CheckNode | BranchNode | SequenceNode | EffectNode | StackNode | PortalNode | ExitNode;
export type Kind = FlowNode["kind"];
export type NodeOf<K extends Kind> = Extract<FlowNode, { kind: K }>;

export type Flow = {
  readonly flowVersion: 1;
  readonly title: string;
  /** What game code calls the Conversation. */
  readonly identifier?: string;
  readonly start: Target;
  readonly startPosition: Position;
  readonly nodes: ReadonlyArray<FlowNode>;
  readonly voices: ReadonlyArray<Voice>;
  readonly stateVariables: ReadonlyArray<StateVariable>;
};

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
export const isStop = (node: FlowNode) => node.kind === "passage" || node.kind === "options";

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

/** Everything a node can lead to, from top to bottom. */
export function outletsOf(node: FlowNode): Outlet[] {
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
export function retarget<N extends FlowNode>(node: N, to: (target: Target, key: string) => Target): N;
export function retarget(node: FlowNode, to: (target: Target, key: string) => Target): FlowNode {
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

export function link(flow: Flow, { nodeId, key }: Source, target: Target): Flow {
  if (nodeId === null) return { ...flow, start: target };
  return {
    ...flow,
    nodes: flow.nodes.map((node) => (node.id === nodeId ? retarget(node, (old, each) => (each === key ? target : old)) : node)),
  };
}

export const targetOf = (flow: Flow, { nodeId, key }: Source): Target => {
  if (nodeId === null) return flow.start;
  const node = flow.nodes.find(({ id }) => id === nodeId);
  return (node && outletsOf(node).find((outlet) => outlet.key === key)?.target) ?? null;
};

// ---- Making, copying and deleting ----

export const newOption = (next: Target = null): Option => ({ id: newStoredId(), text: "", next });
export const newCase = (next: Target = null): Case => ({ id: newStoredId(), next });
export const newTurn = (next: Target = null): Turn => ({ id: newStoredId(), next });

/** A name that no other Check has. */
export function freeCode(wanted: string, flow: Pick<Flow, "nodes">, exceptId?: string): string {
  const taken = new Set(flow.nodes.flatMap((node) => (node.kind === "check" && node.id !== exceptId ? [node.code.toLowerCase()] : [])));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  let number = 2;
  while (taken.has(`${wanted}${number}`.toLowerCase())) number++;
  return `${wanted}${number}`;
}

/** A new node that leads to `next` whichever way it goes, as far as that's sensible before anyone filled it in. */
export function newNode(kind: Exclude<Addable, "portal">, position: Position, flow: Flow, next: Target = null, voiceId?: string | null): FlowNode {
  const common = { id: newStoredId(), position };
  switch (kind) {
    case "passage": return { ...common, kind, voiceId: voiceId ?? usable(flow.voices)[0]?.id ?? null, text: "", next };
    case "options": return { ...common, kind, options: [newOption(next)] };
    case "check": return { ...common, kind, code: freeCode("check", flow), voiceId: null, difficulty: 10, success: next, failure: next };
    case "branch": return { ...common, kind, cases: [newCase()], otherwise: next };
    case "sequence": return { ...common, kind, turns: [newTurn(next), newTurn()], after: "stay" };
    case "effect": return { ...common, kind, mutations: [], signals: [], next };
    case "stack": return { ...common, kind, items: [newItem("passage", flow, voiceId)], next };
  }
}
export function newItem(kind: StackItem["kind"], flow: Flow, voiceId?: string | null): StackItem {
  const { position: _, next: __, ...item } = newNode(kind, { x: 0, y: 0 }, flow, null, voiceId) as PassageNode | EffectNode;
  return item as StackItem;
}
/** Who spoke last in a node, and probably goes on. */
export const lastVoice = (node: FlowNode | undefined): string | null | undefined => {
  const last = node?.kind === "stack" ? node.items.findLast((item) => item.kind === "passage") : node;
  return last?.kind === "passage" ? last.voiceId : undefined;
};

/** Adds a node. When it's drawn out of an outlet, it goes between that and what it led to. */
export function addNode(flow: Flow, kind: Exclude<Addable, "portal">, position: Position, from?: Source): { flow: Flow; id: string } {
  const source = from?.nodeId ? flow.nodes.find(({ id }) => id === from.nodeId) : undefined;
  const node = newNode(kind, position, flow, from && targetOf(flow, from), lastVoice(source));
  const added = { ...flow, nodes: [...flow.nodes, node] };
  return { flow: from ? link(added, from, node.id) : added, id: node.id };
}

/** The first that no other exit has. */
export function freeColor({ nodes }: Pick<Flow, "nodes">): number {
  const taken = new Set(nodes.flatMap((node) => (node.kind === "exit" ? [node.color] : [])));
  let color = 0;
  while (taken.has(color)) color++;
  return color;
}

/** With what's no use without them: the portals of an exit, and an exit whose last portal goes. */
export function withPartners(flow: Flow, ids: ReadonlySet<string>): Set<string> {
  const portals = flow.nodes.filter((node) => node.kind === "portal");
  const all = new Set([...ids, ...portals.filter(({ exit }) => ids.has(exit)).map(({ id }) => id)]);
  for (const { id, exit } of portals) if (all.has(id) && portals.every((other) => other.exit !== exit || all.has(other.id))) all.add(exit);
  return all;
}

/** Whatever led to them ends the Conversation. */
export function removeNodes(flow: Flow, chosen: ReadonlySet<string>): Flow {
  const ids = withPartners(flow, chosen);
  const still = (target: Target) => (target !== null && ids.has(target) ? null : target);
  return {
    ...flow,
    start: still(flow.start),
    nodes: flow.nodes.filter(({ id }) => !ids.has(id))
      .map((node) => (outletsOf(node).some(({ target }) => target !== null && ids.has(target)) ? retarget(node, still) : node)),
  };
}

/**
 * Copies with ids of their own. Links and Conditions between them are about the copies, and links to others
 * stay. So a copied portal leads to the same exit, unless that's copied too. An exit alone isn't copied.
 */
export function copyNodes(chosen: ReadonlyArray<FlowNode>, flow: Flow, by: Position): FlowNode[] {
  const nodes = chosen.filter((node) => (node.kind === "exit" ? chosen.some((other) => other.kind === "portal" && other.exit === node.id)
    : node.kind !== "portal" || [...chosen, ...flow.nodes].some(({ id }) => id === node.exit)));
  const ids = new Map(nodes.map(({ id }) => [id, newStoredId()]));
  const there = new Set(flow.nodes.map(({ id }) => id));
  const copied = (target: Target) => (target === null ? null : ids.get(target) ?? (there.has(target) ? target : null));
  const inRule = (rule: ConditionExpr): ConditionExpr =>
    rule.kind === "group" ? { ...rule, rules: rule.rules.map(inRule) }
    : rule.kind === "check" ? { ...rule, checkId: ids.get(rule.checkId) ?? rule.checkId }
    : rule;
  const inPart = <Part extends { readonly id: string; readonly condition?: ConditionExpr }>(part: Part): Part =>
    ({ ...part, id: newStoredId(), condition: part.condition && inRule(part.condition) });
  const inMutation = (each: StateMutation): StateMutation => ("checkId" in each ? { ...each, checkId: ids.get(each.checkId) ?? each.checkId } : each);
  let named: Pick<Flow, "nodes"> = flow;
  return nodes.map((original) => {
    const moved = { x: original.position.x + by.x, y: original.position.y + by.y };
    const node = { ...retarget(structuredClone(original), copied), id: ids.get(original.id)!, position: moved };
    const copy: FlowNode =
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

export const nodeIn = (flow: Flow, id: string | null | undefined): FlowNode | undefined => flow.nodes.find((node) => node.id === id);

/** A Flow without Stacks and portals, which plays the same. */
export type Unfolded = {
  readonly flow: Flow;
  /** What a link to this node leads to. */
  readonly entry: (target: Target) => Target;
  /** The Stack that something is in, or the node itself. */
  readonly home: (id: string) => string;
};
const cache = new WeakMap<Flow, Unfolded>();

/**
 * Every Stack as the nodes that are in it, each leading to the next, and every link into a portal as one to
 * what comes after its exit. An empty Stack leads straight on.
 */
export function unfolded(flow: Flow): Unfolded {
  const before = cache.get(flow);
  if (before) return before;
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  const homes = new Map(flow.nodes.flatMap((node) => (node.kind === "stack" ? node.items.map((item) => [item.id, node.id] as const) : [])));
  const entry = (target: Target): Target => {
    const seen = new Set<string>();
    let at = target;
    for (let node = byId.get(at ?? ""); node; node = byId.get(at ?? "")) {
      if (node.kind === "stack" && node.items.length > 0) return node.items[0].id;
      if (node.kind !== "stack" && node.kind !== "portal" && node.kind !== "exit") return node.id;
      // Those that only lead to each other lead nowhere.
      if (seen.has(node.id)) return null;
      seen.add(node.id);
      at = node.kind === "portal" ? node.exit : node.next;
    }
    return at;
  };
  const nodes = flow.nodes.flatMap((node): FlowNode[] => (node.kind === "portal" || node.kind === "exit" ? [] : node.kind !== "stack" ? [retarget(node, entry)]
    : node.items.map((item, index) => ({ ...item, position: node.position, next: node.items[index + 1]?.id ?? entry(node.next) }))));
  const plain: Unfolded = { flow: flow.nodes.some(({ kind }) => kind === "stack" || kind === "portal" || kind === "exit") ? { ...flow, start: entry(flow.start), nodes } : flow, entry, home: (id) => homes.get(id) ?? id };
  cache.set(flow, plain);
  return plain;
}

/** The Check that choosing this attempts, past any Effects on the way to it. */
export function checkBehind(stackedFlow: Flow, target: Target): CheckNode | undefined {
  const { flow, entry } = unfolded(stackedFlow);
  const seen = new Set<string>();
  let node = nodeIn(flow, entry(target));
  while (node?.kind === "effect" && !seen.has(node.id)) {
    seen.add(node.id);
    node = nodeIn(flow, node.next);
  }
  return node?.kind === "check" ? node : undefined;
}

/** What to call a node where there's only room for a few words. */
export function labelOf(node: FlowNode | StackItem, flow?: Flow): string {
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
      const exit = flow && nodeIn(flow, node.exit);
      return exit ? labelOf(exit, flow) : "Nowhere";
    }
    case "exit": {
      const next = flow && nodeIn(flow, node.next);
      return !next ? "Nowhere yet" : next.kind === "portal" ? "Another portal" : labelOf(next, flow);
    }
  }
}
export const titleOf = (node: FlowNode, flow?: Flow) => (node.kind === "passage" ? labelOf(node) : `${KINDS[node.kind].label}: ${labelOf(node, flow)}`);

export const caseLabel = ({ condition }: Case, known: References) => (condition ? formatCondition(condition, known) : "needs a Condition");

/** For the parts of the editor that only know Passages. Each of these stands for a Check. */
export function asGraph(flow: Flow): ConversationGraph {
  const nothing = { mutations: [], signals: [] };
  const nodes = flow.nodes.flatMap((node): OldPassage[] => {
    if (node.kind !== "check") return [];
    const { id, voiceId, difficulty, onceOnly, position } = node;
    const check: Check = { id, name: node.code, voiceId, difficulty, onceOnly, success: nothing, failure: nothing };
    return [{ id, title: node.code, voiceId, text: "", position, options: [], check }];
  });
  return { ...EMPTY_GRAPH, title: flow.title, voices: flow.voices, stateVariables: flow.stateVariables, nodes };
}
export const referencesOf = (flow: Flow): References => buildReferences(asGraph(flow));
