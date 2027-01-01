import type { SharedDefinitions } from "../domain/releases";
import type {
  Case,
  CheckOutcome,
  CompareExpr,
  CompareOp,
  ConditionExpr,
  ConversationGraph,
  DamagedText,
  GroupExpr,
  SequenceNode,
  Signal,
  StateMutation,
  StateValue,
  StateVariable,
  StateVariableType,
  Turn,
  Voice,
} from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";
import { NEXT, OTHERWISE } from "../domain/nodes";
import { type Content, type Edit, type NodeContent, type NodeRecord, type OptionFields, type OptionRecord, createSceneReader } from "../editing/content";
import type { TextUpdate } from "../editing/texts";
import type * as Stored from "../spacetime_bindings/types";

/**
 * Between how the server stores dialogue and how the editor works with it. This is the only place
 * that knows both, and nothing may be lost on the way there and back.
 */

const readId = (id: bigint | undefined) => (id === undefined ? null : String(id));
const storeId = (id: string | null) => (id === null ? undefined : BigInt(id));

/** The other way round. Every value has to be different. */
function invert<From extends string, To extends string>(names: Record<From, To>) {
  return Object.fromEntries(Object.entries(names).map(([from, to]) => [to, from])) as Record<To, From>;
}

// ---- State Variables and Voices ----

const VARIABLE_TYPES: Record<Stored.StateVariableType["tag"], StateVariableType> = {
  Boolean: "boolean",
  Number: "number",
  Text: "string",
  Enum: "enum",
};
const STORED_VARIABLE_TYPES = invert(VARIABLE_TYPES);

export const storeVariableType = (type: StateVariableType): Stored.StateVariableType => ({
  tag: STORED_VARIABLE_TYPES[type],
});

export function storeValue(value: StateValue): Stored.StateValue {
  switch (typeof value) {
    case "boolean": return { tag: "Boolean", value };
    case "number": return { tag: "Number", value };
    case "string": return { tag: "Text", value };
  }
}

/** What a State Variable has in common with its copy in a release. */
type VariableRow = Omit<Stored.StateVariable, "gameId" | "created" | "updated">;

export function readStateVariable(row: VariableRow, deletedVoices: ReadonlySet<string>): StateVariable {
  const voiceId = row.belongsTo.tag === "Voice" ? String(row.belongsTo.value) : undefined;
  const scope = { Game: "global", Voice: "character", Conversation: "conversation" } as const;
  return {
    id: String(row.stateVariableId),
    name: row.name,
    type: VARIABLE_TYPES[row.valueType.tag],
    scope: scope[row.belongsTo.tag],
    voiceId,
    defaultValue: row.defaultValue.value,
    enumValues: row.valueType.tag === "Enum" ? row.enumValues : undefined,
    description: row.description,
    autoReset: row.autoReset || undefined,
    deleted: row.deleted ? "itself" : voiceId !== undefined && deletedVoices.has(voiceId) ? "voice" : undefined,
  };
}

export function readVoice(row: Stored.ConversationVoice, serverUri: string): Voice {
  return {
    id: String(row.voiceId),
    name: row.name,
    identifier: row.identifier,
    title: row.title,
    color: row.color,
    portraitUrl: row.portraitPath && new URL(row.portraitPath, serverUri.replace(/^ws/, "http")).href,
    deleted: row.deleted || undefined,
  };
}

// ---- Conditions ----

const COMPARE_OPS: Record<Stored.CompareOperator["tag"], CompareOp> = {
  Eq: "eq",
  Neq: "neq",
  Gte: "gte",
  Gt: "gt",
  Lte: "lte",
  Lt: "lt",
  Contains: "contains",
};
const STORED_COMPARE_OPS = invert(COMPARE_OPS);

const CHECK_OUTCOMES: Record<Stored.CheckResult["tag"], CheckOutcome> = {
  NotAttempted: "notAttempted",
  Succeeded: "succeeded",
  Failed: "failed",
};
const STORED_CHECK_OUTCOMES = invert(CHECK_OUTCOMES);

