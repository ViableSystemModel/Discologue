import {
  type BranchNode, type Case, type CheckNode, type ConditionExpr, type DamagedText, type DeletedNode, type EffectNode, type ExitNode, type GraphNode, type Kind,
  type PassageNode, type PortalNode, type Position, type ResponseOption, type Scene, type SequenceNode, type StackItem, type StackNode, type StateMutation, type Target,
  type Turn,
} from "../domain/schema";
import { NEXT, outletsOf } from "../domain/nodes";

/** A Conversation as the server keeps it, one record per Node and Response Option, without texts. */
export type Content = {
  readonly name: string;
  readonly start: Target;
  readonly startPosition: Position;
  readonly nodes: ReadonlyMap<string, NodeRecord>;
  readonly options: ReadonlyMap<string, OptionRecord>;
};

/** What a Node has of its own. What it leads to may be deleted, or be in a Stack by now. */
export type NodeContent =
  | Own<PassageNode, "text">
  | { readonly kind: "options" }
  | Own<CheckNode>
  | Own<BranchNode>
  | Own<SequenceNode>
  | Own<EffectNode>
  | Own<StackNode, "items">
  | Own<PortalNode>
  | Own<ExitNode>;
type Own<Of extends GraphNode, Elsewhere extends string = never> = Omit<Of, "id" | "name" | "position" | Elsewhere>;

/** Where a Node is in a Stack, lowest first. */
export type StackPlace = { readonly stackId: string; readonly place: number };

type Kept = {
  readonly deleted: boolean;
  /** Who last changed it, by user id. Missing until the server has it. */
  readonly changedBy?: string;
};

export type NodeRecord = NodeContent & Kept & {
  readonly name?: string;
  readonly position: Position;
  /** What it leads to itself means nothing while it's in a Stack. */
  readonly within?: StackPlace;
  /** Orders Nodes in lists. */
  readonly createdAt: number;
};

export type OptionFields = Omit<ResponseOption, "id" | "text"> & {
  /** Where it comes among the others, lowest first. */
  readonly place: number;
};
export type OptionRecord = OptionFields & Kept & { readonly nodeId: string };

/** Everything about a Node that can be set, whichever kind it takes. */
export type NodeFields =
  & Pick<NodeRecord, "name" | "position" | "within">
  & Pick<CheckNode, "voiceId" | "code" | "difficulty" | "onceOnly" | "secret">
  & Pick<BranchNode, "cases"> & Pick<SequenceNode, "turns" | "after">
  & Pick<EffectNode, "mutations" | "signals"> & Pick<PortalNode, "exit">;

type Setting<Of extends string, Fields> = {
  [Field in keyof Fields]-?: { of: Of; id: string; field: Field; value: Fields[Field] };
}[keyof Fields];

/** One change. Sets something to a value whatever it was before, as on the server. */
export type Edit =
  | { of: "conversation"; field: "name"; value: string }
  | { of: "conversation"; field: "start"; value: Target }
  | { of: "conversation"; field: "startPosition"; value: Position }
  /** Without anything that someone could fill in. */
  | { of: "node"; id: string; field: "created"; value: NodeContent }
  /** In these Options. */
  | { of: "option"; id: string; field: "created"; value: string }
  | { of: "node"; id: string; field: "deleted"; value: boolean }
  | { of: "option"; id: string; field: "deleted"; value: boolean }
  /** Where the outlet that goes by this key leads. Those of Options are their Response Options'. */
  | { of: "node"; id: string; field: "link"; key: string; value: Target }
  | Setting<"node", NodeFields>
  | Setting<"option", OptionFields>;

/** What someone can make, and delete again. */
export type Part = "node" | "option";

/** What an Edit is about, whatever it sets it to. */
export type Cell = { of: Edit["of"]; id?: string; field: Edit["field"]; key?: string };

