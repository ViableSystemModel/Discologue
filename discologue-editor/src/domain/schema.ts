import { Schema } from "effect";
import {
  type KnownVariable,
  type StateValue,
  type KnownCheck,
  type References,
  type StateVariable,
  type VariableMap,
  ConditionExprSchema,
  StateValueSchema,
  StateVariableSchema,
  checkLabel,
  conditionVariableIds,
  variableLabel,
} from "./expressions";

export * from "./expressions";

export const VariableMutationSchema = Schema.Struct({
  id: Schema.String,
  /** Null while unfinished. It then changes nothing. */
  variableId: Schema.NullOr(Schema.String),
  op: Schema.Literals(["set", "increment", "toggle"]),
  /** Means nothing for a toggle. */
  value: StateValueSchema,
});
export type VariableMutation = typeof VariableMutationSchema.Type;

/** Gives a Check of the same Conversation a Check Lock, or takes it away. */
export const LockMutationSchema = Schema.Struct({
  id: Schema.String,
  checkId: Schema.String,
  op: Schema.Literals(["lock", "unlock"]),
});
export type LockMutation = typeof LockMutationSchema.Type;

export const StateMutationSchema = Schema.Union([VariableMutationSchema, LockMutationSchema]);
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
  /** What game code calls it. Unlike the name, no other Voice of the Game has it. */
  identifier: Schema.String,
  title: Schema.optional(Schema.String),
  color: Schema.String,
  portraitUrl: Schema.optional(Schema.String),
  deleted: Schema.optional(Schema.Boolean),
});
export type Voice = typeof VoiceSchema.Type;

/** What a result of a Check does, besides leading somewhere. */
export const OutcomeSchema = Schema.Struct({
  mutations: Schema.Array(StateMutationSchema),
  signals: Schema.Array(SignalSchema),
});
export type Outcome = typeof OutcomeSchema.Type;

export const CheckSchema = Schema.Struct({
  id: Schema.String,
  /** What game code calls it. Unique within the Conversation. */
  name: Schema.String,
  /** Attempted without anyone choosing it. A Passage's own always is. */
  passive: Schema.optional(Schema.Boolean),
  /** Once it was attempted, nothing gives players another attempt in the same playthrough. */
  onceOnly: Schema.optional(Schema.Boolean),
  /** Such as the skill that it takes. Null when the writer picked none. */
  voiceId: Schema.NullOr(Schema.String),
  /** What it means is up to the game. */
  difficulty: Schema.Number,
  success: OutcomeSchema,
  failure: OutcomeSchema,
  /**
   * Null when failure ends the Conversation. Missing until someone chooses, which ends it too. Means
   * nothing for a Passive one on a Response Option.
   */
  failureTargetId: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * Only a Passage's own. Where success leads, once the Passage has been shown, so that its Response
   * Options are never offered. Null or missing lets it go on as it would without a Check.
   */
  successTargetId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type Check = typeof CheckSchema.Type;

export const ResponseOptionSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** Null when it ends the Conversation. */
  targetId: Schema.NullOr(Schema.String),
  condition: Schema.optional(ConditionExprSchema),
  /** While it's unavailable, players don't see it at all. Otherwise they see it as locked. */
  hideWhenUnmet: Schema.optional(Schema.Boolean),
  mutations: Schema.Array(StateMutationSchema),
  signals: Schema.Array(SignalSchema),
  toneTag: Schema.optional(Schema.String),
  /** An Active one is attempted by selecting it, and a Passive one before its Passage arrives. */
  check: Schema.optional(CheckSchema),
});
export type ResponseOption = typeof ResponseOptionSchema.Type;

export const PositionSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
});
export type Position = typeof PositionSchema.Type;

/** Another version of a Passage's line. Of those whose Condition is met, the player gets the first. */
export const AlternateSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** Missing while unfinished. It's passed over then. */
  condition: Schema.optional(ConditionExprSchema),
});
export type Alternate = typeof AlternateSchema.Type;

export const PassageNodeSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** Null until someone picks a Voice. */
  voiceId: Schema.NullOr(Schema.String),
  /** For when none of its Alternates can be used. */
  text: Schema.String,
  /** In the order they're tried. Missing when there are none. */
  alternates: Schema.optional(Schema.Array(AlternateSchema)),
  position: PositionSchema,
  /** A Passive one, attempted before the Passage arrives. Success shows it. */
  check: Schema.optional(CheckSchema),
  /**
   * The Passage that comes next without a choice. Missing when the Conversation ends then. Means nothing
   * while something else decides that, see `goesOn`.
   */
  targetId: Schema.optional(Schema.String),
  options: Schema.Array(ResponseOptionSchema),
});
export type PassageNode = typeof PassageNodeSchema.Type;

