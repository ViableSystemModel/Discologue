import {
  type ConditionEvalResult,
  type ConversationGraph,
  type Outcome,
  type PassageNode,
  type References,
  type ResponseOption,
  type SkillCheck,
  type StateMutation,
  type StateValue,
  type StateVariable,
  type Voice,
  buildReferences,
  checksOf,
  evaluateCondition,
  getAllowedMutationOps,
  isValueValid,
  signalPayload,
  skillOf,
  usable,
} from "../domain/schema";
import { same } from "../editing/content";

/**
 * How a Conversation plays, for the playtest. The game has to do the same, so the rules only work
 * on plain data and `playthroughs/`, at the root of the repository, describes them for both.
 */

/** Everything the rules need to know about a Conversation. */
export type Script = Pick<ConversationGraph, "startNodeId" | "nodes" | "voices" | "stateVariables">
  & Partial<Pick<ConversationGraph, "deletedChecks">>;

/** Values by State Variable id. */
export type Values = Readonly<Record<string, StateValue>>;

/** Whether each Skill Check that was attempted succeeded the last time, by its id. */
export type Results = Readonly<Record<string, boolean>>;

export type CheckResult = { checkId: string; succeeded: boolean };

export type Spot =
  /** It follows the Entry Point when someone changes that. */
  | { kind: "start" }
  | Visit
  | ({ kind: "end" } & Detours);

/** Being at a Passage, or on the way to it. What a step leads to has to be settled before it's looked at. */
export type Visit = Detours & {
  kind: "passage";
  id: string;
  /** Nothing is left to attempt before the game gets it. */
  arrived?: boolean;
  /** Until it has: the Passage that arrived before it, if one did. */
  before?: string;
  /**
   * The Skill Checks that led from there to here, in order. That can be an Active one, and then the
   * own ones of Passages, of which all but the last failed.
   */
  ledHere: ReadonlyArray<CheckResult>;
  /** The Passive ones of its Response Options that were attempted in this visit. */
  tried: ReadonlyArray<CheckResult>;
  /** Waits for the result of this one. It was chosen with its Response Option, unless it's Passive. */
  asks?: { checkId: string; chosen: boolean };
};

/** What happened on the way without anyone being asked. Only for telling the writer. */
type Detours = {
  /** The Skill Checks that kept their Passage from being shown without being attempted. */
  skipped?: ReadonlyArray<Skipped>;
  /** It ended because failure led round again. */
  wentRound?: boolean;
};

export type Skipped = { name: string; why: "unfinished" | "locked" };