/** What each kind can have set, apart from its outlets. */
const FIELDS: Record<Kind, ReadonlyArray<keyof NodeFields>> = {
  passage: ["voiceId"],
  options: [],
  check: ["code", "voiceId", "difficulty", "onceOnly", "secret"],
  branch: ["cases"],
  sequence: ["turns", "after"],
  effect: ["mutations", "signals"],
  stack: [],
  portal: ["exit"],
  exit: [],
};
const OPTION_FIELDS = ["next", "toneTag", "condition", "hideWhenUnmet"] as const;
/** What can lead to Nodes or refer to them. */
const LINKS: ReadonlySet<string> = new Set<keyof NodeFields | keyof OptionFields>(["within", "cases", "turns", "mutations", "exit", "next", "condition"]);

const EMPTY_OPTION: OptionFields = { place: 0, next: null, toneTag: undefined, condition: undefined, hideWhenUnmet: undefined };

/** A new one as the server makes it. What can only be set then is there already. */
function bare(node: GraphNode): NodeContent {
  const { kind } = node;
  switch (kind) {
    case "passage": return { kind, voiceId: null, next: null };
    case "options": return { kind };
    case "check": return { kind, code: node.code, voiceId: null, difficulty: 0, success: null, failure: null };
    case "branch": return { kind, cases: [], otherwise: null };
    case "sequence": return { kind, turns: [], after: node.after };
    case "effect": return { kind, mutations: [], signals: [], next: null };
    case "stack": return { kind, next: null };
    case "portal": return { kind, exit: node.exit };
    case "exit": return { kind, color: node.color, next: null };
  }
}

/** Whether two values say the same. Something undefined is the same as something missing. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => same(left[key], right[key]));
}

/** What a list of cases or turns is, apart from where they lead. Each of those is a cell of its own. */
const outline = (ways: ReadonlyArray<Case | Turn>) => ways.map((way) => ({ ...way, next: undefined }));

/** Whether a cell holds the same with either of these. */
export const sameIn = (field: Cell["field"], a: unknown, b: unknown): boolean =>
  ((field === "cases" || field === "turns") && Array.isArray(a) && Array.isArray(b) ? same(outline(a), outline(b)) : same(a, b));

/** The cases or turns of a Node, if it has any. */
const waysOf = (record: NodeRecord) =>
  record.kind === "branch" ? { field: "cases", ways: record.cases } as const
  : record.kind === "sequence" ? { field: "turns", ways: record.turns } as const
  : undefined;

function withLink(record: NodeRecord, key: string, target: Target): NodeRecord {
  const own = waysOf(record);
  if (own?.ways.some(({ id }) => id === key)) {
    return { ...record, [own.field]: own.ways.map((way) => (way.id === key ? { ...way, next: target } : way)) } as NodeRecord;
  }
  return key in record ? { ...record, [key]: target } : record;
}

/** A list of cases or turns says what new ones lead to. The others may have just been linked by someone else. */
function withField(record: NodeRecord, field: string, value: unknown): NodeRecord {
  const own = waysOf(record);
  if (own?.field !== field) return { ...record, [field]: value } as NodeRecord;
  const known = new Map(own.ways.map(({ id, next }) => [id, next]));
  return { ...record, [field]: (value as ReadonlyArray<Case | Turn>).map((way) => ({ ...way, next: known.has(way.id) ? known.get(way.id)! : way.next })) } as NodeRecord;
}

export function applyEdits(content: Content, edits: ReadonlyArray<Edit>): Content {
  if (edits.length === 0) return content;
  let conversation = content;
  const nodes = new Map(content.nodes);
  const options = new Map(content.options);
  for (const edit of edits) {
    if (edit.of === "conversation") {
      conversation = { ...conversation, [edit.field]: edit.value };
    } else if (edit.of === "node") {
      const record = nodes.get(edit.id);
      if (edit.field === "created") {
        if (!record) nodes.set(edit.id, { ...edit.value, position: { x: 0, y: 0 }, deleted: false, createdAt: Number.MAX_SAFE_INTEGER });
      } else if (record) {
        nodes.set(edit.id, edit.field === "link" ? withLink(record, edit.key, edit.value) : withField(record, edit.field, edit.value));
      }
    } else {
      const record = options.get(edit.id);
      if (edit.field === "created") {
        if (!record) options.set(edit.id, { ...EMPTY_OPTION, deleted: false, nodeId: edit.value });
      } else if (record) options.set(edit.id, { ...record, [edit.field]: edit.value });
    }
  }
  return { ...conversation, nodes, options };
}

