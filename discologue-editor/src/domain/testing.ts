import type { Case, CheckNode, ConversationGraph, GraphNode, NodeOf, PassageNode, ResponseOption, Scene, StackItem, StateMutation, Target } from "./schema";
import { EMPTY_GRAPH } from "./seed";

/** Nodes for tests, which go by their id. */

const position = { x: 0, y: 0 };
export const graphOf = (start: Target, ...nodes: GraphNode[]): ConversationGraph => ({ ...EMPTY_GRAPH, id: "1", title: "Test", identifier: "test", start, nodes });
export const passage = (id: string, next: Target = null, change: Partial<PassageNode> = {}): PassageNode =>
  ({ kind: "passage", id, position, voiceId: null, text: id, next, ...change });
export const option = (id: string, next: Target = null, change: Partial<ResponseOption> = {}): ResponseOption => ({ id, text: id, next, ...change });
export const options = (id: string, ...list: ResponseOption[]): NodeOf<"options"> => ({ kind: "options", id, position, options: list });
export const check = (id: string, success: Target = null, failure: Target = null, change: Partial<CheckNode> = {}): CheckNode =>
  ({ kind: "check", id, code: id, position, voiceId: null, difficulty: 1, success, failure, ...change });
export const branch = (id: string, otherwise: Target, ...cases: Case[]): NodeOf<"branch"> => ({ kind: "branch", id, position, cases, otherwise });
export const sequence = (id: string, ...targets: Target[]): NodeOf<"sequence"> =>
  ({ kind: "sequence", id, position, after: "stay", turns: targets.map((next, index) => ({ id: `${id}${index + 1}`, next })) });
export const effect = (id: string, next: Target = null, ...mutations: StateMutation[]): NodeOf<"effect"> => ({ kind: "effect", id, position, mutations, signals: [], next });
export const stack = (id: string, next: Target, ...items: StackItem[]): NodeOf<"stack"> => ({ kind: "stack", id, position, items, next });
export const line = (id: string, text = id): StackItem => ({ kind: "passage", id, voiceId: null, text });
export const portal = (id: string, exit: string): NodeOf<"portal"> => ({ kind: "portal", id, position, exit });
export const exit = (id: string, next: Target = null, color = 0): NodeOf<"exit"> => ({ kind: "exit", id, position, color, next });

export const allIn = ({ nodes }: Pick<Scene, "nodes">) => new Set(nodes.map(({ id }) => id));
export const itemsOf = (node: GraphNode | undefined) => (node?.kind === "stack" ? node.items.map(({ id }) => id) : undefined);