export type EmittedSignal = {
  /** Counts up. */
  id: number;
  name: string;
  payload: Record<string, StateValue>;
  /** In milliseconds since 1970. */
  time: number;
  /** What the Response Option says, or the title of the Passage that a Skill Check came before. */
  from: string;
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
  passive: boolean;
  passageId: string;
  /** Missing for a Passage's own. */
  optionId?: string;
  /** What the Response Option says, or the Passage's title. */
  from: string;
  name: string;
  skillName: string;
  skillColor: string;
  difficulty: number;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

export type Beat = ChoiceBeat | CheckBeat;

/** What a playthrough's Conversations share, and what decides what's available. */
export type State = {
  /** Only of State Variables that aren't at their default. May hold some that no longer fit. */
  values: Values;
  results: Results;
  /**
   * The ids of the Skill Checks with a Check Lock. Like results, they stay when someone deletes the
   * Skill Check, who may restore it.
   */
  locked: ReadonlyArray<string>;
};

export type Moment = State & {
  at: Spot;
  /** Newest first. */
  signals: ReadonlyArray<EmittedSignal>;
};

export type Playthrough = Moment & {
  /** The choices and results since the Conversation last started, or since someone went to another Passage. */
  path: ReadonlyArray<Beat>;
};

const MAX_SIGNALS = 80;

/** A new playthrough. */
export const BEGINNING: Playthrough = { at: { kind: "start" }, values: {}, results: {}, locked: [], signals: [], path: [] };

/** The Conversation again in the same playthrough, as when the player comes back to it. */
export function startAgain(play: Playthrough, script: Script): Playthrough {
  const resetting = new Set(script.stateVariables.filter(({ scope, autoReset }) => scope === "conversation" && autoReset).map(({ id }) => id));
  const values = Object.fromEntries(Object.entries(play.values).filter(([id]) => !resetting.has(id)));
  return { ...play, at: { kind: "start" }, values, path: [] };
}

/** Goes straight to a Passage, as if everything so far led to it. */
export const startAt = (play: Playthrough, script: Script, passageId: string): Playthrough =>
  ({ ...play, at: leadingTo(settledIn(play, script), passageId, []), path: [] });

/** Undoes a choice or a result, and all those after it. */
export function goBack(play: Playthrough, index = play.path.length - 1): Playthrough {
  const beat = play.path[index];
  return beat ? { ...beat.before, path: play.path.slice(0, index) } : play;
}

/** Undefined when the State Variable can't have this value. */
export function setValue(play: Playthrough, script: Script, variableId: string, value: StateValue): Playthrough | undefined {
  const variable = usable(script.stateVariables).find((each) => each.id === variableId);
  if (!variable || !isValueValid(value, variable)) return undefined;
  return withState(play, script, { ...play, values: { ...play.values, [variableId]: value } });
}

/** Gives a Skill Check a Check Lock, or takes it away. */
export const setLocked = (play: Playthrough, script: Script, checkId: string, locked: boolean): Playthrough =>
  withState(play, script, { ...play, locked: withLock(play.locked, checkId, locked) });

const withLock = (locks: State["locked"], checkId: string, locked: boolean) => {
  const others = locks.filter((id) => id !== checkId);
  return locked ? [...others, checkId] : others;
};

/** Puts every value back at its default, and forgets the results and Check Locks, without going anywhere. */
export const resetValues = (play: Playthrough, script: Script): Playthrough =>
  withState(play, script, { values: {}, results: {}, locked: [] });

/** What's asked already stays asked, and a Passage that arrived stays so, whatever the values are now. */
function withState(play: Playthrough, script: Script, { values, results, locked }: State): Playthrough {
  const next = { ...play, values, results, locked };
  const at = settle(settledIn(play, script), script, next);
  // For as long as it still begins the same way, it can follow the Entry Point.
  return play.at.kind === "start" && same(settledIn(next, script), at) ? next : { ...next, at };
}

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
  /** Set when a Check Lock is all that's in the way. */
  lockedCheck?: SkillCheck;
  /** The player doesn't see it at all. One that's neither available nor hidden is shown as locked. */
  hidden: boolean;
};

/** A Skill Check that needs a result. */
export type Asked = {
  check: SkillCheck;
  skill: Voice;
  /** What it belongs to. Without a Response Option, that's the Passage itself. */
  passage: PassageNode;
  option?: ResponseOption;
};

export type Look = {
  standing: Standing;
  /**
   * Null at the end. While a Skill Check comes before a Passage, that's still the one that arrived
   * last, or null if there's none.
   */
  passageId: string | null;
  passage?: PassageNode;
  /** None while waiting. */
  choices: ReadonlyArray<Choice>;
  /** Only while waiting. */
  asked?: Asked;
} & State & Detours;

/** How a playthrough stands, given how the Conversation is now. It has a value for every State Variable that isn't deleted. */
export function look(play: Playthrough, script: Script): Look {
  const at = settledIn(play, script);
  const { results, locked } = play;
  const state: State = { values: currentValues(play.values, script.stateVariables), results, locked };
  const { skipped, wentRound } = at;
  if (at.kind === "end") return { standing: "ended", passageId: null, choices: [], ...state, skipped, wentRound };

  const passage = passageIn(script, at.id);
  if (!passage) return { standing: "missing", passageId: at.id, choices: [], ...state, skipped };

  const asked = askedAt(at, passage, script);
  if (asked) {
    const shown = at.arrived ? at.id : at.before;
    return { standing: "waiting", passageId: shown ?? null, passage: passageIn(script, shown), choices: [], asked, ...state, skipped };
  }

  const known = buildReferences(script);
  const choices = passage.options.map((option): Choice => {
    const { lockedCheck, ...availability } = availabilityOf(option, at, script, state, known);
    return { option, availability, lockedCheck, hidden: !availability.passed && option.hideWhenUnmet === true };
  });
  const open = choices.some(({ availability }) => availability.passed);
  return { standing: choices.length === 0 ? "ended" : open ? "open" : "stuck", passageId: at.id, passage, choices, ...state, skipped };
}

