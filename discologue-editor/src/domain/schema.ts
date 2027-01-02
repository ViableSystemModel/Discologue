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

export const PositionSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
});
export type Position = typeof PositionSchema.Type;

// ---- What a file holds ----

/** The id of a Node. Null ends the Conversation. */
export const TargetSchema = Schema.NullOr(Schema.String);
export type Target = typeof TargetSchema.Type;

/** What every Node has. */
const COMMON = {
  id: Schema.String,
  /** What the writer calls it. Without one, it goes by what's in it. */
  name: Schema.optional(Schema.String),
};

/** One line from a Voice. */
export const PassageSchema = Schema.Struct({
  kind: Schema.Literal("passage"),
  ...COMMON,
  /** Null until someone picks a Voice. */
  voiceId: Schema.NullOr(Schema.String),
  text: Schema.String,
  next: TargetSchema,
});

export const ResponseOptionSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  condition: Schema.optional(ConditionExprSchema),
  /** While it's unavailable, players don't see it at all. Otherwise they see it as locked. */
  hideWhenUnmet: Schema.optional(Schema.Boolean),
  toneTag: Schema.optional(Schema.String),
  next: TargetSchema,
});
export type ResponseOption = typeof ResponseOptionSchema.Type;

/** What the player can say. Any number of Nodes can lead to the same Options. */
export const OptionsSchema = Schema.Struct({
  kind: Schema.Literal("options"),
  ...COMMON,
  options: Schema.Array(ResponseOptionSchema),
});

/** The game decides whether it succeeds. */
export const CheckSchema = Schema.Struct({
  kind: Schema.Literal("check"),
  ...COMMON,
  /** What game code calls it. Unique within the Conversation. */
  code: Schema.String,
  /** Once it was attempted, nothing gives players another attempt in the same playthrough. */
  onceOnly: Schema.optional(Schema.Boolean),
  /** Players hear nothing of it unless it succeeds. */
  secret: Schema.optional(Schema.Boolean),
  /** Such as the skill that it takes. Null when the writer picked none. */
  voiceId: Schema.NullOr(Schema.String),
  /** What it means is up to the game. */
  difficulty: Schema.Number,
  success: TargetSchema,
  /** Also the way it goes while it can't be attempted. */
  failure: TargetSchema,
});

export const CaseSchema = Schema.Struct({
  id: Schema.String,
  /** Missing while unfinished. It's passed over then. */
  condition: Schema.optional(ConditionExprSchema),
  next: TargetSchema,
});
export type Case = typeof CaseSchema.Type;

/** Goes the way of the first case whose Condition is met. */
export const BranchSchema = Schema.Struct({
  kind: Schema.Literal("branch"),
  ...COMMON,
  cases: Schema.Array(CaseSchema),
  otherwise: TargetSchema,
});

export const TurnSchema = Schema.Struct({ id: Schema.String, next: TargetSchema });
export type Turn = typeof TurnSchema.Type;

/** Goes another way each time it's reached in a playthrough. */
export const SequenceSchema = Schema.Struct({
  kind: Schema.Literal("sequence"),
  ...COMMON,
  turns: Schema.Array(TurnSchema),
  /** After the last one: that one again every time, or all of them from the first. */
  after: Schema.Literals(["stay", "loop"]),
});

/** Changes State Variables and Check Locks, and sends Signals. */
export const EffectSchema = Schema.Struct({
  kind: Schema.Literal("effect"),
  ...COMMON,
  mutations: Schema.Array(StateMutationSchema),
  signals: Schema.Array(SignalSchema),
  next: TargetSchema,
});

/** A Node as games know it. */
export const PlayedNodeSchema = Schema.Union([PassageSchema, OptionsSchema, CheckSchema, BranchSchema, SequenceSchema, EffectSchema]);
export type PlayedNode = typeof PlayedNodeSchema.Type;

export const ExportedConversationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(10),
  /** Stays the same whatever changes, for saved games. */
  id: Schema.String,
  title: Schema.String,
  /** What game code calls the Conversation. Unique within the Game. */
  identifier: Schema.String,
  /** What it starts with. Null when it ends at once. */
  start: TargetSchema,
  stateVariables: Schema.Array(StateVariableSchema),
  voices: Schema.Array(VoiceSchema),
  nodes: Schema.Array(PlayedNodeSchema),
});
export type ExportedConversation = typeof ExportedConversationSchema.Type;

// ---- What writers work with ----