export const recordsOf = (content: Content, of: Part): ReadonlyMap<string, NodeRecord | OptionRecord> =>
  (of === "node" ? content.nodes : content.options);

/** What a cell holds, or undefined when what it's in isn't there. */
export function readCell(content: Content, { of, id, field, key }: Cell): unknown {
  if (of === "conversation") return content[field as "name" | "start" | "startPosition"];
  const record = recordsOf(content, of).get(id!);
  if (!record) return undefined;
  if (field !== "link") return record[field as keyof typeof record];
  const way = waysOf(record as NodeRecord)?.ways.find((each) => each.id === key);
  return way ? way.next : record[key as keyof typeof record];
}

export const sameCell = (a: Cell, b: Cell) => a.of === b.of && a.id === b.id && a.field === b.field && a.key === b.key;

/** Whether it's there and not deleted, also by way of its Stack. */
export function isLive(content: Content, id: string): boolean {
  const record = content.nodes.get(id);
  if (!record || record.deleted) return false;
  if (!record.within) return true;
  const stack = content.nodes.get(record.within.stackId);
  return stack !== undefined && !stack.deleted;
}

/** Those of the same Options, in order. */
export const optionsIn = (content: Content, nodeId: string): [id: string, option: OptionRecord][] =>
  [...content.options].filter(([, option]) => option.nodeId === nodeId && !option.deleted)
    .sort(([a, one], [b, other]) => one.place - other.place || compareIds(a, b));

/** What's in a Stack, in order. */
export const itemsIn = (content: Content, stackId: string): [id: string, item: NodeRecord][] =>
  [...content.nodes].filter(([, node]) => node.within?.stackId === stackId && !node.deleted)
    .sort(([a, one], [b, other]) => one.within!.place - other.within!.place || compareIds(a, b));

/** All of them by what they're in, in order. */
function grouped<Of>(records: ReadonlyMap<string, Of>, homeOf: (record: Of) => string | undefined, placeOf: (record: Of) => number): (homeId: string) => [id: string, record: Of][] {
  const found = new Map<string, [string, Of][]>();
  for (const entry of records) {
    const home = homeOf(entry[1]);
    if (home === undefined) continue;
    const siblings = found.get(home);
    if (siblings) siblings.push(entry);
    else found.set(home, [entry]);
  }
  for (const siblings of found.values()) siblings.sort(([a, one], [b, other]) => placeOf(one) - placeOf(other) || compareIds(a, b));
  return (homeId) => found.get(homeId) ?? [];
}

const compareIds = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Shows a Conversation as Nodes with their texts, Response Options and Stacks in them. What they lead to is
 * always there: a link to something deleted ends the Conversation, and one into a Stack leads to all of it.
 * Nodes that haven't changed since last time come out as the very same objects.
 */
