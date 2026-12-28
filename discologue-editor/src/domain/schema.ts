import { Data, Schema } from "effect";
import {
  type StateVariableDef,
  ConditionExprSchema,
  KvPrimitiveSchema,
} from "./expressions";

export {
  type CompareOp,
  type CompareExpr,
  type ConditionEvalResult,
  type ConditionExpr,
  type ConditionLogic,
  type GroupExpr,
  type KvPrimitive,
  type StateVarScope,
  type StateVarType,
  type StateVariableDef,
  COMPARE_OP_LABELS,
  buildInitialStateFromSchema,
  coerceValueForDef,
  createCompareRule,
  createGroupRule,
  defaultValueForType,
  evaluateCondition,
  formatCondition,
  formatScopedVarPath,
  getAllowedCompareOps,
  getAllowedMutationOps,
  isValueValidForDef,
  validateConditionExpr,
} from "./expressions";

export class StateTypeError extends Data.TaggedError("StateTypeError")<{
  readonly key: string;
  readonly expected: string;
  readonly received: unknown;
  readonly message: string;
}> {}

export const SkillCategorySchema = Schema.Literals([
  "intellect",
  "psyche",
  "physique",
  "motorics",
  "neutral",
]);
export type SkillCategory = typeof SkillCategorySchema.Type;

export const StateVarTypeSchema = Schema.Literals([
  "boolean",
  "number",
  "string",
  "enum",
]);

export const StateVarScopeSchema = Schema.Literals([
  "global",
  "character",
  "conversation",
]);

export const StateVariableDefSchema = Schema.Struct({
  key: Schema.String,
  type: StateVarTypeSchema,
  scope: StateVarScopeSchema,
  voiceId: Schema.optional(Schema.String),
  defaultValue: KvPrimitiveSchema,
  enumValues: Schema.optional(Schema.Array(Schema.String)),
  description: Schema.optional(Schema.String),
});

export const StateMutationSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  op: Schema.Literals(["set", "increment", "toggle"]),
  value: KvPrimitiveSchema,
});
export type StateMutation = typeof StateMutationSchema.Type;

export const SignalEmissionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  payload: Schema.String, // JSON string or plain text payload sent to Godot
});
export type SignalEmission = typeof SignalEmissionSchema.Type;

export const VoiceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  category: SkillCategorySchema,
  accent: Schema.String,
  portraitUrl: Schema.String,
});
export type Voice = typeof VoiceSchema.Type;

export const ResponseOptionSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  targetId: Schema.NullOr(Schema.String),
  condition: Schema.optional(ConditionExprSchema),
  mutations: Schema.Array(StateMutationSchema),
  signals: Schema.Array(SignalEmissionSchema),
  toneTag: Schema.optional(Schema.String),
});
export type ResponseOption = typeof ResponseOptionSchema.Type;

export const PositionSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
});
export type Position = typeof PositionSchema.Type;

export const PassageNodeSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  voiceId: Schema.String,
  text: Schema.String,
  skillCheck: Schema.optional(Schema.String),
  position: PositionSchema,
  options: Schema.Array(ResponseOptionSchema),
});
export type PassageNode = typeof PassageNodeSchema.Type;

export const ConversationGraphSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  title: Schema.String,
  subtitle: Schema.String,
  branch: Schema.String,
  revision: Schema.String,
  startNodeId: Schema.String,
  stateSchema: Schema.Array(StateVariableDefSchema),
  voices: Schema.Array(VoiceSchema),
  nodes: Schema.Array(PassageNodeSchema),
});
export type ConversationGraph = typeof ConversationGraphSchema.Type;

export interface GodotSignalEvent {
  id: string;
  timestamp: string;
  signalName: string;
  payload: unknown;
  sourceNodeId: string;
  sourceOptionId: string;
  sourceOptionText: string;
}

export interface GraphDiagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  nodeId?: string;
  optionId?: string;
  message: string;
}

export const STATE_SCOPE_META: Record<
  "global" | "character" | "conversation",
  { short: string; label: string; color: string; bg: string; border: string }
