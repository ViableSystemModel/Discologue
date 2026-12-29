import { Data, Schema } from "effect";
import {
  type KnownVariable,
  type StateValue,
  type StateVariable,
  type VariableMap,
  ConditionExprSchema,
  StateValueSchema,
  StateVariableSchema,
  conditionVariableIds,
  variableLabel,
} from "./expressions";

export * from "./expressions";

export class StateTypeError extends Data.TaggedError("StateTypeError")<{
  readonly variableId: string;
  readonly expected: string;
  readonly received: unknown;
  readonly message: string;
}> {}

export const StateMutationSchema = Schema.Struct({
  id: Schema.String,
  /** Null while unfinished. It then changes nothing. */
  variableId: Schema.NullOr(Schema.String),
  op: Schema.Literals(["set", "increment", "toggle"]),
  /** Means nothing for a toggle. */
  value: StateValueSchema,
});
export type StateMutation = typeof StateMutationSchema.Type;

export const SignalFieldSchema = Schema.Struct({
  name: Schema.String,
  value: StateValueSchema,
});
export type SignalField = typeof SignalFieldSchema.Type;

export const SignalSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  fields: Schema.Array(SignalFieldSchema),
});
export type Signal = typeof SignalSchema.Type;

export const VoiceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.optional(Schema.String),
  color: Schema.String,
  portraitUrl: Schema.optional(Schema.String),
  deleted: Schema.optional(Schema.Boolean),
});
export type Voice = typeof VoiceSchema.Type;

export const ResponseOptionSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  targetId: Schema.NullOr(Schema.String),
  condition: Schema.optional(ConditionExprSchema),
  mutations: Schema.Array(StateMutationSchema),
  signals: Schema.Array(SignalSchema),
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
  /** Null until someone picks a Voice. */
  voiceId: Schema.NullOr(Schema.String),
  text: Schema.String,
  skillCheck: Schema.optional(Schema.String),
  position: PositionSchema,
  options: Schema.Array(ResponseOptionSchema),
});
export type PassageNode = typeof PassageNodeSchema.Type;

/** What an exported file holds. */
export const ConversationGraphSchema = Schema.Struct({
  schemaVersion: Schema.Literal(3),
  title: Schema.String,
  subtitle: Schema.String,
  startNodeId: Schema.String,
  stateVariables: Schema.Array(StateVariableSchema),
  voices: Schema.Array(VoiceSchema),
  nodes: Schema.Array(PassageNodeSchema),
});
type ExportedGraph = typeof ConversationGraphSchema.Type;

/** One that can still be restored. Response Options may still lead to it. */
export type DeletedPassage = {
  readonly id: string;
  readonly title: string;
  /** Who deleted it, unless that was the person themselves. */
  readonly deletedBy?: string;
};

export interface ConversationGraph extends ExportedGraph {
  readonly deletedPassages: ReadonlyArray<DeletedPassage>;
}

/** What the person can change about a Conversation itself, and undo. */
export type Scene = Pick<ConversationGraph, "title" | "startNodeId" | "nodes" | "deletedPassages">;

/** The server refuses longer names, titles, tags and values. */
export const MAX_LABEL_LENGTH = 200;
/** The longest text of a Passage or Response Option. */
export const MAX_TEXT_LENGTH = 20_000;

/** What a Conversation shares with others in its Game, or has beside its Passages. */
export type Definitions = Pick<ConversationGraph, "voices" | "stateVariables">;

/** Leaves out the rest of the Game's Voices and State Variables, which this Conversation doesn't use. */
export function conversationForExport({ deletedPassages: _, ...graph }: ConversationGraph): ExportedGraph {
  const options = graph.nodes.flatMap((node) => node.options);
  const usedVariables = new Set(options.flatMap((option) => [
    ...conditionVariableIds(option.condition),
    ...option.mutations.map((mutation) => mutation.variableId),
  ]));
  const stateVariables = graph.stateVariables.filter(
    (variable) => usedVariables.has(variable.id) || (variable.scope === "conversation" && !variable.deleted)
  );
  const usedVoices = new Set([
    ...graph.nodes.map((node) => node.voiceId),
    ...stateVariables.map((variable) => variable.voiceId),
  ]);
  return { ...graph, stateVariables, voices: graph.voices.filter((voice) => usedVoices.has(voice.id)) };
}

export interface GodotSignalEvent {
  id: string;
  timestamp: string;
  signalName: string;
  payload: Record<string, StateValue>;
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

/**
 * For a new Passage or Response Option. The server keeps it, so that it can be linked and edited
 * before the server has it. Within 63 bits, so that Godot can hold it too.
 */
export function newStoredId(): string {
  const [random] = crypto.getRandomValues(new BigUint64Array(1));
  return String((random >> 1n) || 1n);
}

/** For something that's only looked up within what it's in. */
export function createId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 7);
  const stamp = Date.now().toString(36).slice(-4);
  return `${prefix}_${stamp}${random}`;
}

export function buildVariableMap(definitions: Definitions): VariableMap {
  const voiceNames = new Map(definitions.voices.map((voice) => [voice.id, voice.name]));
  return new Map(definitions.stateVariables.map((variable): [string, KnownVariable] => {
    const voiceName = variable.voiceId === undefined ? undefined : voiceNames.get(variable.voiceId);
    return [variable.id, { ...variable, label: voiceName ? `${voiceName}.${variable.name}` : variable.name }];
  }));
}

/** The ones that can be used in something new. */
export function usable<T extends { readonly deleted?: unknown }>(items: ReadonlyArray<T>): T[] {
  return items.filter((item) => !item.deleted);
}

export function buildInitialState(variables: ReadonlyArray<StateVariable>): Record<string, StateValue> {
  return Object.fromEntries(usable(variables).map((variable) => [variable.id, variable.defaultValue]));
}

export function formatMutationSummary(m: StateMutation, variables: VariableMap): string {
  const name = variableLabel(m.variableId, variables);
  if (m.op === "toggle") return `!${name}`;
  if (m.op === "increment") {
    const n = Number(m.value) || 0;
    return `${name} ${n >= 0 ? "+" : ""}${n}`;
  }
  const formatted = typeof m.value === "string" ? `"${m.value}"` : String(m.value);
  return `${name} = ${formatted}`;
}

export function signalPayload(signal: Signal): Record<string, StateValue> {
  return Object.fromEntries(signal.fields.map((field) => [field.name.trim(), field.value]).filter(([name]) => name));
}

export function formatGdscriptEmit(name: string, payload: Record<string, StateValue>): string {
  const serialized = Object.keys(payload).length === 0 ? "" : `, ${JSON.stringify(payload)}`;
  return `emit_signal("${name || "event"}"${serialized})`;
}