export function createSceneReader() {
  let last = new Map<string, { from: unknown[]; node: GraphNode }>();

  return (content: Content, textOf: (of: DamagedText["of"], id: string) => string, nameOf: (userId: string) => string | undefined): Omit<Scene, "damagedTexts"> => {
    const optionsOf = grouped(content.options, (option) => (option.deleted ? undefined : option.nodeId), ({ place }) => place);
    const itemsOf = grouped(content.nodes, (node) => (node.deleted ? undefined : node.within?.stackId), ({ within }) => within!.place);
    const next: typeof last = new Map();
    const to = (target: Target): Target => (target === null || !isLive(content, target) ? null : content.nodes.get(target)!.within?.stackId ?? target);

    const draw = (id: string, record: NodeRecord): GraphNode => {
      const common = { id, name: record.name, position: record.position };
      switch (record.kind) {
        case "passage": return { ...common, kind: record.kind, voiceId: record.voiceId, text: textOf("passage", id), next: to(record.next) };
        case "options": return {
          ...common,
          kind: record.kind,
          options: optionsOf(id).map(([optionId, { toneTag, condition, hideWhenUnmet, next }]): ResponseOption =>
            ({ id: optionId, text: textOf("option", optionId), toneTag, condition, hideWhenUnmet, next: to(next) })),
        };
        case "check": {
          const { kind, code, voiceId, difficulty, onceOnly, secret, success, failure } = record;
          return { ...common, kind, code, voiceId, difficulty, onceOnly, secret, success: to(success), failure: to(failure) };
        }
        case "branch": return {
          ...common, kind: record.kind, cases: record.cases.map((each) => ({ ...each, next: to(each.next) })), otherwise: to(record.otherwise),
        };
        case "sequence": return { ...common, kind: record.kind, turns: record.turns.map((turn) => ({ ...turn, next: to(turn.next) })), after: record.after };
        case "effect": return { ...common, kind: record.kind, mutations: record.mutations, signals: record.signals, next: to(record.next) };
        case "stack": return { ...common, kind: record.kind, items: itemsOf(id).flatMap(([itemId, item]) => asItem(draw(itemId, item))), next: to(record.next) };
        case "portal": return { ...common, kind: record.kind, exit: record.exit };
        case "exit": return { ...common, kind: record.kind, color: record.color, next: to(record.next) };
      }
    };
    /** Everything that's drawn of it. */
    const madeFrom = (id: string, record: NodeRecord): unknown[] => {
      switch (record.kind) {
        case "passage": return [record, textOf("passage", id), to(record.next)];
        case "options": return [record, ...optionsOf(id).flatMap(([optionId, option]) => [option, textOf("option", optionId), to(option.next)])];
        case "check": return [record, to(record.success), to(record.failure)];
        case "branch": return [record, ...record.cases.map((each) => to(each.next)), to(record.otherwise)];
        case "sequence": return [record, ...record.turns.map((turn) => to(turn.next))];
        case "stack": return [record, to(record.next), ...itemsOf(id).flatMap(([itemId, item]) => madeFrom(itemId, item))];
        case "portal": return [record];
        case "effect": case "exit": return [record, to(record.next)];
      }
    };
    const read = (id: string, record: NodeRecord): GraphNode => {
      const from = madeFrom(id, record);
      const known = last.get(id);
      const unchanged = known?.from.length === from.length && known.from.every((each, i) => each === from[i]);
      const node = unchanged ? known.node : draw(id, record);
      next.set(id, { from, node });
      return node;
    };

    const byAge = [...content.nodes].sort(([a, one], [b, other]) => one.createdAt - other.createdAt || compareIds(a, b));
    const nodes = byAge.filter(([, { deleted, within }]) => !deleted && !within).map(([id, record]) => read(id, record));
    const deletedNodes = byAge.filter(([, { deleted, within }]) => deleted && (!within || isLive(content, within.stackId))).map(([id, record]): DeletedNode =>
      ({ node: read(id, record), deletedBy: record.changedBy === undefined ? undefined : nameOf(record.changedBy) }));
    last = next;
    return { title: content.name, start: to(content.start), startPosition: content.startPosition, nodes, deletedNodes };
  };
}

function asItem({ position: _, ...node }: GraphNode): StackItem[] {
  if (node.kind !== "passage" && node.kind !== "effect") return [];
  const { next: __, ...item } = node;
  return [item];
}

export type TextEdit = { of: DamagedText["of"]; id: string; text: string };

/** One Node by itself, as the server has it. What's in a Stack has no position and no outlet of its own. */
type Loose = { readonly node: GraphNode | StackItem; readonly stackId?: string };
const loose = (nodes: ReadonlyArray<GraphNode>): Map<string, Loose> => new Map(nodes.flatMap((node): [string, Loose][] =>
  [[node.id, { node }], ...(node.kind === "stack" ? node.items.map((item): [string, Loose] => [item.id, { node: item, stackId: node.id }]) : [])]));

/**
 * What turns one Scene into the other. The texts of what's new come along. Links to what goes away aren't
 * touched, so that they're there again when someone restores it.
 */