> = {
  global: {
    short: "global",
    label: "Global",
    color: "#dfbd6b",
    bg: "rgba(223, 189, 107, 0.14)",
    border: "rgba(223, 189, 107, 0.42)",
  },
  character: {
    short: "char",
    label: "Character",
    color: "#b89bf0",
    bg: "rgba(184, 155, 240, 0.14)",
    border: "rgba(184, 155, 240, 0.42)",
  },
  conversation: {
    short: "conv",
    label: "Conversation",
    color: "#6cc0e3",
    bg: "rgba(108, 192, 227, 0.14)",
    border: "rgba(108, 192, 227, 0.42)",
  },
};

export const STATE_TYPE_META: Record<
  "boolean" | "number" | "string" | "enum",
  { short: string; label: string; color: string; bg: string; border: string }
> = {
  boolean: {
    short: "bool",
    label: "Boolean",
    color: "#6cc0e3",
    bg: "rgba(108, 192, 227, 0.14)",
    border: "rgba(108, 192, 227, 0.42)",
  },
  number: {
    short: "num",
    label: "Number",
    color: "#dfbd6b",
    bg: "rgba(223, 189, 107, 0.14)",
    border: "rgba(223, 189, 107, 0.42)",
  },
  string: {
    short: "str",
    label: "String",
    color: "#e2d9c6",
    bg: "rgba(226, 217, 198, 0.11)",
    border: "rgba(226, 217, 198, 0.34)",
  },
  enum: {
    short: "enum",
    label: "Enum",
    color: "#b89bf0",
    bg: "rgba(184, 155, 240, 0.14)",
    border: "rgba(184, 155, 240, 0.44)",
  },
};

export const SKILL_COLORS: Record<
  SkillCategory,
  { accent: string; softBg: string; border: string; label: string }
> = {
  intellect: {
    accent: "#5cb0d6",
    softBg: "rgba(92, 176, 214, 0.12)",
    border: "rgba(92, 176, 214, 0.38)",
    label: "Intellect",
  },
  psyche: {
    accent: "#a584de",
    softBg: "rgba(165, 132, 222, 0.13)",
    border: "rgba(165, 132, 222, 0.4)",
    label: "Psyche",
  },
  physique: {
    accent: "#d96b57",
    softBg: "rgba(217, 107, 87, 0.12)",
    border: "rgba(217, 107, 87, 0.38)",
    label: "Physique",
  },
  motorics: {
    accent: "#d4b054",
    softBg: "rgba(212, 176, 84, 0.12)",
    border: "rgba(212, 176, 84, 0.38)",
    label: "Motorics",
  },
  neutral: {
    accent: "#cfc5b0",
    softBg: "rgba(207, 197, 176, 0.09)",
    border: "rgba(207, 197, 176, 0.3)",
    label: "Witness / NPC",
  },
};

export function createId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 7);
  const stamp = Date.now().toString(36).slice(-4);
  return `${prefix}_${stamp}${random}`;
}

export function buildStateSchemaMap(
  defs: ReadonlyArray<StateVariableDef>
): Map<string, StateVariableDef> {
  const map = new Map<string, StateVariableDef>();
  for (const def of defs) map.set(def.key, def);
  return map;
}

export function formatMutationSummary(m: StateMutation): string {
  const key = m.key.trim() || "unnamed_key";
  if (m.op === "toggle") return `!${key}`;
  if (m.op === "increment") {
    const n = typeof m.value === "number" ? m.value : Number(m.value) || 0;
    return `${key} ${n >= 0 ? "+" : ""}${n}`;
  }
  const formatted = typeof m.value === "string" ? `"${m.value}"` : String(m.value);
  return `${key} = ${formatted}`;
}

export function parseSignalPayload(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

export function formatGdscriptEmit(name: string, payload: unknown): string {
  const serialized =
    payload === undefined ||
    (typeof payload === "object" && payload !== null && Object.keys(payload).length === 0)
      ? ""
      : `, ${JSON.stringify(payload)}`;
  return `emit_signal("${name || "event"}"${serialized})`;
}
