import { Schema } from "effect";

export type StateVarType = "boolean" | "number" | "string" | "enum";

export type StateVarScope = "global" | "character" | "conversation";

export type KvPrimitive = string | number | boolean;

export interface StateVariableDef {
  readonly key: string;
  readonly type: StateVarType;
  readonly scope: StateVarScope;
  readonly voiceId?: string;
  readonly defaultValue: KvPrimitive;
  readonly enumValues?: ReadonlyArray<string>;
  readonly description?: string;
}

export function formatScopedVarPath(
  def: StateVariableDef | undefined,
  fallbackKey: string
): string {
  if (!def) return fallbackKey || "?";
  if (def.scope === "global") return `global.${def.key}`;
  if (def.scope === "conversation") return `conv.${def.key}`;
  const spk = def.voiceId ? def.voiceId.replace(/^spk_/, "") : "unassigned";
  return `char.${spk}.${def.key}`;
}

export type CompareOp = "eq" | "neq" | "lt" | "lte" | "gt" | "gte" | "contains";

export type ConditionLogic = "and" | "or";

export interface CompareExpr {
  readonly kind: "compare";
  readonly id: string;
  readonly key: string;
  readonly op: CompareOp;
  readonly value: KvPrimitive;
}

export interface GroupExpr {
  readonly kind: "group";
  readonly id: string;
  readonly logic: ConditionLogic;
  readonly negate?: boolean;
  readonly rules: ReadonlyArray<ConditionExpr>;
}

export type ConditionExpr = CompareExpr | GroupExpr;

export const CompareOpSchema = Schema.Literals([
  "eq",
  "neq",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
]);

export const ConditionLogicSchema = Schema.Literals(["and", "or"]);

export const KvPrimitiveSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
]);

export const CompareExprSchema = Schema.Struct({
  kind: Schema.Literal("compare"),
  id: Schema.String,
  key: Schema.String,
  op: CompareOpSchema,
  value: KvPrimitiveSchema,
});

