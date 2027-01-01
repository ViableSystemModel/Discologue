import type { SharedDefinitions } from "../domain/releases";
import type {
  CheckOutcome,
  CompareExpr,
  CompareOp,
  ConditionExpr,
  ConversationGraph,
  DamagedText,
  GroupExpr,
  Opening,
  Signal,
  StateMutation,
  StateValue,
  StateVariable,
  StateVariableType,
  Voice,
} from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";
import {
  type AlternateFields, type AlternateRecord, type CheckFields, type CheckRecord, type Edit, type OptionFields, type OptionRecord, type PassageFields, type PassageRecord,
  createSceneReader,
} from "../editing/content";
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

// ---- What a Response Option does ----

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

// ---- Openings ----

export const storeOpening = ({ id, condition, targetId }: Opening): Stored.Opening =>
  ({ id, condition: condition && storeCondition(condition), targetPassageId: storeId(targetId) });

export const readOpening = ({ id, condition, targetPassageId }: Stored.Opening): Opening =>
  ({ id, condition: condition && readCondition(condition), targetId: readId(targetPassageId) });

// ---- Passages, Response Options, Alternates and Checks ----

const microseconds = (at: { microsSinceUnixEpoch: bigint }) => Number(at.microsSinceUnixEpoch);

export const readPassage = (row: Stored.Passage): PassageRecord =>
  ({ ...readPassageFields(row), createdAt: microseconds(row.created.at), ...readKept(row) });

export const readOption = (row: Stored.PassageOption): OptionRecord =>
  ({ ...readOptionFields(row), ...readKept(row) });

export const readAlternate = (row: Stored.PassageAlternate): AlternateRecord =>
  ({ passageId: String(row.passageId), place: row.place, ...readAlternateFields(row), ...readKept(row) });

export const readCheck = (row: Stored.Check): CheckRecord => ({
  ...readCheckFields(row),
  replacedBy: row.replacedBy === undefined ? undefined : String(row.replacedBy),
  ...readKept(row),
});

// What the copies in a release have too.

const readPassageFields = (row: Stored.Passage | Stored.PassageCopy): PassageFields => ({
  title: row.title,
  voiceId: readId(row.voiceId),
  position: { x: row.positionX, y: row.positionY },
  targetId: readId(row.targetPassageId) ?? undefined,
});

function readOptionFields(row: Stored.PassageOption | Stored.PassageOptionCopy): OptionFields & Pick<OptionRecord, "passageId"> {
  return {
    passageId: String(row.passageId),
    place: row.place,
    targetId: readId(row.targetPassageId),
    condition: row.condition && readCondition(row.condition),
    hideWhenUnmet: row.hideWhenUnmet || undefined,
    mutations: row.mutations.map(readMutation),
    signals: row.signals.map(readSignal),
    toneTag: row.toneTag,
  };
}

const readAlternateFields = ({ condition }: Stored.PassageAlternate | Stored.AlternateCopy): Omit<AlternateFields, "place"> =>
  ({ condition: condition && readCondition(condition) });

function readCheckFields(row: Stored.Check | Stored.CheckCopy): CheckFields & Pick<CheckRecord, "owner"> {
  return {
    owner: row.passageOptionId === undefined
      ? { of: "passage", id: String(row.passageId) }
      : { of: "option", id: String(row.passageOptionId) },
    name: row.name,
    passive: row.passive || undefined,
    onceOnly: row.onceOnly || undefined,
    voiceId: readId(row.voiceId),
    difficulty: row.difficulty,
    failureTargetId: readFailureTarget(row.failureTarget),
    // Missing when there's none, as the server keeps nothing for it, so it's the same as never set.
    successTargetId: row.successTarget === undefined ? undefined : String(row.successTarget),
    successMutations: row.successMutations.map(readMutation),
    successSignals: row.successSignals.map(readSignal),
    failureMutations: row.failureMutations.map(readMutation),
    failureSignals: row.failureSignals.map(readSignal),
  };
}

function readFailureTarget(target: Stored.FailureTarget): string | null | undefined {
  switch (target.tag) {
    case "Unchosen": return undefined;
    case "End": return null;
    case "Passage": return String(target.value);
  }
}

const storeFailureTarget = (id: string | null | undefined): Stored.FailureTarget =>
  id === undefined ? { tag: "Unchosen" } : id === null ? { tag: "End" } : { tag: "Passage", value: BigInt(id) };

/**
 * In the order they were made, which the server doesn't promise. Yjs holds on to an update until
 * what it builds on has arrived, so many of them out of order take very long to apply.
 */
export const readTextUpdates = (rows: Iterable<Stored.PassageText>): TextUpdate[] =>
  [...rows]
    .sort((a, b) => Number(a.updateId - b.updateId))
    .map(({ passageId, passageOptionId, passageAlternateId, update }) =>
      passageOptionId !== undefined ? { of: "option", id: String(passageOptionId), update }
      : passageAlternateId !== undefined ? { of: "alternate", id: String(passageAlternateId), update }
      : { of: "passage", id: String(passageId), update });

const readKept = (row: { created: Stored.UserEditEvent; updated?: Stored.UserEditEvent; deleted?: Stored.UserEditEvent }) => ({
  deleted: row.deleted !== undefined,
  changedBy: String((row.deleted ?? row.updated ?? row.created).by),
});

// ---- Releases ----