export function storeCondition(condition: ConditionExpr): Stored.Condition {
  const parts: Stored.ConditionPart[] = [];
  const add = (expr: ConditionExpr, within: number | undefined) => {
    const position = parts.length;
    parts.push({ within, rule: storeRule(expr) });
    if (expr.kind === "group") for (const rule of expr.rules) add(rule, position);
  };
  add(condition, undefined);
  return { parts };
}

function storeRule(expr: ConditionExpr): Stored.ConditionRule {
  switch (expr.kind) {
    case "group":
      return { tag: "Group", value: { logic: { tag: expr.logic === "or" ? "Or" : "And" }, negated: expr.negate } };
    case "check":
      return { tag: "Check", value: { checkId: BigInt(expr.checkId), result: { tag: STORED_CHECK_OUTCOMES[expr.result] } } };
    case "compare":
      return {
        tag: "Comparison",
        value: {
          stateVariableId: storeId(expr.variableId),
          operator: { tag: STORED_COMPARE_OPS[expr.op] },
          value: storeValue(expr.value),
        },
      };
  }
}

/** An unfinished rule. It keeps a Response Option unavailable, and is pointed out to the writer. */
const UNREADABLE: CompareExpr = { kind: "compare", variableId: null, op: "eq", value: true };

export function readCondition(condition: Stored.Condition): ConditionExpr {
  const groups = new Map<number, ConditionExpr[]>();
  let whole: ConditionExpr | undefined;
  for (const [position, { within, rule }] of condition.parts.entries()) {
    const expr = readRule(rule, (rules) => groups.set(position, rules));
    const siblings = within === undefined ? undefined : groups.get(within);
    if (siblings) siblings.push(expr);
    else if (position === 0 && within === undefined) whole = expr;
    // A rule outside of any group. Leaving it out could make something available that shouldn't be.
    else return UNREADABLE;
  }
  return whole ?? UNREADABLE;
}

function readRule(rule: Stored.ConditionRule, keepRules: (rules: ConditionExpr[]) => void): ConditionExpr {
  if (rule.tag === "Comparison") {
    return {
      kind: "compare",
      variableId: readId(rule.value.stateVariableId),
      op: COMPARE_OPS[rule.value.operator.tag],
      value: rule.value.value.value,
    };
  }
  if (rule.tag === "Check") {
    return { kind: "check", checkId: String(rule.value.checkId), result: CHECK_OUTCOMES[rule.value.result.tag] };
  }
  const rules: ConditionExpr[] = [];
  keepRules(rules);
  const logic = rule.value.logic.tag === "Or" ? "or" : "and";
  return { kind: "group", logic, negate: rule.value.negated, rules } satisfies GroupExpr;
}

// ---- What an Effect does ----

export function storeMutation(mutation: StateMutation): Stored.StateMutation {
  if ("checkId" in mutation) {
    const change: Stored.StateChange = { tag: mutation.op === "lock" ? "Lock" : "Unlock", value: BigInt(mutation.checkId) };
    return { id: mutation.id, stateVariableId: undefined, change };
  }
  const change = (): Stored.StateChange => {
    switch (mutation.op) {
      case "set": return { tag: "Set", value: storeValue(mutation.value) };
      case "increment": return { tag: "Increment", value: Number(mutation.value) || 0 };
      case "toggle": return { tag: "Toggle" };
    }
  };
  return { id: mutation.id, stateVariableId: storeId(mutation.variableId), change: change() };
}

export function readMutation(mutation: Stored.StateMutation): StateMutation {
  const base = { id: mutation.id, variableId: readId(mutation.stateVariableId) };
  switch (mutation.change.tag) {
    case "Set": return { ...base, op: "set", value: mutation.change.value.value };
    case "Increment": return { ...base, op: "increment", value: mutation.change.value };
    case "Toggle": return { ...base, op: "toggle", value: true };
    case "Lock": return { id: mutation.id, checkId: String(mutation.change.value), op: "lock" };
    case "Unlock": return { id: mutation.id, checkId: String(mutation.change.value), op: "unlock" };
  }
}