export function editsBetween(content: Content, before: Scene, after: Scene): { edits: Edit[]; texts: TextEdit[] } {
  if (before === after) return { edits: [], texts: [] };
  const [known, kept] = [loose(before.nodes), loose(after.nodes)];
  /** Exits first, as a portal can't be made without one. */
  const [exits, created]: [Edit[], Edit[]] = [[], []];
  const edits: Edit[] = [];
  /** What leads or refers to a Node, for once every new one exists. */
  const links: Edit[] = [];
  const deleted: Edit[] = [];
  const texts: TextEdit[] = [];

  const isGone = (target: Target) => target !== null && known.has(target) && !kept.has(target);
  const isSameLink = (next: Target, old: Target) => next === old || (next === null && isGone(old));
  const set = (edit: Edit) => void (LINKS.has(edit.field) ? links : edits).push(edit);

  /** Cases or turns. What each of them leads to is a change of its own. */
  const compareWays = <Way extends Case | Turn>(id: string, field: "cases" | "turns", next: ReadonlyArray<Way>, old: ReadonlyArray<Way>) => {
    const was = new Map(old.map((way) => [way.id, way.next]));
    if (!sameIn(field, next, old)) {
      const stored = (way: Way): Target =>
        (was.has(way.id) ? readCell(content, { of: "node", id, field: "link", key: way.id }) as Target | undefined ?? null : way.next);
      set({ of: "node", id, field, value: next.map((way) => ({ ...way, next: stored(way) })) } as Edit);
    }
    for (const way of next) {
      if (was.has(way.id) && !isSameLink(way.next, was.get(way.id)!)) links.push({ of: "node", id, field: "link", key: way.id, value: way.next });
    }
  };

  const compareOptions = (nodeId: string, next: ReadonlyArray<ResponseOption>, old: ReadonlyArray<ResponseOption>) => {
    const gone = new Map(old.map((option) => [option.id, option]));
    const places = placesFor(next.map(({ id }) => id), (id) => (gone.has(id) ? content.options.get(id)?.place : undefined));
    for (const option of next) {
      const { id, text } = option;
      const was = gone.get(id);
      gone.delete(id);
      if (!was) created.push({ of: "option", id, field: "created", value: nodeId });
      const place = places.get(id);
      if (place !== undefined) edits.push({ of: "option", id, field: "place", value: place });
      if (option === was) continue;
      for (const field of OPTION_FIELDS) {
        const [now, then] = [option[field], (was ?? EMPTY_OPTION)[field]];
        if (field === "next" ? !isSameLink(now as Target, then as Target) : !same(now, then)) set({ of: "option", id, field, value: now } as Edit);
      }
      if (text !== (was?.text ?? "")) texts.push({ of: "option", id, text });
    }
    for (const id of gone.keys()) deleted.push({ of: "option", id, field: "deleted", value: true });
  };

  /** Where each is in its Stack, when that's different now. */
  const places = new Map(after.nodes.flatMap((stack) => {
    if (stack.kind !== "stack" || known.get(stack.id)?.node === stack) return [];
    const placeOf = (id: string) => (known.get(id)?.stackId === stack.id ? content.nodes.get(id)?.within?.place : undefined);
    return [...placesFor(stack.items.map(({ id }) => id), placeOf)].map(([id, place]) => [id, { stackId: stack.id, place }] as const);
  }));

  for (const [id, { node, stackId }] of kept) {
    const was = known.get(id);
    const within = places.get(id);
    if (within) links.push({ of: "node", id, field: "within", value: within });
    else if (stackId === undefined && was?.stackId !== undefined) links.push({ of: "node", id, field: "within", value: undefined });
    if (was?.node === node) continue;

    // Something in a Stack has no position and no outlet, which are then left as they are.
    const full = { position: undefined, next: undefined, ...node } as GraphNode;
    if (!was) (node.kind === "exit" ? exits : created).push({ of: "node", id, field: "created", value: bare(full) });
    const old = (was?.node ?? { id, position: { x: 0, y: 0 }, ...bare(full), text: "", options: [], items: [] }) as GraphNode;
    const valueOf = (each: GraphNode, field: keyof NodeFields) => tidy(field, each[field as keyof GraphNode]);

    if (!same(node.name || undefined, old.name || undefined)) set({ of: "node", id, field: "name", value: node.name });
    if (full.position && !same(full.position, old.position)) set({ of: "node", id, field: "position", value: full.position });
    for (const field of FIELDS[node.kind]) {
      if (field === "cases" && full.kind === "branch" && old.kind === "branch") compareWays(id, field, full.cases, old.cases);
      else if (field === "turns" && full.kind === "sequence" && old.kind === "sequence") compareWays(id, field, full.turns, old.turns);
      else if (!same(valueOf(full, field), valueOf(old, field))) set({ of: "node", id, field, value: valueOf(full, field) } as Edit);
    }
    const ways = new Set(full.kind === "branch" ? full.cases.map((each) => each.id) : []);
    if (full.kind === "options" && old.kind === "options") compareOptions(id, full.options, old.options);
    else if (full.kind !== "sequence") {
      const before = new Map(outletsOf(old).map(({ key, target }) => [key, target]));
      for (const { key, target } of outletsOf(full)) {
        if (target === undefined || ways.has(key) || (before.get(key) !== undefined && isSameLink(target, before.get(key)!))) continue;
        links.push({ of: "node", id, field: "link", key, value: target });
      }
    }
    if (full.kind === "passage" && full.text !== (old as PassageNode).text) texts.push({ of: "passage", id, text: full.text });
  }

  if (!same(after.startPosition, before.startPosition)) edits.push({ of: "conversation", field: "startPosition", value: after.startPosition });
  if (after.title !== before.title) edits.push({ of: "conversation", field: "name", value: after.title });
  if (!isSameLink(after.start, before.start)) links.push({ of: "conversation", field: "start", value: after.start });
  for (const [id, { stackId }] of known) {
    // What's still in a Stack goes and comes back with it.
    if (!kept.has(id) && (stackId === undefined || kept.has(stackId))) deleted.push({ of: "node", id, field: "deleted", value: true });
  }
  return { edits: [...exits, ...created, ...edits, ...links, ...deleted], texts };
}