/** What was copied for a release. It has only its own State Variables, as `withShared` adds the Game's. */
export function readContent(stored: Stored.ConversationContent): ConversationGraph {
  const { conversationId, name, identifier, entryPoint, openings } = stored.conversation;
  const alternates = stored.passages.flatMap(({ passageId, alternates }) =>
    (alternates ?? []).map((each, place) => ({ ...each, passageId: String(passageId), place })));
  const texts = {
    passage: new Map(stored.passages.map((each) => [String(each.passageId), each])),
    option: new Map(stored.options.map((each) => [String(each.passageOptionId), each])),
    alternate: new Map(alternates.map((each) => [String(each.passageAlternateId), each])),
  };
  const kept = { deleted: false };
  const content = {
    name,
    entryPoint: String(entryPoint),
    openings: (openings ?? []).map(readOpening),
    passages: new Map(stored.passages.map((row) =>
      [String(row.passageId), { ...readPassageFields(row), createdAt: microseconds(row.createdAt), ...kept }])),
    options: new Map(stored.options.map((row) => [String(row.passageOptionId), { ...readOptionFields(row), ...kept }])),
    alternates: new Map(alternates.map((row) =>
      [String(row.passageAlternateId), { passageId: row.passageId, place: row.place, ...readAlternateFields(row), ...kept }])),
    checks: new Map(stored.checks.map((row) => [String(row.checkId), { ...readCheckFields(row), ...kept }])),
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
    damagedTexts: [...damaged("passage"), ...damaged("option"), ...damaged("alternate")],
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
    case "conversation":
      return conversationChange(edit);
    case "passage":
      return storePassageChange(edit.id, passageChange(edit));
    case "option":
      return storeOptionChange(edit.id, optionChange(edit));
    case "alternate":
      return storeAlternateChange(edit.id, alternateChange(edit));
    case "check":
      return { tag: "Check", value: { checkId: BigInt(edit.id), change: checkChange(edit) } };
  }
}

export const storeTextUpdate = ({ of, id, update }: TextUpdate): Stored.Edit =>
  ({ passage: storePassageChange, option: storeOptionChange, alternate: storeAlternateChange })[of](id, { tag: "Text", value: update });

const storePassageChange = (id: string, change: Stored.PassageChange): Stored.Edit =>
  ({ tag: "Passage", value: { passageId: BigInt(id), change } });
const storeOptionChange = (id: string, change: Stored.ResponseOptionChange): Stored.Edit =>
  ({ tag: "ResponseOption", value: { passageOptionId: BigInt(id), change } });
const storeAlternateChange = (id: string, change: Stored.AlternateChange): Stored.Edit =>
  ({ tag: "Alternate", value: { passageAlternateId: BigInt(id), change } });

function conversationChange(edit: Extract<Edit, { of: "conversation" }>): Stored.Edit {
  switch (edit.field) {
    case "name": return { tag: "Rename", value: edit.value };
    case "entryPoint": return { tag: "SetEntryPoint", value: BigInt(edit.value) };
    case "openings": return { tag: "SetOpenings", value: edit.value.map(storeOpening) };
    case "startPosition": return { tag: "SetStartPosition", value: edit.value };
  }
}

function passageChange(edit: Extract<Edit, { of: "passage" }>): Stored.PassageChange {
  switch (edit.field) {
    case "created": return { tag: "Create" };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "title": return { tag: "Title", value: edit.value };
    case "voiceId": return { tag: "Voice", value: storeId(edit.value) };
    case "position": return { tag: "Position", value: edit.value };
    case "targetId": return { tag: "Target", value: storeId(edit.value ?? null) };
  }
}

function optionChange(edit: Extract<Edit, { of: "option" }>): Stored.ResponseOptionChange {
  switch (edit.field) {
    case "created": return { tag: "Create", value: BigInt(edit.value) };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "place": return { tag: "Place", value: edit.value };
    case "targetId": return { tag: "Target", value: storeId(edit.value) };
    case "toneTag": return { tag: "ToneTag", value: edit.value };
    case "condition": return { tag: "Condition", value: edit.value && storeCondition(edit.value) };
    case "hideWhenUnmet": return { tag: "HideWhenUnmet", value: edit.value ?? false };
    case "mutations": return { tag: "Mutations", value: edit.value.map(storeMutation) };
    case "signals": return { tag: "Signals", value: edit.value.map(storeSignal) };
  }
}

function alternateChange(edit: Extract<Edit, { of: "alternate" }>): Stored.AlternateChange {
  switch (edit.field) {
    case "created": return { tag: "Create", value: BigInt(edit.value) };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "place": return { tag: "Place", value: edit.value };
    case "condition": return { tag: "Condition", value: edit.value && storeCondition(edit.value) };
  }
}

function checkChange(edit: Extract<Edit, { of: "check" }>): Stored.CheckChange {
  switch (edit.field) {
    case "created":
      return { tag: "Create", value: { tag: edit.value.of === "passage" ? "Passage" : "ResponseOption", value: BigInt(edit.value.id) } };
    case "deleted": return { tag: edit.value ? "Delete" : "Restore" };
    case "passive": return { tag: "Passive", value: edit.value ?? false };
    case "onceOnly": return { tag: "OnceOnly", value: edit.value ?? false };
    case "name": return { tag: "Name", value: edit.value };
    case "voiceId": return { tag: "Voice", value: storeId(edit.value) };
    case "difficulty": return { tag: "Difficulty", value: edit.value };
    case "failureTargetId": return { tag: "FailureTarget", value: storeFailureTarget(edit.value) };
    case "successTargetId": return { tag: "SuccessTarget", value: storeId(edit.value ?? null) };
    case "successMutations": return { tag: "SuccessMutations", value: edit.value.map(storeMutation) };
    case "successSignals": return { tag: "SuccessSignals", value: edit.value.map(storeSignal) };
    case "failureMutations": return { tag: "FailureMutations", value: edit.value.map(storeMutation) };
    case "failureSignals": return { tag: "FailureSignals", value: edit.value.map(storeSignal) };
  }
}
