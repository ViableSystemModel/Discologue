import {
  type ConditionEvalResult,
  type ConversationGraph,
  type PassageNode,
  type ResponseOption,
  type StateMutation,
  type StateValue,
  type StateVariable,
  buildVariableMap,
  evaluateCondition,
  getAllowedMutationOps,
  isValueValid,
  signalPayload,
  usable,
} from "../domain/schema";

/**
 * How a Conversation plays, for the playtest. The game has to do the same, so the rules only work
 * on plain data and `playthroughs/`, at the root of the repository, describes them for both.
 */

/** Everything the rules need to know about a Conversation. */
export type Script = Pick<ConversationGraph, "startNodeId" | "nodes" | "voices" | "stateVariables">;

/** Values by State Variable id. */
export type Values = Readonly<Record<string, StateValue>>;

/** At the start, it follows the Entry Point when someone changes that. */
export type Spot = { kind: "start" } | { kind: "passage"; id: string } | { kind: "end" };

export type EmittedSignal = {
  /** Counts up. */
  id: number;
  name: string;
  payload: Record<string, StateValue>;
  /** In milliseconds since 1970. */
  time: number;
  optionText: string;
};

/** A choice that was made, with what was said as it was at the time. */
export type Beat = {
  passageId: string;
  optionId: string;
  voiceName?: string;
  voiceColor?: string;
  text: string;
  chosenText: string;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

export type Moment = {
  at: Spot;
  /** Only of State Variables that aren't at their default. May hold some that no longer fit. */
  values: Values;
  /** Newest first. */
  signals: ReadonlyArray<EmittedSignal>;
};

export type Playthrough = Moment & {
  /** The choices since the Conversation last started, or since someone went to another Passage. */
  path: ReadonlyArray<Beat>;
};

const MAX_SIGNALS = 80;

/** A new playthrough. */
export const BEGINNING: Playthrough = { at: { kind: "start" }, values: {}, signals: [], path: [] };

/** The Conversation again in the same playthrough, as when the player comes back to it. */
export function startAgain(play: Playthrough, script: Script): Playthrough {
  const resetting = new Set(script.stateVariables.filter((variable) => variable.autoReset).map(({ id }) => id));
  const values = Object.fromEntries(Object.entries(play.values).filter(([id]) => !resetting.has(id)));
  return { ...play, at: { kind: "start" }, values, path: [] };
}

/** Goes straight to a Passage, as if everything so far led to it. */
export const startAt = (play: Playthrough, passageId: string): Playthrough =>
  ({ ...play, at: { kind: "passage", id: passageId }, path: [] });

/** Undoes a choice, and all those after it. */
export function goBack(play: Playthrough, index = play.path.length - 1): Playthrough {
  const beat = play.path[index];
  return beat ? { ...beat.before, path: play.path.slice(0, index) } : play;
}

/** Undefined when the State Variable can't have this value. */
export function setValue(play: Playthrough, script: Script, variableId: string, value: StateValue): Playthrough | undefined {
  const variable = usable(script.stateVariables).find((each) => each.id === variableId);
  if (!variable || !isValueValid(value, variable)) return undefined;
  return { ...play, values: { ...play.values, [variableId]: value } };
}

/** Puts every value back at its default, without going anywhere. */
export const resetValues = (play: Playthrough): Playthrough => ({ ...play, values: {} });

/** Going back doesn't bring them back either. */
export const clearSignals = (play: Playthrough): Playthrough => ({
  ...play,
  signals: [],
  path: play.path.map((beat) => ({ ...beat, before: { ...beat.before, signals: [] } })),
});

/**
 * - `open`: waits for a choice.
 * - `stuck`: every Response Option is unavailable. The Conversation is still paused, and what
 *   happens next is up to the game.
 * - `ended`: the last Response Option ended it, or the Passage has none.
 * - `missing`: the Passage was deleted, or never existed.
 */
export type Standing = "open" | "stuck" | "ended" | "missing";

export type Choice = {
  option: ResponseOption;
  check: ConditionEvalResult;
  /** The player doesn't see it at all. One that's neither available nor hidden is shown as locked. */
  hidden: boolean;
};

export type Look = {
  standing: Standing;
  /** Null at the end. */
  passageId: string | null;
  passage?: PassageNode;
  choices: ReadonlyArray<Choice>;
  /** Of every State Variable that isn't deleted. */
  values: Values;
};

/** How a playthrough stands, given how the Conversation is now. */
export function look(play: Playthrough, script: Script): Look {
  const values = currentValues(play.values, script.stateVariables);
  if (play.at.kind === "end") return { standing: "ended", passageId: null, choices: [], values };

  const passageId = play.at.kind === "start" ? script.startNodeId : play.at.id;
  const passage = script.nodes.find((node) => node.id === passageId);
  if (!passage) return { standing: "missing", passageId, choices: [], values };

  const variables = buildVariableMap(script);
  const choices = passage.options.map((option): Choice => {
    const check = evaluateCondition(option.condition, values, variables);
    return { option, check, hidden: !check.passed && option.hideWhenUnmet === true };
  });
  const standing = choices.length === 0 ? "ended" : choices.some(({ check }) => check.passed) ? "open" : "stuck";
  return { standing, passageId, passage, choices, values };
}

/** Why a Response Option can't be chosen. */
export type Refusal = { refused: "unavailable"; reason: string } | { refused: "absent" };

/** Selects a Response Option of the current Passage. */
export function choose(play: Playthrough, script: Script, optionId: string, now: number): Playthrough | Refusal {
  const { passage, choices, values } = look(play, script);
  const choice = choices.find(({ option }) => option.id === optionId);
  if (!passage || !choice) return { refused: "absent" };
  if (!choice.check.passed) return { refused: "unavailable", reason: choice.check.reason };

  const { option } = choice;
  const lastSignal = play.signals[0]?.id ?? 0;
  const emitted = option.signals.filter((signal) => signal.name.trim()).map((signal, index): EmittedSignal => ({
    id: lastSignal + 1 + index,
    name: signal.name.trim(),
    payload: signalPayload(signal),
    time: now,
    optionText: option.text,
  }));
  const voice = script.voices.find((each) => each.id === passage.voiceId);
  const beat: Beat = {
    passageId: passage.id,
    optionId,
    voiceName: voice?.name,
    voiceColor: voice?.color,
    text: passage.text,
    chosenText: option.text,
    emitted,
    before: { at: play.at, values: play.values, signals: play.signals },
  };
  return {
    at: option.targetId === null ? { kind: "end" } : { kind: "passage", id: option.targetId },
    values: { ...play.values, ...mutate(values, option.mutations, script.stateVariables) },
    signals: [...emitted.toReversed(), ...play.signals].slice(0, MAX_SIGNALS),
    path: [...play.path, beat],
  };
}

/** A value that no longer fits its State Variable gives way to the default. */
const currentValues = (values: Values, variables: ReadonlyArray<StateVariable>): Values =>
  Object.fromEntries(usable(variables).map((variable) => {
    const value = values[variable.id];
    return [variable.id, value !== undefined && isValueValid(value, variable) ? value : variable.defaultValue];
  }));

/**
 * Only what changes. A State Mutation that can't be applied changes nothing, and doesn't keep the
 * others from being applied. The validator points it out.
 */
function mutate(values: Values, mutations: ReadonlyArray<StateMutation>, variables: ReadonlyArray<StateVariable>): Values {
  const changed: Record<string, StateValue> = {};
  for (const { variableId, op, value } of mutations) {
    const variable = usable(variables).find((each) => each.id === variableId);
    if (!variable || !getAllowedMutationOps(variable.type).includes(op)) continue;
    const current = changed[variable.id] ?? values[variable.id];
    const next = op === "toggle" ? !current : op === "increment" && typeof value === "number" ? Number(current) + value : value;
    if (isValueValid(next, variable)) changed[variable.id] = next;
  }
  return changed;
}