type OnCanvas<Kind extends PlayedNode["kind"]> = Extract<PlayedNode, { kind: Kind }> & { readonly position: Position };
export type PassageNode = OnCanvas<"passage">;
export type OptionsNode = OnCanvas<"options">;
export type CheckNode = OnCanvas<"check">;
export type BranchNode = OnCanvas<"branch">;
export type SequenceNode = OnCanvas<"sequence">;
export type EffectNode = OnCanvas<"effect">;

type Common = Pick<PassageNode, "id" | "name" | "position">;

type InStack<Of> = Omit<Of, "next" | "position">;
/** Leads to the one below it, and the last one to what the Stack leads to. */
export type StackItem = InStack<PassageNode> | InStack<EffectNode>;
/**
 * Several Nodes that follow each other, in the room of one. Nothing leads to one in the middle. Only for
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

export type GraphNode = PassageNode | OptionsNode | CheckNode | BranchNode | SequenceNode | EffectNode | StackNode | PortalNode | ExitNode;
export type Kind = GraphNode["kind"];
export type NodeOf<Of extends Kind> = Extract<GraphNode, { kind: Of }>;

/** What the start of a Conversation goes by where Nodes go by their id. None can have this one. */
export const START_ID = "conversation-start";

/** One that can still be restored. What led to it ends the Conversation until then. */
export type DeletedNode = {
  /** As it was. One that was in a Stack leads nowhere. */
  readonly node: GraphNode;
  /** Who deleted it, unless that was the person themselves. */
  readonly deletedBy?: string;
};

/** One of which part can't be read. It counts as repaired once someone edits it. */
export type DamagedText = { readonly of: "passage" | "option"; readonly id: string };
export const DAMAGED_TEXT_HINT = "is damaged and can’t be shown. Once someone edits it, it counts as repaired.";

/** Nodes and how they lead to each other. */
export type Graph = {
  /** What the Conversation starts with. Null when it ends at once. */
  readonly start: Target;
  readonly startPosition: Position;
  readonly nodes: ReadonlyArray<GraphNode>;
};

/** What the person can change about a Conversation itself, and undo. */
export type Scene = Graph & {
  readonly title: string;
  readonly deletedNodes: ReadonlyArray<DeletedNode>;
  readonly damagedTexts: ReadonlyArray<DamagedText>;
};

/** What a Conversation shares with others in its Game, or has beside its Nodes. */
export type Definitions = {
  readonly voices: ReadonlyArray<Voice>;
  readonly stateVariables: ReadonlyArray<StateVariable>;
};

export type ConversationGraph = Scene & Definitions & Pick<ExportedConversation, "id" | "identifier">;

/** The server refuses longer names, titles, tags and values. */
export const MAX_LABEL_LENGTH = 200;
/** The longest text of a Passage or Response Option. */
export const MAX_TEXT_LENGTH = 20_000;

export interface GraphDiagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  /** A Node on the canvas, or the start. Something in a Stack goes by the Stack. */
  nodeId?: string;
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
 * For a new Node, Response Option, case or turn. The server keeps it, so that it can be linked and edited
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
export function buildReferences(graph: Definitions & Pick<Graph, "nodes"> & Partial<Pick<Scene, "deletedNodes">>): References {
  const deleted = checksOf((graph.deletedNodes ?? []).map(({ node }) => node)).map(({ id, code }): KnownCheck => ({ id, name: code, deleted: true }));
  const existing = checksOf(graph.nodes).map((check): KnownCheck =>
    ({ id: check.id, name: check.code, voiceName: voiceOf(check, graph.voices)?.name }));
  return {
    variables: buildVariableMap(graph),
    checks: new Map([...deleted, ...existing].map((check) => [check.id, check])),
  };
}

export const checksOf = (nodes: ReadonlyArray<GraphNode>): CheckNode[] => nodes.filter((node) => node.kind === "check");

/** The ones that can be used in something new. */
export function usable<T extends { readonly deleted?: unknown }>(items: ReadonlyArray<T>): T[] {
  return items.filter((item) => !item.deleted);
}

/** Also one that's deleted, as the Node keeps it. */
export const voiceOf = ({ voiceId }: Pick<CheckNode, "voiceId">, voices: ReadonlyArray<Voice>): Voice | undefined =>
  voices.find((voice) => voice.id === voiceId);

/** What to show first of a Check: its Voice, or what code calls it when it has none. */
export const checkHeading = (check: CheckNode, voices: ReadonlyArray<Voice>): string =>
  voiceOf(check, voices)?.name ?? check.code;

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
