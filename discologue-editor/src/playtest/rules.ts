import {
  type ConditionEvalResult,
  type ConversationGraph,
  type Outcome,
  type PassageNode,
  type ResponseOption,
  type SkillCheck,
  type StateMutation,
  type StateValue,
  type StateVariable,
  type Voice,
  buildVariableMap,
  evaluateCondition,
  getAllowedMutationOps,
  isValueValid,
  signalPayload,
  skillOf,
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

/** Whether each Skill Check that was attempted succeeded the last time, by its id. */
export type Results = Readonly<Record<string, boolean>>;

export type CheckResult = { checkId: string; succeeded: boolean };

export type Spot =
  /** It follows the Entry Point when someone changes that. */
  | { kind: "start" }
  /** With the Skill Check that led there, if one did. */
  | { kind: "passage"; id: string; reachedBy?: CheckResult }
  /** Waits for the result of a Skill Check, which was chosen at this Passage. */
  | { kind: "check"; passageId: string; checkId: string }
  | { kind: "end" };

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
export type ChoiceBeat = {
  kind: "choice";
  passageId: string;
  optionId: string;
  voiceName?: string;
  voiceColor?: string;
  text: string;
  chosenText: string;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

/** How a Skill Check went, which is a step of its own, so that it can be taken back on its own. */
export type CheckBeat = CheckResult & {
  kind: "check";
  passageId: string;
  optionId: string;
  name: string;
  skillName: string;
  skillColor: string;
  difficulty: number;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

export type Beat = ChoiceBeat | CheckBeat;

export type Moment = {
  at: Spot;
  /** Only of State Variables that aren't at their default. May hold some that no longer fit. */
  values: Values;
  results: Results;
  /** Newest first. */
  signals: ReadonlyArray<EmittedSignal>;
};

export type Playthrough = Moment & {
  /** The choices and results since the Conversation last started, or since someone went to another Passage. */
  path: ReadonlyArray<Beat>;
};

const MAX_SIGNALS = 80;

/** A new playthrough. */
export const BEGINNING: Playthrough = { at: { kind: "start" }, values: {}, results: {}, signals: [], path: [] };

/** The Conversation again in the same playthrough, as when the player comes back to it. */
export function startAgain(play: Playthrough, script: Script): Playthrough {
  const resetting = new Set(script.stateVariables.filter(({ scope, autoReset }) => scope === "conversation" && autoReset).map(({ id }) => id));
  const values = Object.fromEntries(Object.entries(play.values).filter(([id]) => !resetting.has(id)));
  return { ...play, at: { kind: "start" }, values, path: [] };
}

/** Goes straight to a Passage, as if everything so far led to it. */
export const startAt = (play: Playthrough, passageId: string): Playthrough =>
  ({ ...play, at: { kind: "passage", id: passageId }, path: [] });

/** Undoes a choice or a result, and all those after it. */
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

/** Puts every value back at its default and forgets the results, without going anywhere. */
export const resetValues = (play: Playthrough): Playthrough => ({ ...play, values: {}, results: {} });

/** Going back doesn't bring them back either. */
export const clearSignals = (play: Playthrough): Playthrough => ({
  ...play,
  signals: [],
  path: play.path.map((beat) => ({ ...beat, before: { ...beat.before, signals: [] } })),
});

/**
 * - `open`: waits for a choice.
 * - `waiting`: waits for the result of a Skill Check. Nothing can be chosen until then.
 * - `stuck`: every Response Option is unavailable. The Conversation is still paused, and what
 *   happens next is up to the game.
 * - `ended`: the last Response Option ended it, or the Passage has none.
 * - `missing`: the Passage was deleted, or never existed.
 */
export type Standing = "open" | "waiting" | "stuck" | "ended" | "missing";

export type Choice = {
  option: ResponseOption;
  /** Whether it can be chosen, and why not. */
  availability: ConditionEvalResult;
  /** The player doesn't see it at all. One that's neither available nor hidden is shown as locked. */
  hidden: boolean;
};

/** A Skill Check that needs a result. */
export type Asked = { check: SkillCheck; skill: Voice; option: ResponseOption };

export type Look = {
  standing: Standing;
  /** Null at the end. While waiting, that's still the one where the Skill Check was chosen. */
  passageId: string | null;
  passage?: PassageNode;
  /** None while waiting. */
  choices: ReadonlyArray<Choice>;
  /** Only while waiting. */
  asked?: Asked;
  /** Of every State Variable that isn't deleted. */
  values: Values;
};

/** How a playthrough stands, given how the Conversation is now. */
export function look(play: Playthrough, script: Script): Look {
  const values = currentValues(play.values, script.stateVariables);
  if (play.at.kind === "end") return { standing: "ended", passageId: null, choices: [], values };

  const passageId = placeOf(play.at) ?? script.startNodeId;
  const passage = script.nodes.find((node) => node.id === passageId);
  if (!passage) return { standing: "missing", passageId, choices: [], values };

  const asked = askedAt(play.at, passage, script);
  if (asked) return { standing: "waiting", passageId, passage, choices: [], asked, values };

  const variables = buildVariableMap(script);
  const choices = passage.options.map((option): Choice => {
    const met = evaluateCondition(option.condition, values, variables);
    const unfinished = option.check && !skillOf(option.check, script.voices);
    const availability = met.passed && unfinished ? { passed: false, reason: "its Skill Check has no skill" } : met;
    return { option, availability, hidden: !availability.passed && option.hideWhenUnmet === true };
  });
  const open = choices.some(({ availability }) => availability.passed);
  return { standing: choices.length === 0 ? "ended" : open ? "open" : "stuck", passageId, passage, choices, values };
}

/** Undefined at the start and at the end. */
const placeOf = (at: Spot): string | undefined =>
  at.kind === "passage" ? at.id : at.kind === "check" ? at.passageId : undefined;

/**
 * Undefined when it doesn't wait, and when there's nothing to ask for anymore because someone deleted
 * the Skill Check or its skill. The player then gets to choose again.
 */
function askedAt(at: Spot, passage: PassageNode, script: Script): Asked | undefined {
  if (at.kind !== "check") return undefined;
  const option = passage.options.find(({ check }) => check?.id === at.checkId);
  const skill = option?.check && skillOf(option.check, script.voices);
  return option?.check && skill && { check: option.check, skill, option };
}

/** Why something isn't possible. */
export type Refusal =
  | { refused: "unavailable"; reason: string }
  | { refused: "absent" }
  /** Nothing can be chosen until the Skill Check has a result. */
  | { refused: "waiting" }
  /** It isn't waiting for this Skill Check, or no longer. */
  | { refused: "unasked" };

/** Selects a Response Option of the current Passage. With a Skill Check, the Conversation then waits. */
export function choose(play: Playthrough, script: Script, optionId: string, now: number): Playthrough | Refusal {
  const { standing, passage, choices } = look(play, script);
  if (standing === "waiting") return { refused: "waiting" };
  const choice = choices.find(({ option }) => option.id === optionId);
  if (!passage || !choice) return { refused: "absent" };
  if (!choice.availability.passed) return { refused: "unavailable", reason: choice.availability.reason };

  const { option } = choice;
  const voice = script.voices.find((each) => each.id === passage.voiceId);
  const to: Spot = option.check
    ? { kind: "check", passageId: passage.id, checkId: option.check.id }
    : leadingTo(option.targetId);
  return take(play, script, option, option.text, to, now, {
    kind: "choice",
    passageId: passage.id,
    optionId,
    voiceName: voice?.name,
    voiceColor: voice?.color,
    text: passage.text,
    chosenText: option.text,
  });
}

/** Says how the Skill Check went that the Conversation waits for. */
export function answer(play: Playthrough, script: Script, checkId: string, succeeded: boolean, now: number): Playthrough | Refusal {
  const { passage, asked } = look(play, script);
  if (!passage || asked?.check.id !== checkId) return { refused: "unasked" };

  const { check, skill, option } = asked;
  const result: CheckResult = { checkId, succeeded };
  const to = leadingTo(succeeded ? option.targetId : check.failureTargetId, result);
  const next = take(play, script, succeeded ? check.success : check.failure, option.text, to, now, {
    ...result,
    kind: "check",
    passageId: passage.id,
    optionId: option.id,
    name: check.name,
    skillName: skill.name,
    skillColor: skill.color,
    difficulty: check.difficulty,
  });
  return { ...next, results: { ...play.results, [checkId]: succeeded } };
}

const leadingTo = (targetId: string | null, reachedBy?: CheckResult): Spot =>
  targetId === null ? { kind: "end" } : { kind: "passage", id: targetId, ...(reachedBy && { reachedBy }) };

/** Applies what a choice or a result does, and adds it to the path. */
function take(
  play: Playthrough,
  script: Script,
  { mutations, signals }: Outcome,
  optionText: string,
  to: Spot,
  now: number,
  beat: Omit<ChoiceBeat, "emitted" | "before"> | Omit<CheckBeat, "emitted" | "before">,
): Playthrough {
  const { path, ...before } = play;
  const lastSignal = play.signals[0]?.id ?? 0;
  const emitted = signals.filter((signal) => signal.name.trim()).map((signal, index): EmittedSignal => ({
    id: lastSignal + 1 + index,
    name: signal.name.trim(),
    payload: signalPayload(signal),
    time: now,
    optionText,
  }));
  const values = currentValues(play.values, script.stateVariables);
  return {
    at: to,
    values: { ...play.values, ...mutate(values, mutations, script.stateVariables) },
    results: play.results,
    signals: [...emitted.toReversed(), ...play.signals].slice(0, MAX_SIGNALS),
    path: [...path, { ...beat, emitted, before }],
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