function availabilityOf(
  { condition, check }: ResponseOption,
  { tried }: Visit,
  script: Script,
  state: State,
  known: References,
): ConditionEvalResult & Pick<Choice, "lockedCheck"> {
  const met = evaluateCondition(condition, state, known);
  if (!met.passed || !check) return met;
  if (!skillOf(check, script.voices)) return { passed: false, reason: "its Skill Check has no skill" };
  // One that succeeded and got locked since doesn't take back what it made available.
  const result = check.passive ? resultIn(tried, check) : undefined;
  if (result === false) return { passed: false, reason: "its Skill Check failed" };
  const isLocked = result === undefined && (check.passive || state.locked.includes(check.id));
  return isLocked ? { passed: false, reason: "its Skill Check is locked", lockedCheck: check } : met;
}

/** Why a Skill Check can't be attempted, if it can't. */
const obstacleTo = (check: SkillCheck, script: Script, { locked }: State): Skipped["why"] | undefined =>
  !skillOf(check, script.voices) ? "unfinished" : locked.includes(check.id) ? "locked" : undefined;

const passageIn = (script: Script, id: string | undefined) => script.nodes.find((node) => node.id === id);

/** How one of these Skill Checks went, if it's among them. */
const resultIn = (results: ReadonlyArray<CheckResult>, check: SkillCheck): boolean | undefined =>
  results.find(({ checkId }) => checkId === check.id)?.succeeded;

const settledIn = (play: Playthrough, script: Script) => settle(play.at, script, play);

/**
 * Goes on for as long as that doesn't take the game: until a Skill Check needs a result, or the
 * Passage arrives. What was asked already stays asked.
 *
 * A Skill Check that's unfinished or has a Check Lock isn't attempted. A Passage's own then goes the
 * way of failure.
 *
 * On the way from one Passage to the next, each one's own Skill Check fails at most once. Coming back
 * to it ends the Conversation, as it would otherwise go round and round.
 */
function settle(at: Spot, script: Script, state: State): Exclude<Spot, { kind: "start" }> {
  if (at.kind === "end") return at;
  let visit: Visit = at.kind === "start" ? { kind: "passage", id: script.startNodeId, ledHere: [], tried: [] } : at;
  const passedOver = new Set<string>();
  for (;;) {
    const passage = passageIn(script, visit.id);
    if (passage && askedAt(visit, passage, script)) return visit;
    visit = { ...visit, asks: undefined };
    if (!passage) return visit;

    if (passage.check && !visit.arrived) {
      const { check } = passage;
      const result = resultIn(visit.ledHere, check);
      if (result === false) return { kind: "end", skipped: visit.skipped, wentRound: true };
      if (result === undefined) {
        const why = obstacleTo(check, script, state);
        if (!why) return { ...visit, asks: { checkId: check.id, chosen: false } };
        passedOver.add(passage.id);
        const skipped = [...visit.skipped ?? [], { name: check.name, why }];
        const wentRound = check.failureTargetId != null && passedOver.has(check.failureTargetId);
        if (check.failureTargetId == null || wentRound) return { kind: "end", skipped, wentRound };
        visit = { ...visit, id: check.failureTargetId, skipped };
        continue;
      }
    }

    const current = { ...state, values: currentValues(state.values, script.stateVariables) };
    const known = buildReferences(script);
    const due = passage.options.find(({ condition, check }) =>
      check?.passive && !obstacleTo(check, script, state) && resultIn(visit.tried, check) === undefined
      && evaluateCondition(condition, current, known).passed);
    if (due?.check) return { ...visit, asks: { checkId: due.check.id, chosen: false } };
    return { ...visit, arrived: true, before: undefined };
  }
}

/**
 * Undefined when it doesn't wait, and when there's nothing to ask for anymore because someone deleted
 * the Skill Check or its skill, or made it Active or Passive. It then goes on without it, and what was
 * chosen can be chosen again. A Check Lock comes too late for it.
 */
function askedAt({ asks, arrived }: Visit, passage: PassageNode, script: Script): Asked | undefined {
  if (!asks) return undefined;
  const isOwn = !arrived && passage.check?.id === asks.checkId;
  const option = isOwn ? undefined : passage.options.find(({ check }) => check?.id === asks.checkId && !check.passive === asks.chosen);
  const check = isOwn ? passage.check : option?.check;
  const skill = check && skillOf(check, script.voices);
  return check && skill && { check, skill, passage, option };
}