export const storeSignal = (signal: Signal): Stored.Signal => ({
  id: signal.id,
  name: signal.name,
  fields: signal.fields.map((field) => ({ name: field.name, value: storeValue(field.value) })),
});

export const readSignal = (signal: Stored.Signal): Signal => ({
  id: signal.id,
  name: signal.name,
  fields: signal.fields.map((field) => ({ name: field.name, value: field.value.value })),
});

// ---- Nodes and Response Options ----

const microseconds = (at: { microsSinceUnixEpoch: bigint }) => Number(at.microsSinceUnixEpoch);

export const readNode = (row: Stored.Node): NodeRecord =>
  ({ ...readNodeFields(row), createdAt: microseconds(row.created.at), ...readKept(row) });

export const readOption = (row: Stored.ResponseOption): OptionRecord =>
  ({ nodeId: String(row.nodeId), place: row.place, ...readOptionFields(row), ...readKept(row) });

// What the copies in a release have too.

const readNodeFields = ({ name, position, within, content, secret }: Stored.Node | Stored.NodeCopy): NodeContent & Pick<NodeRecord, "name" | "position" | "within"> => ({
  name: name || undefined,
  position,
  within: within && { stackId: String(within.stackId), place: within.place },
  ...readNodeContent(content, secret),
});

const readOptionFields = (row: Stored.ResponseOption | Stored.ResponseOptionCopy): Omit<OptionFields, "place"> => ({
  next: readId(row.next),
  condition: row.condition && readCondition(row.condition),
  hideWhenUnmet: row.hideWhenUnmet || undefined,
  toneTag: row.toneTag,
});

function readNodeContent(content: Stored.NodeContent, secret: boolean): NodeContent {
  switch (content.tag) {
    case "Passage": return { kind: "passage", voiceId: readId(content.value.voiceId), next: readId(content.value.next) };
    case "Options": return { kind: "options" };
    case "Check": {
      const { code, voiceId, difficulty, onceOnly, success, failure } = content.value;
      const ways = { success: readId(success), failure: readId(failure) };
      return { kind: "check", code, voiceId: readId(voiceId), difficulty, onceOnly: onceOnly || undefined, secret: secret || undefined, ...ways };
    }
    case "Branch": return { kind: "branch", cases: content.value.cases.map(readCase), otherwise: readId(content.value.otherwise) };
    case "Sequence": return { kind: "sequence", turns: content.value.turns.map(readTurn), after: content.value.afterLast.tag === "Loop" ? "loop" : "stay" };
    case "Effect": {
      const { mutations, signals, next } = content.value;
      return { kind: "effect", mutations: mutations.map(readMutation), signals: signals.map(readSignal), next: readId(next) };
    }
    case "Stack": return { kind: "stack", next: readId(content.value.next) };
    case "Portal": return { kind: "portal", exit: String(content.value.exitId) };
    case "Exit": return { kind: "exit", color: content.value.color, next: readId(content.value.next) };
  }
}

function storeNodeContent(content: NodeContent): Stored.NodeContent {
  switch (content.kind) {
    case "passage": return { tag: "Passage", value: { voiceId: storeId(content.voiceId), next: storeId(content.next) } };
    case "options": return { tag: "Options" };
    case "check": {
      const { code, voiceId, difficulty, onceOnly, success, failure } = content;
      return {
        tag: "Check",
        value: { code, voiceId: storeId(voiceId), difficulty, onceOnly: onceOnly ?? false, success: storeId(success), failure: storeId(failure) },
      };
    }
    case "branch": return { tag: "Branch", value: { cases: content.cases.map(storeCase), otherwise: storeId(content.otherwise) } };
    case "sequence": return { tag: "Sequence", value: { turns: content.turns.map(storeTurn), afterLast: storeAfterLast(content.after) } };
    case "effect": {
      const { mutations, signals, next } = content;
      return { tag: "Effect", value: { mutations: mutations.map(storeMutation), signals: signals.map(storeSignal), next: storeId(next) } };
    }
    case "stack": return { tag: "Stack", value: { next: storeId(content.next) } };
    case "portal": return { tag: "Portal", value: { exitId: BigInt(content.exit) } };
    case "exit": return { tag: "Exit", value: { color: content.color, next: storeId(content.next) } };
  }
}

