import { Schema } from "effect";

export const StateValueSchema = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);
export type StateValue = typeof StateValueSchema.Type;

export const StateVariableTypeSchema = Schema.Literals(["boolean", "number", "string", "enum"]);
export type StateVariableType = typeof StateVariableTypeSchema.Type;

export const StateVariableScopeSchema = Schema.Literals(["global", "character", "conversation"]);
export type StateVariableScope = typeof StateVariableScopeSchema.Type;

export const StateVariableSchema = Schema.Struct({
  /** Stays the same when it's renamed. */
  id: Schema.String,
  name: Schema.String,
  type: StateVariableTypeSchema,
  scope: StateVariableScopeSchema,
  /** The Voice it belongs to, when character-scoped. */
  voiceId: Schema.optional(Schema.String),
  defaultValue: StateValueSchema,
  enumValues: Schema.optional(Schema.Array(Schema.String)),
  description: Schema.optional(Schema.String),
  /** Returns to its default each time the Conversation starts. Only when conversation-scoped. */
  autoReset: Schema.optional(Schema.Boolean),
  /** Whether it was deleted by itself, or went away with its Voice. */
  deleted: Schema.optional(Schema.Literals(["itself", "voice"])),
});
export type StateVariable = typeof StateVariableSchema.Type;

/** A State Variable, with a name that tells it apart from those of other Voices. */
export type KnownVariable = StateVariable & { readonly label: string };
/** By id, and including deleted ones. */
export type VariableMap = ReadonlyMap<string, KnownVariable>;

/** A Check of the Conversation, as far as it matters to what refers to it. */
export type KnownCheck = {
  readonly id: string;
  readonly name: string;
  /** Missing when it has none. */
  readonly voiceName?: string;
  readonly deleted?: boolean;
};

/** What Conditions and State Mutations can refer to, by id, and including what was deleted. */
export type References = {
  readonly variables: VariableMap;
  readonly checks: ReadonlyMap<string, KnownCheck>;
};

export const CompareOpSchema = Schema.Literals(["eq", "neq", "lt", "lte", "gt", "gte", "contains"]);
export type CompareOp = typeof CompareOpSchema.Type;

export const ConditionLogicSchema = Schema.Literals(["and", "or"]);
export type ConditionLogic = typeof ConditionLogicSchema.Type;

export const CompareExprSchema = Schema.Struct({
  kind: Schema.Literal("compare"),
  /** Null while unfinished. */
  variableId: Schema.NullOr(Schema.String),
  op: CompareOpSchema,
  value: StateValueSchema,
});
export type CompareExpr = typeof CompareExprSchema.Type;

export const CheckOutcomeSchema = Schema.Literals(["notAttempted", "succeeded", "failed"]);
export type CheckOutcome = typeof CheckOutcomeSchema.Type;

/** How a Check of the same Conversation went the last time. */
export const CheckExprSchema = Schema.Struct({
  kind: Schema.Literal("check"),
  checkId: Schema.String,
  result: CheckOutcomeSchema,
});
export type CheckExpr = typeof CheckExprSchema.Type;

export interface GroupExpr {
  readonly kind: "group";
  readonly logic: ConditionLogic;
  readonly negate: boolean;
  readonly rules: ReadonlyArray<ConditionExpr>;
}

export type ConditionExpr = CompareExpr | CheckExpr | GroupExpr;

export const ConditionExprSchema: Schema.Codec<ConditionExpr> = Schema.suspend(() =>
  Schema.Union([
    CompareExprSchema,
    CheckExprSchema,
    Schema.Struct({
      kind: Schema.Literal("group"),
      logic: ConditionLogicSchema,
      negate: Schema.Boolean,
      rules: Schema.Array(ConditionExprSchema),
    }),
  ])
);

export const COMPARE_OP_LABELS: Record<CompareOp, string> = {
  eq: "==",
  neq: "!=",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
  contains: "contains",
};

export const CHECK_OUTCOME_LABELS: Record<CheckOutcome, string> = {
  notAttempted: "not attempted",
  succeeded: "succeeded",
  failed: "failed",
};

export function getAllowedCompareOps(type: StateVariableType): ReadonlyArray<CompareOp> {
  switch (type) {
    case "boolean":
      return ["eq", "neq"];
    case "number":
      return ["eq", "neq", "gt", "gte", "lt", "lte"];
    case "enum":
      return ["eq", "neq"];
    case "string":
      return ["eq", "neq", "contains"];
  }
}