/** Why something isn't possible. */
export type Refusal =
  | { refused: "unavailable"; reason: string }
  | { refused: "absent" }
  /** Nothing can be chosen until the Skill Check has a result. */
  | { refused: "waiting" }
  /** It isn't waiting for this Skill Check, or no longer. */
  | { refused: "unasked" };

/**
 * Selects a Response Option of the current Passage. With an Active Skill Check, the Conversation then
 * waits.
 */
export function choose(play: Playthrough, script: Script, optionId: string, now: number): Playthrough | Refusal {
  const { standing, passage, choices } = look(play, script);
  if (standing === "waiting") return { refused: "waiting" };
  const choice = choices.find(({ option }) => option.id === optionId);
  const at = settledIn(play, script);
  if (!passage || !choice || at.kind === "end") return { refused: "absent" };
  if (!choice.availability.passed) return { refused: "unavailable", reason: choice.availability.reason };

  const { option } = choice;
  const voice = script.voices.find((each) => each.id === passage.voiceId);
  const to: Spot = option.check && !option.check.passive
    ? { ...at, asks: { checkId: option.check.id, chosen: true } }
    : leadingTo(at, option.targetId, []);
  return take(play, play, script, option, option.text, to, now, {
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
  const { asked } = look(play, script);
  const at = settledIn(play, script);
  if (asked?.check.id !== checkId || at.kind === "end") return { refused: "unasked" };

  const { check, skill, passage, option } = asked;
  const from = option ? option.text : passage.title;
  // Before what follows from it, as Conditions can use the result, and State Mutations can unlock it again.
  const state = {
    ...play,
    results: { ...play.results, [checkId]: succeeded },
    locked: check.onceOnly ? withLock(play.locked, checkId, true) : play.locked,
  };
  return take(play, state, script, succeeded ? check.success : check.failure, from, afterResult(at, asked, succeeded), now, {
    checkId,
    succeeded,
    kind: "check",
    passive: check.passive === true,
    from,
    passageId: passage.id,
    optionId: option?.id,
    name: check.name,
    skillName: skill.name,
    skillColor: skill.color,
    difficulty: check.difficulty,
  });
}

function afterResult(at: Visit, { check, option }: Asked, succeeded: boolean): Spot {
  const result: CheckResult = { checkId: check.id, succeeded };
  if (option && check.passive) return { ...at, asks: undefined, tried: [...at.tried, result] };
  if (option) return leadingTo(at, succeeded ? option.targetId : check.failureTargetId, [result]);
  const ledHere = [...at.ledHere, result];
  return succeeded ? { ...at, asks: undefined, ledHere } : leadingTo(at, check.failureTargetId, ledHere, at.skipped);
}

/** Leaves for another Passage, whatever was going on. */
function leadingTo(from: Spot, targetId: string | null | undefined, ledHere: ReadonlyArray<CheckResult>, skipped?: ReadonlyArray<Skipped>): Spot {
  if (targetId == null) return { kind: "end", skipped };
  const before = from.kind !== "passage" ? undefined : from.arrived ? from.id : from.before;
  return { kind: "passage", id: targetId, before, ledHere, tried: [], skipped };
}

/** Applies what a choice or a result does to the state, and adds it to the path. */
function take(
  play: Playthrough,
  state: State,
  script: Script,
  { mutations, signals }: Outcome,
  from: string,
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
    from,
  }));
  const { values, results, locked } = mutate(state, mutations, script);
  return {
    at: settle(to, script, { values, results, locked }),
    values,
    results,
    locked,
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
 * A State Mutation that can't be applied changes nothing, and doesn't keep the others from being
 * applied. The validator points it out.
 */
function mutate({ values, results, locked }: State, mutations: ReadonlyArray<StateMutation>, script: Script): State {
  const variables = usable(script.stateVariables);
  for (const mutation of mutations) {
    if ("checkId" in mutation) {
      const { checkId, op } = mutation;
      if (checksOf(script.nodes).some(({ id }) => id === checkId)) locked = withLock(locked, checkId, op === "lock");
      continue;
    }
    const { variableId, op, value } = mutation;
    const variable = variables.find((each) => each.id === variableId);
    if (!variable || !getAllowedMutationOps(variable.type).includes(op)) continue;
    const current = currentValues(values, [variable])[variable.id];
    const next = op === "toggle" ? !current : op === "increment" && typeof value === "number" ? Number(current) + value : value;
    if (isValueValid(next, variable)) values = { ...values, [variable.id]: next };
  }
  return { values, results, locked };
}
