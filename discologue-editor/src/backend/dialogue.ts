import type {
  CompareExpr,
  CompareOp,
  ConditionExpr,
  GroupExpr,
  PassageNode,
  ResponseOption,
  Signal,
  StateMutation,
  StateValue,
  StateVariable,
  StateVariableType,
  Voice,
} from "../domain/schema";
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

export function readStateVariable(row: Stored.StateVariable, deletedVoices: ReadonlySet<string>): StateVariable {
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
  return expr.kind === "group"
    ? { tag: "Group", value: { logic: { tag: expr.logic === "or" ? "Or" : "And" }, negated: expr.negate } }
    : {
        tag: "Comparison",
        value: {
          stateVariableId: storeId(expr.variableId),
          operator: { tag: STORED_COMPARE_OPS[expr.op] },
          value: storeValue(expr.value),
        },
      };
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
  const rules: ConditionExpr[] = [];
  keepRules(rules);
  const logic = rule.value.logic.tag === "Or" ? "or" : "and";
  return { kind: "group", logic, negate: rule.value.negated, rules } satisfies GroupExpr;
}

// ---- What a Response Option does ----

export function storeMutation(mutation: StateMutation): Stored.StateMutation {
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

// ---- Passages ----

/** Links to a Passage that isn't `live` lead nowhere. */
export function readOption(option: Stored.PassageOption, live: ReadonlySet<string>): ResponseOption {
  const targetId = readId(option.targetPassageId);
  return {
    id: String(option.passageOptionId),
    text: option.text,
    targetId: targetId !== null && live.has(targetId) ? targetId : null,
    condition: option.condition && readCondition(option.condition),
    mutations: option.mutations.map(readMutation),
    signals: option.signals.map(readSignal),
    toneTag: option.toneTag,
  };
}

export function readPassage(
  passage: Stored.Passage,
  text: string,
  options: Stored.PassageOption[],
  live: ReadonlySet<string>,
): PassageNode {
  return {
    id: String(passage.passageId),
    title: passage.title,
    voiceId: readId(passage.voiceId),
    text,
    skillCheck: passage.skillCheck,
    position: { x: passage.positionX, y: passage.positionY },
    options: options.filter((option) => option.passageId === passage.passageId).map((option) => readOption(option, live)),
  };
}