/** As it comes back from the server, so that it can be compared with that. */
const tidy = (field: keyof NodeFields, value: unknown): unknown =>
  field === "mutations" ? (value as ReadonlyArray<StateMutation>).map(tidyMutation) : field === "onceOnly" || field === "secret" ? value || undefined : value;

function tidyMutation(mutation: StateMutation): StateMutation {
  switch (mutation.op) {
    case "set": case "lock": case "unlock": return mutation;
    case "increment": return { ...mutation, value: Number(mutation.value) || 0 };
    case "toggle": return { ...mutation, value: true };
  }
}

/**
 * New places that put these ids in this order, for as few of them as possible. What someone else
 * moves or adds at the same time then mostly stays where they put it.
 */
export function placesFor(ids: ReadonlyArray<string>, placeOf: (id: string) => number | undefined): Map<string, number> {
  const old = ids.map(placeOf);
  // The longest run that's in order already stays.
  const best: { length: number; previous: number }[] = [];
  let end = -1;
  for (const [i, place] of old.entries()) {
    if (place === undefined) {
      best.push({ length: 0, previous: -1 });
      continue;
    }
    let [length, previous] = [1, -1];
    for (let j = 0; j < i; j++) {
      if (old[j] !== undefined && old[j]! < place && best[j].length + 1 > length) [length, previous] = [best[j].length + 1, j];
    }
    best.push({ length, previous });
    if (end < 0 || length > best[end].length) end = i;
  }
  const staying = new Set<number>();
  for (let i = end; i >= 0; i = best[i].previous) staying.add(i);

  const places = new Map<string, number>();
  let low: number | undefined;
  for (let i = 0; i < ids.length; ) {
    if (staying.has(i)) {
      low = old[i++];
      continue;
    }
    let next = i;
    while (next < ids.length && !staying.has(next)) next++;
    const high = next < ids.length ? old[next] : undefined;
    const count = next - i;
    const [from, step] = low === undefined
      ? high === undefined ? [0, 1] : [high - count - 1, 1]
      : [low, high === undefined ? 1 : (high - low) / (count + 1)];
    for (let k = 1; i < next; i++, k++) places.set(ids[i], from + step * k);
    // Halved too often to fit anything between.
    if (step < 1e-6) return new Map(ids.map((id, position) => [id, position + 1]));
  }
  return places;
}