const readCase = ({ id, condition, next }: Stored.BranchCase): Case =>
  ({ id: String(id), condition: condition && readCondition(condition), next: readId(next) });
const storeCase = ({ id, condition, next }: Case): Stored.BranchCase =>
  ({ id: BigInt(id), condition: condition && storeCondition(condition), next: storeId(next) });
const readTurn = ({ id, next }: Stored.SequenceTurn): Turn => ({ id: String(id), next: readId(next) });
const storeTurn = ({ id, next }: Turn): Stored.SequenceTurn => ({ id: BigInt(id), next: storeId(next) });
const storeAfterLast = (after: SequenceNode["after"]): Stored.AfterLast => ({ tag: after === "loop" ? "Loop" : "Stay" });

/**
 * In the order they were made, which the server doesn't promise. Yjs holds on to an update until
 * what it builds on has arrived, so many of them out of order take very long to apply.
 */
export const readTextUpdates = (rows: Iterable<Stored.NodeText>): TextUpdate[] =>
  [...rows]
    .sort((a, b) => Number(a.updateId - b.updateId))
    .map(({ nodeId, responseOptionId, update }) =>
      (responseOptionId === undefined ? { of: "passage", id: String(nodeId), update } : { of: "option", id: String(responseOptionId), update }));

const readKept = (row: { created: Stored.UserEditEvent; updated?: Stored.UserEditEvent; deleted?: Stored.UserEditEvent }) => ({
  deleted: row.deleted !== undefined,
  changedBy: String((row.deleted ?? row.updated ?? row.created).by),
});

// ---- Releases ----

/** What was copied for a release. It has only its own State Variables, as `withShared` adds the Game's. */
export function readContent(stored: Stored.ConversationContent): ConversationGraph {
  const { conversationId, name, identifier, start, startPosition } = stored.conversation;
  const options = stored.nodes.flatMap(({ nodeId, options }) => options.map((option, place) => ({ nodeId: String(nodeId), place, option })));
  const texts = {
    passage: new Map(stored.nodes.map((each) => [String(each.nodeId), each])),
    option: new Map(options.map(({ option }) => [String(option.responseOptionId), option])),
  };
  const kept = { deleted: false };
  const content: Content = {
    name,
    start: readId(start),
    startPosition,
    nodes: new Map(stored.nodes.map((row) => [String(row.nodeId), { ...readNodeFields(row), createdAt: microseconds(row.createdAt), ...kept }])),
    options: new Map(options.map(({ nodeId, place, option }) => [String(option.responseOptionId), { nodeId, place, ...readOptionFields(option), ...kept }])),
  };
  const damaged = (of: DamagedText["of"]) =>
    [...texts[of]].filter(([, each]) => each.damaged).map(([id]) => ({ of, id }));
  return {
    ...EMPTY_GRAPH,
    ...createSceneReader()(content, (of, id) => texts[of].get(id)?.text ?? "", () => undefined),
    id: String(conversationId),
    identifier,
    stateVariables: stored.stateVariables.map((row) =>
      readStateVariable({ ...row, belongsTo: { tag: "Conversation", value: conversationId }, deleted: undefined }, new Set())),
    damagedTexts: [...damaged("passage"), ...damaged("option")],
  };
}

/** What all of a Game's Conversations share, deleted things included, and when each last changed. */
export function readShared(voices: Iterable<Stored.GameVoice>, variables: Iterable<Stored.StateVariable>, serverUri: string): SharedDefinitions {
  const milliseconds = (at: { microsSinceUnixEpoch: bigint }) => microseconds(at) / 1000;
  const [storedVoices, storedVariables] = [[...voices], [...variables]];
  const deletedVoices = new Set(storedVoices.filter(({ voice }) => voice.deleted).map(({ voice }) => String(voice.voiceId)));
  return {
    voices: storedVoices.map(({ voice }) => readVoice(voice, serverUri)),
    stateVariables: storedVariables.map((row) => readStateVariable(row, deletedVoices)),
    changedAt: {
      voice: new Map(storedVoices.map(({ voice, changedAt }) => [String(voice.voiceId), milliseconds(changedAt)])),
      stateVariable: new Map(storedVariables.map((row) =>
        [String(row.stateVariableId), milliseconds((row.deleted ?? row.updated ?? row.created).at)])),
    },
  };
}