/** Whether its own link decides what comes next, as opposed to its Response Options or success of its Check. */
export const goesOn = ({ check, options }: Pick<PassageNode, "check" | "options">): boolean =>
  options.length === 0 && !check?.successTargetId;

/** The Passages that someone at this one, or on the way to it, can come to next. */
export const targetsOf = ({ check, targetId, options }: Pick<PassageNode, "check" | "targetId" | "options">): string[] =>
  [
    goesOn({ check, options }) ? targetId : undefined,
    check?.failureTargetId,
    check?.successTargetId,
    ...options.flatMap((option) => [option.targetId, option.check?.passive ? undefined : option.check?.failureTargetId]),
  ].filter((id) => typeof id === "string");

/** Everything that something with a Check can change and emit, whatever comes of it. */
export const effectsOf = ({ check, ...own }: Partial<Outcome> & { check?: Check }): Outcome[] => [
  { mutations: own.mutations ?? [], signals: own.signals ?? [] },
  ...(check ? [check.success, check.failure] : []),
];

/** A way for a Conversation to begin that isn't its Entry Point. The first that can be used is. */
export const OpeningSchema = Schema.Struct({
  id: Schema.String,
  /** Missing while unfinished. It's passed over then, as it is without somewhere to go. */
  condition: Schema.optional(ConditionExprSchema),
  targetId: Schema.NullOr(Schema.String),
});
export type Opening = typeof OpeningSchema.Type;

/** What the start of a Conversation goes by where Passages go by their id. None can have this one. */
export const START_ID = "conversation-start";
/** What its Entry Point goes by where Openings go by their id, as it's for when none of them can be used. */
export const OTHERWISE = "otherwise";

/** What the link of a Passage without Response Options goes by where theirs go by their id. */
export const NEXT = "next";

/** Where a Conversation may begin: its Entry Point, and where its finished Openings lead. */
export const beginningsOf = ({ startNodeId, openings = [] }: Pick<ExportedGraph, "startNodeId" | "openings">): string[] =>
  [startNodeId, ...openings.flatMap(({ condition, targetId }) => (condition && targetId !== null ? [targetId] : []))];