export function getAllowedMutationOps(
  type: StateVariableType
): ReadonlyArray<"set" | "increment" | "toggle"> {
  switch (type) {
    case "boolean":
      return ["set", "toggle"];
    case "number":
      return ["set", "increment"];
    case "string":
    case "enum":
      return ["set"];
  }
}

type ValueRule = Pick<StateVariable, "type" | "enumValues">;

/** Whether it's only on the way to another number, like "-", or the "-0" of "-0.5". That would come back
 * to the field as "0", and spoil what's typed next. */
export const isHalfwayNumber = (typed: string): boolean => typed === "" || Object.is(Number(typed), -0);

export function coerceValue(raw: StateValue, variable: ValueRule): StateValue {
  if (variable.type === "boolean") {
    return typeof raw === "boolean" ? raw : String(raw) === "true";
  }
  if (variable.type === "number") {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const str = String(raw);
  if (variable.type === "enum" && variable.enumValues && variable.enumValues.length > 0) {
    return variable.enumValues.includes(str) ? str : variable.enumValues[0];
  }
  return str;
}

export function isValueValid(value: StateValue, variable: ValueRule): boolean {
  switch (variable.type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "enum":
      return typeof value === "string" && Boolean(variable.enumValues?.includes(value));
  }
}

export function createCompareRule(variable: StateVariable | undefined): CompareExpr {
  return {
    kind: "compare",
    variableId: variable?.id ?? null,
    op: "eq",
    value: variable ? variable.defaultValue : true,
  };
}

export const createCheckRule = (checkId: string): CheckExpr => ({ kind: "check", checkId, result: "succeeded" });

export function createGroupRule(logic: ConditionLogic, rules: ReadonlyArray<ConditionExpr>): GroupExpr {
  return { kind: "group", logic, negate: false, rules };
}

function formatLiteral(value: StateValue): string {
  return typeof value === "string" ? `"${value}"` : String(value);
}

/** What to call a State Variable that something refers to, whatever has become of it. */
export function variableLabel(variableId: string | null, variables: VariableMap): string {
  if (variableId === null) return "?";
  const variable = variables.get(variableId);
  if (!variable) return "missing variable";
  return variable.deleted ? `${variable.label} (deleted)` : variable.label;
}

/** The same for a Check. */
export function checkLabel(checkId: string, checks: References["checks"]): string {
  const check = checks.get(checkId);
  if (!check) return "missing Check";
  return check.deleted ? `${check.name} (deleted)` : check.name;
}

/**
 * Renders a ConditionExpr into a concise, human-readable boolean expression
 * suitable for node chips, playtest badges, and tooltips.
 */
export function formatCondition(expr: ConditionExpr | undefined, known: References): string {
  if (!expr) return "";
  if (expr.kind === "compare") {
    return `${variableLabel(expr.variableId, known.variables)} ${COMPARE_OP_LABELS[expr.op]} ${formatLiteral(expr.value)}`;
  }
  if (expr.kind === "check") return `${checkLabel(expr.checkId, known.checks)} ${CHECK_OUTCOME_LABELS[expr.result]}`;
  if (expr.rules.length === 0) return expr.negate ? "false" : "true";
  const joiner = expr.logic === "and" ? " AND " : " OR ";
  const inner = expr.rules.map((r) => {
    const text = formatCondition(r, known);
    return r.kind === "group" && !r.negate && r.rules.length > 1 ? `(${text})` : text;
  }).join(joiner);
  return expr.negate ? `NOT (${inner})` : inner;
}

/** What a Condition is about, by the ids of State Variables and Checks. */
export type Facts = {
  readonly values: Readonly<Record<string, StateValue>>;
  /** Whether each Check that was attempted succeeded the last time. */
  readonly results: Readonly<Record<string, boolean>>;
};

/** How the rules worked out a Condition. */
export type Verdict = {
  /** Null when any part of it can't be worked out. */
  readonly met: boolean | null;
  /** Those of a group's rules, in order. */
  readonly rules: ReadonlyArray<Verdict>;
};

/** Says why a Condition isn't met. */
export const explainUnmet = (expr: ConditionExpr, verdict: Verdict, facts: Facts, known: References): string =>
  findObstacles(expr, known)[0]?.message ?? whyUnmet(expr, verdict, facts, known);

/** Only for a Condition without obstacles. */
function whyUnmet(expr: ConditionExpr, { rules }: Verdict, facts: Facts, known: References): string {
  if (expr.kind === "check") {
    const result = outcomeOf(facts.results[expr.checkId]);
    const { name } = known.checks.get(expr.checkId)!;
    return `${name} ${result === "notAttempted" ? "wasn't attempted" : result} (need ${CHECK_OUTCOME_LABELS[expr.result]})`;
  }
  if (expr.kind === "compare") {
    const { id, label } = known.variables.get(expr.variableId!)!;
    return `${label} is ${formatLiteral(facts.values[id])} (need ${COMPARE_OP_LABELS[expr.op]} ${formatLiteral(expr.value)})`;
  }
  if (expr.rules.length === 0) return "negated empty group";
  if (expr.negate) return `NOT condition matched (${formatCondition({ ...expr, negate: false }, known)})`;
  return expr.rules
    .flatMap((rule, index) => (rules[index].met ? [] : [whyUnmet(rule, rules[index], facts, known)]))
    .join(expr.logic === "and" ? " & " : " | ");
}

/** Given whether a Check succeeded the last time. */
export const outcomeOf = (succeeded: boolean | undefined): CheckOutcome =>
  succeeded === undefined ? "notAttempted" : succeeded ? "succeeded" : "failed";

export type ConditionProblem = {
  readonly message: string;
  /** The State Variable that doesn't fit, when there is one. */
  readonly variableId?: string;
};

/** What keeps a Condition from being worked out at all. */
function findObstacles(expr: ConditionExpr, known: References): ConditionProblem[] {
  if (expr.kind === "group") return expr.rules.flatMap((rule) => findObstacles(rule, known));
  if (expr.kind === "check") {
    const check = known.checks.get(expr.checkId);
    if (!check) return [{ message: "Condition uses a Check that doesn't exist." }];
    return check.deleted ? [{ message: `Condition uses the deleted Check "${check.name}".` }] : [];
  }
  const { variableId } = expr;
  if (variableId === null) return [{ message: "Condition rule is missing a State Variable." }];
  const variable = known.variables.get(variableId);
  if (!variable) return [{ message: "Condition uses a State Variable that doesn't exist." }];
  if (variable.deleted) return [{ message: `Condition uses the deleted State Variable "${variable.label}".`, variableId }];
  if (!getAllowedCompareOps(variable.type).includes(expr.op)) {
    return [{ message: `Operator "${COMPARE_OP_LABELS[expr.op]}" is not valid for ${variable.type} variable "${variable.label}".`, variableId }];
  }
  if (!isValueValid(expr.value, { type: variable.type === "enum" ? "string" : variable.type })) {
    return [{ message: `Condition value ${formatLiteral(expr.value)} does not match ${variable.type} variable "${variable.label}".`, variableId }];
  }
  return [];
}

/** Everything someone should fix in a Condition. */
export function validateCondition(expr: ConditionExpr, known: References): ConditionProblem[] {
  return [...findObstacles(expr, known), ...findRemovedEnumValues(expr, known.variables)];
}

/** These can still be worked out: a State Variable never has a value that was removed from it. */
function findRemovedEnumValues(expr: ConditionExpr, variables: VariableMap): ConditionProblem[] {
  if (expr.kind === "group") return expr.rules.flatMap((rule) => findRemovedEnumValues(rule, variables));
  if (expr.kind === "check") return [];
  const variable = expr.variableId === null ? undefined : variables.get(expr.variableId);
  if (variable?.type !== "enum" || variable.deleted || isValueValid(expr.value, variable)) return [];
  return [{ message: `"${variable.label}" can no longer be ${formatLiteral(expr.value)}, which a Condition compares it to.`, variableId: variable.id }];
}

/** The State Variables a Condition refers to. */
export function conditionVariableIds(expr: ConditionExpr | undefined): string[] {
  if (!expr) return [];
  if (expr.kind === "group") return expr.rules.flatMap(conditionVariableIds);
  return expr.kind === "check" || expr.variableId === null ? [] : [expr.variableId];
}