export const ConditionExprSchema: Schema.Codec<ConditionExpr> = Schema.suspend(() =>
  Schema.Union([
    CompareExprSchema,
    Schema.Struct({
      kind: Schema.Literal("group"),
      id: Schema.String,
      logic: ConditionLogicSchema,
      negate: Schema.optional(Schema.Boolean),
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

export function getAllowedCompareOps(type: StateVarType): ReadonlyArray<CompareOp> {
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
  type: StateVarType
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

export function defaultValueForDef(def: StateVariableDef): KvPrimitive {
  return def.defaultValue;
}

export function defaultValueForType(
  type: StateVarType,
  enumValues?: ReadonlyArray<string>
): KvPrimitive {
  switch (type) {
    case "boolean":
      return true;
    case "number":
      return 0;
    case "enum":
      return enumValues?.[0] ?? "";
    case "string":
      return "";
  }
}

export function coerceValueForDef(
  raw: string | number | boolean,
  def: StateVariableDef
): KvPrimitive {
  if (def.type === "boolean") {
    return typeof raw === "boolean" ? raw : String(raw) === "true";
  }
  if (def.type === "number") {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const str = String(raw);
  if (def.type === "enum" && def.enumValues && def.enumValues.length > 0) {
    return def.enumValues.includes(str) ? str : def.enumValues[0];
  }
  return str;
}

export function isValueValidForDef(value: KvPrimitive, def: StateVariableDef): boolean {
  switch (def.type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "enum":
      return (
        typeof value === "string" &&
        Boolean(def.enumValues && def.enumValues.includes(value))
      );
  }
}

export function createCompareRule(def: StateVariableDef | undefined, makeId: (p: string) => string): CompareExpr {
  const ops = def ? getAllowedCompareOps(def.type) : (["eq"] as const);
  return {
    kind: "compare",
    id: makeId("cmp"),
    key: def?.key ?? "",
    op: ops[0],
    value: def ? def.defaultValue : true,
  };
}

export function createGroupRule(
  logic: ConditionLogic,
  initialRules: ReadonlyArray<ConditionExpr>,
  makeId: (p: string) => string
): GroupExpr {
  return {
    kind: "group",
    id: makeId("grp"),
    logic,
    negate: false,
    rules: initialRules,
  };
}

function formatLiteral(value: KvPrimitive): string {
  return typeof value === "string" ? `"${value}"` : String(value);
}

/**
 * Renders a ConditionExpr into a concise, human-readable boolean expression
 * suitable for node chips, playtest badges, and tooltips.
 */
export function formatCondition(expr: ConditionExpr | undefined): string {
  if (!expr) return "";
  if (expr.kind === "compare") {
    const key = expr.key.trim() || "?";
    return `${key} ${COMPARE_OP_LABELS[expr.op]} ${formatLiteral(expr.value)}`;
  }
  if (expr.rules.length === 0) return expr.negate ? "false" : "true";
  const joiner = expr.logic === "and" ? " AND " : " OR ";
  const inner = expr.rules.map((r) => {
    const text = formatCondition(r);
    return r.kind === "group" && r.rules.length > 1 ? `(${text})` : text;
  }).join(joiner);
  return expr.negate ? `NOT (${inner})` : inner;
}

export interface ConditionEvalResult {
  readonly passed: boolean;
  readonly reason: string;
}

/**
 * Evaluates a typed ConditionExpr against the current State Variable snapshot.
 */
export function evaluateCondition(
  expr: ConditionExpr | undefined,
  state: Record<string, KvPrimitive>,
  schemaMap: ReadonlyMap<string, StateVariableDef>
): ConditionEvalResult {
  if (!expr) return { passed: true, reason: "always visible" };

  if (expr.kind === "compare") {
    const key = expr.key.trim();
    const def = schemaMap.get(key);
    if (!key || !def) {
      return { passed: false, reason: `unknown state var "${key || "?"}"` };
    }
    const actual = key in state ? state[key] : def.defaultValue;
    const expected = expr.value;
    let passed = false;

    switch (expr.op) {
      case "eq":
        passed = actual === expected;
        break;
      case "neq":
        passed = actual !== expected;
        break;
      case "lt":
        passed = typeof actual === "number" && typeof expected === "number" && actual < expected;
        break;
      case "lte":
        passed = typeof actual === "number" && typeof expected === "number" && actual <= expected;
        break;
      case "gt":
        passed = typeof actual === "number" && typeof expected === "number" && actual > expected;
        break;
      case "gte":
        passed = typeof actual === "number" && typeof expected === "number" && actual >= expected;
        break;
      case "contains":
        passed =
          typeof actual === "string" &&
          typeof expected === "string" &&
          actual.toLowerCase().includes(expected.toLowerCase());
        break;
    }

    return {
      passed,
      reason: `${key} is ${formatLiteral(actual)} (need ${COMPARE_OP_LABELS[expr.op]} ${formatLiteral(expected)})`,
    };
  }

  if (expr.rules.length === 0) {
    const emptyPassed = expr.negate ? false : true;
    return { passed: emptyPassed, reason: emptyPassed ? "empty group" : "negated empty group" };
  }

  const results = expr.rules.map((r) => evaluateCondition(r, state, schemaMap));
  const rawPassed =
    expr.logic === "and"
      ? results.every((r) => r.passed)
      : results.some((r) => r.passed);
  const passed = expr.negate ? !rawPassed : rawPassed;

  const failingReasons = results.filter((r) => !r.passed).map((r) => r.reason);
  const reason = passed
    ? formatCondition(expr)
    : expr.negate
      ? `NOT condition matched (${formatCondition({ ...expr, negate: false })})`
      : failingReasons.join(expr.logic === "and" ? " & " : " | ") || formatCondition(expr);

  return { passed, reason };
}

/**
 * Collects type/schema errors anywhere inside a ConditionExpr tree.
 */
export function validateConditionExpr(
  expr: ConditionExpr,
  schemaMap: ReadonlyMap<string, StateVariableDef>
): string[] {
  const errors: string[] = [];

  if (expr.kind === "compare") {
    const key = expr.key.trim();
    if (!key) {
      errors.push("Condition rule is missing a state variable.");
      return errors;
    }
    const def = schemaMap.get(key);
    if (!def) {
      errors.push(`Condition references undefined state variable "${key}".`);
      return errors;
    }
    const allowedOps = getAllowedCompareOps(def.type);
    if (!allowedOps.includes(expr.op)) {
      errors.push(
        `Operator "${COMPARE_OP_LABELS[expr.op]}" is not valid for ${def.type} variable "${key}".`
      );
    }
    if (!isValueValidForDef(expr.value, def)) {
      errors.push(
        `Condition value ${formatLiteral(expr.value)} does not match ${def.type} variable "${key}".`
      );
    }
    return errors;
  }

  for (const child of expr.rules) {
    errors.push(...validateConditionExpr(child, schemaMap));
  }
  return errors;
}

export function buildInitialStateFromSchema(
  defs: ReadonlyArray<StateVariableDef>
): Record<string, KvPrimitive> {
  const out: Record<string, KvPrimitive> = {};
  for (const def of defs) {
    if (def.key.trim()) out[def.key] = def.defaultValue;
  }
  return out;
}