/** What an exported file holds. */
export const ConversationGraphSchema = Schema.Struct({
  schemaVersion: Schema.Literal(8),
  /** Stays the same whatever changes, for saved games. */
  id: Schema.String,
  title: Schema.String,
  /** What game code calls the Conversation. Unique within the Game. */
  identifier: Schema.String,
  subtitle: Schema.String,
  /** The Entry Point, for when no Opening can be used. */
  startNodeId: Schema.String,
  /** In the order they're tried. Missing when there are none. */
  openings: Schema.optional(Schema.Array(OpeningSchema)),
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

/** One that was deleted, also with its Passage or Response Option. Something may still refer to it. */
export type DeletedCheck = Pick<Check, "id" | "name">;

/** One of which part can't be read. It counts as repaired once someone edits it. */
export type DamagedText = { readonly of: "passage" | "option" | "alternate"; readonly id: string };
export const DAMAGED_TEXT_HINT = "is damaged and can’t be shown. Once someone edits it, it counts as repaired.";

export interface ConversationGraph extends ExportedGraph {
  /** Where its start is on the canvas. Missing until someone moves it, and it's beside the Entry Point until then. */
  readonly startPosition?: Position;
  readonly deletedPassages: ReadonlyArray<DeletedPassage>;
  readonly deletedChecks: ReadonlyArray<DeletedCheck>;
  readonly damagedTexts: ReadonlyArray<DamagedText>;
}

/** What the person can change about a Conversation itself, and undo. */
export type Scene = Pick<ConversationGraph, "title" | "startNodeId" | "openings" | "startPosition" | "nodes" | "deletedPassages" | "deletedChecks" | "damagedTexts">;

/** The server refuses longer names, titles, tags and values. */
export const MAX_LABEL_LENGTH = 200;
/** The longest text of a Passage, Response Option or Alternate. */
export const MAX_TEXT_LENGTH = 20_000;

/** What a Conversation shares with others in its Game, or has beside its Passages. */
export type Definitions = Pick<ConversationGraph, "voices" | "stateVariables">;

/** Leaves out the rest of the Game's Voices and State Variables, which this Conversation doesn't use. */
export function conversationForExport(
  { deletedPassages: _, deletedChecks: __, damagedTexts: ___, startPosition: ____, ...graph }: ConversationGraph,
): ExportedGraph {
  const options = graph.nodes.flatMap((node) => node.options);
  const usedVariables = new Set([
    ...[...options, ...graph.openings ?? [], ...graph.nodes.flatMap((node) => node.alternates ?? [])]
      .flatMap(({ condition }) => conditionVariableIds(condition)),
    ...[...graph.nodes.map(({ check }) => ({ check })), ...options]
      .flatMap(effectsOf).flatMap(({ mutations }) => mutations.map((mutation) => ("checkId" in mutation ? null : mutation.variableId))),
  ]);
  const stateVariables = graph.stateVariables.filter(
    (variable) => usedVariables.has(variable.id) || (variable.scope === "conversation" && !variable.deleted)
  );
  const usedVoices = new Set([
    ...graph.nodes.map((node) => node.voiceId),
    ...stateVariables.map((variable) => variable.voiceId),
    ...[...graph.nodes, ...options].map(({ check }) => check?.voiceId),
  ]);
  return { ...graph, stateVariables, voices: graph.voices.filter((voice) => usedVoices.has(voice.id)) };
}

export interface GraphDiagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  nodeId?: string;
  optionId?: string;
  message: string;
  /** The Voice or State Variable that doesn't fit, when that's what it is about. */
  about?: { of: "voice" | "stateVariable"; id: string };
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
 * For a new Passage, Response Option or Alternate. The server keeps it, so that it can be linked and edited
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
  const voices = new Map(definitions.voices.map((voice) => [voice.id, voice.identifier]));
  return new Map(definitions.stateVariables.map((variable): [string, KnownVariable] => {
    const voice = variable.voiceId === undefined ? undefined : voices.get(variable.voiceId);
    return [variable.id, { ...variable, label: voice ? `${voice}.${variable.name}` : variable.name }];
  }));
}

/** Everything that can be referred to in a Conversation. */
export function buildReferences(
  graph: Definitions & Pick<ConversationGraph, "nodes"> & Partial<Pick<ConversationGraph, "deletedChecks">>,
): References {
  const deleted = (graph.deletedChecks ?? []).map(({ id, name }): KnownCheck => ({ id, name, deleted: true }));
  const existing = checksOf(graph.nodes).map((check): KnownCheck =>
    ({ id: check.id, name: check.name, voiceName: voiceOf(check, graph.voices)?.name }));
  return {
    variables: buildVariableMap(graph),
    checks: new Map([...deleted, ...existing].map((check) => [check.id, check])),
  };
}

/** Every Check of these Passages and their Response Options. */
export const checksOf = (nodes: ReadonlyArray<PassageNode>): Check[] =>
  nodes.flatMap((node) => [node, ...node.options]).flatMap(({ check }) => check ?? []);

/** The ones that can be used in something new. */
export function usable<T extends { readonly deleted?: unknown }>(items: ReadonlyArray<T>): T[] {
  return items.filter((item) => !item.deleted);
}

/** Also one that's deleted, as the Check keeps it. */
export const voiceOf = (check: Check, voices: ReadonlyArray<Voice>): Voice | undefined =>
  voices.find((voice) => voice.id === check.voiceId);

/** What to show first of a Check: its Voice, or its own name when it has none. */
export const checkHeading = (check: Check, voices: ReadonlyArray<Voice>): string =>
  voiceOf(check, voices)?.name ?? check.name;

/** Its name, and its identifier too when another Voice has the same name. */
export function voiceLabel(voice: Voice, voices: ReadonlyArray<Voice>): string {
  const name = voice.name.toLowerCase();
  const shared = voices.some((other) => other.id !== voice.id && other.name.toLowerCase() === name);
  return shared ? `${voice.name} (${voice.identifier})` : voice.name;
}

export function formatMutationSummary(m: StateMutation, known: References): string {
  if ("checkId" in m) return `${m.op} ${checkLabel(m.checkId, known.checks)}`;
  const name = variableLabel(m.variableId, known.variables);
  if (m.op === "toggle") return `!${name}`;
  if (m.op === "increment") {
    const n = Number(m.value) || 0;
    return `${name} ${n >= 0 ? "+" : ""}${n}`;
  }
  const formatted = typeof m.value === "string" ? `"${m.value}"` : String(m.value);
  return `${name} = ${formatted}`;
}

export function formatGdscriptEmit(name: string, payload: Record<string, StateValue>): string {
  const serialized = Object.keys(payload).length === 0 ? "" : `, ${JSON.stringify(payload)}`;
  return `emit_signal("${name || "event"}"${serialized})`;
}