// ---- Edits ----

export function storeEdit(edit: Edit): Stored.Edit {
  switch (edit.of) {
    case "conversation": return conversationChange(edit);
    case "node": return storeNodeChange(edit.id, nodeChange(edit));
    case "option": return storeOptionChange(edit.id, optionChange(edit));
  }
}

export const storeTextUpdate = ({ of, id, update }: TextUpdate): Stored.Edit =>
  (of === "option" ? storeOptionChange : storeNodeChange)(id, { tag: "Text", value: update });

const storeNodeChange = (id: string, change: Stored.NodeChange): Stored.Edit =>
  ({ tag: "Node", value: { nodeId: BigInt(id), change } });
const storeOptionChange = (id: string, change: Stored.ResponseOptionChange): Stored.Edit =>
  ({ tag: "ResponseOption", value: { responseOptionId: BigInt(id), change } });

function conversationChange(edit: Extract<Edit, { of: "conversation" }>): Stored.Edit {
  switch (edit.field) {
    case "name": return { tag: "Rename", value: edit.value };
    case "start": return { tag: "SetStart", value: storeId(edit.value) };
    case "startPosition": return { tag: "SetStartPosition", value: edit.value };
  }
}

function nodeChange(edit: Extract<Edit, { of: "node" }>): Stored.NodeChange {
  switch (edit.field) {
    // Where it goes comes as changes of their own.
    case "created": return { tag: "Create", value: { position: { x: 0, y: 0 }, within: undefined, content: storeNodeContent(edit.value) } };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "name": return { tag: "Name", value: edit.value ?? "" };
    case "position": return { tag: "Position", value: edit.value };
    case "within": return { tag: "Within", value: edit.value && { stackId: BigInt(edit.value.stackId), place: edit.value.place } };
    case "link": return { tag: "Link", value: { outlet: storeOutlet(edit.key), target: storeId(edit.value) } };
    case "exit": return { tag: "Exit", value: BigInt(edit.value) };
    case "voiceId": return { tag: "Voice", value: storeId(edit.value) };
    case "code": return { tag: "Code", value: edit.value };
    case "difficulty": return { tag: "Difficulty", value: edit.value };
    case "onceOnly": return { tag: "OnceOnly", value: edit.value ?? false };
    case "secret": return { tag: "Secret", value: edit.value ?? false };
    case "cases": return { tag: "Cases", value: edit.value.map(storeCase) };
    case "turns": return { tag: "Turns", value: edit.value.map(storeTurn) };
    case "after": return { tag: "AfterLast", value: storeAfterLast(edit.value) };
    case "mutations": return { tag: "Mutations", value: edit.value.map(storeMutation) };
    case "signals": return { tag: "Signals", value: edit.value.map(storeSignal) };
  }
}

function storeOutlet(key: string): Stored.Outlet {
  switch (key) {
    case NEXT: return { tag: "Next" };
    case "success": return { tag: "Success" };
    case "failure": return { tag: "Failure" };
    case OTHERWISE: return { tag: "Otherwise" };
    default: return { tag: "Way", value: BigInt(key) };
  }
}

function optionChange(edit: Extract<Edit, { of: "option" }>): Stored.ResponseOptionChange {
  switch (edit.field) {
    case "created": return { tag: "Create", value: BigInt(edit.value) };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "place": return { tag: "Place", value: edit.value };
    case "next": return { tag: "Next", value: storeId(edit.value) };
    case "toneTag": return { tag: "ToneTag", value: edit.value };
    case "condition": return { tag: "Condition", value: edit.value && storeCondition(edit.value) };
    case "hideWhenUnmet": return { tag: "HideWhenUnmet", value: edit.value ?? false };
  }
}
