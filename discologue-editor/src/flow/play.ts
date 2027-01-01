import {
  type CompareOp, type ConditionExpr, type References, type StateMutation, type StateValue, type Verdict, explainUnmet, formatCondition,
  formatMutationSummary, getAllowedCompareOps, isValueValid, outcomeOf, usable,
} from "../domain/schema";
import {
  type CheckNode, type Flow, type Option, type OptionsNode, type PassageNode, type Source, type Target, NEXT, OTHERWISE, checkBehind,
  nodeIn, ordinal, referencesOf, unstacked,
} from "./model";

/**
 * How a flow plays. From each node it goes on by itself until the player has something to read or
 * choose, or the game has to answer a Check.
 */

export type State = {
  /** Only what was set. */
  readonly values: Readonly<Record<string, StateValue>>;
  /** Whether each Check that was attempted succeeded the last time. */
  readonly results: Readonly<Record<string, boolean>>;
  /** The Checks with a Check Lock. */
  readonly locked: ReadonlyArray<string>;
  /** How often each Sequence was reached. */
  readonly visits: Readonly<Record<string, number>>;
};
export const FRESH: State = { values: {}, results: {}, locked: [], visits: {} };

export type Entry =
  | { readonly is: "line"; readonly nodeId: string; readonly text: string; readonly voiceName?: string; readonly voiceColor?: string }
  | { readonly is: "chosen"; readonly nodeId: string; readonly text: string }
  | { readonly is: "checked"; readonly nodeId: string; readonly name: string; readonly succeeded: boolean }
  /** What a node did that players never see. */
  | { readonly is: "note"; readonly nodeId: string; readonly text: string }
  | { readonly is: "signal"; readonly nodeId: string; readonly name: string; readonly payload: Record<string, StateValue>; readonly time: number };

export type Playthrough = {
  readonly state: State;
  /** Null once it has ended. */
  readonly at: string | null;
  /** The last Passage that arrived, which stays on the screen. */
  readonly lineId: string | null;
  /** What it went through since the last stop, so that it can't go round for ever. */
  readonly passed: ReadonlyArray<string>;
  readonly wentRound: boolean;
  readonly log: ReadonlyArray<Entry>;
  /** The links that the last step followed. */
  readonly trail: ReadonlyArray<Source>;
  /** Before the last step. */
  readonly previous?: Playthrough;
};

// ---- Values and Conditions ----

/** Of every State Variable that isn't deleted. One that no longer fits gives way to the default. */
export const valuesOf = (flow: Flow, state: State): Record<string, StateValue> =>
  Object.fromEntries(usable(flow.stateVariables).map((variable) => {
    const set = state.values[variable.id];
    return [variable.id, set !== undefined && isValueValid(set, variable) ? set : variable.defaultValue];
  }));

function compare(op: CompareOp, actual: StateValue, expected: StateValue): boolean {
  const [a, b] = [actual, expected].map((value) => (typeof value === "string" ? value.toLowerCase() : value));
  switch (op) {
    case "eq": return a === b;
    case "neq": return a !== b;
    case "lt": return a < b;
    case "lte": return a <= b;
    case "gt": return a > b;
    case "gte": return a >= b;
    case "contains": return String(a).includes(String(b));
  }
}

/** Null when any part of it can't be worked out. Negating that doesn't make it true. */
export function workOut(condition: ConditionExpr, flow: Flow, state: State): Verdict {
  switch (condition.kind) {
    case "check":
      return { met: nodeIn(flow, condition.checkId)?.kind === "check" ? outcomeOf(state.results[condition.checkId]) === condition.result : null, rules: [] };
    case "compare": {
      const variable = usable(flow.stateVariables).find(({ id }) => id === condition.variableId);
      const fits = variable && getAllowedCompareOps(variable.type).includes(condition.op) && typeof condition.value === typeof variable.defaultValue;
      return { met: fits ? compare(condition.op, valuesOf(flow, state)[variable.id], condition.value) : null, rules: [] };
    }
    case "group": {
      const rules = condition.rules.map((rule) => workOut(rule, flow, state));
      if (rules.some(({ met }) => met === null)) return { met: null, rules };
      const met = condition.logic === "and" ? rules.every((rule) => rule.met) : rules.length === 0 || rules.some((rule) => rule.met);
      return { met: met !== condition.negate, rules };
    }
  }
}
const isMet = (condition: ConditionExpr | undefined, flow: Flow, state: State) => condition !== undefined && workOut(condition, flow, state).met === true;

/** One that can't be applied changes nothing. */
function mutate(state: State, mutation: StateMutation, flow: Flow): State {
  if ("checkId" in mutation) {
    if (nodeIn(flow, mutation.checkId)?.kind !== "check") return state;
    const others = state.locked.filter((id) => id !== mutation.checkId);
    return { ...state, locked: mutation.op === "lock" ? [...others, mutation.checkId] : others };
  }
  const variable = usable(flow.stateVariables).find(({ id }) => id === mutation.variableId);
  if (!variable) return state;
  const current = valuesOf(flow, state)[variable.id];
  const next = mutation.op === "set" ? mutation.value
    : mutation.op === "increment" ? (typeof current === "number" ? current + (Number(mutation.value) || 0) : undefined)
    : typeof current === "boolean" ? !current : undefined;
  return next !== undefined && isValueValid(next, variable) ? { ...state, values: { ...state.values, [variable.id]: next } } : state;
}

const canAttempt = (check: CheckNode, state: State) =>
  !state.locked.includes(check.id) && !(check.onceOnly && state.results[check.id] !== undefined);

// ---- Going on ----

/** Follows a link, and goes on until something has to be read, chosen or answered. */
function follow(written: Flow, from: Playthrough, source: Source, first: Target, said: ReadonlyArray<Entry> = [], passed: ReadonlyArray<string> = []): Playthrough {
  const { flow, entry } = unstacked(written);
  const known = referencesOf(flow);
  const log = [...from.log, ...said];
  const trail = [source];
  const seen = [...passed];
  let { state, lineId } = from;
  let target = entry(first);
  const stop = (at: string | null, wentRound = false): Playthrough =>
    ({ state, at, lineId, passed: seen, wentRound, log, trail, previous: from.at === null && from.log.length === 0 ? undefined : from });

  for (;;) {
    const node = nodeIn(flow, target);
    if (!node) return stop(null);
    if (node.kind === "passage") {
      lineId = node.id;
      const voice = flow.voices.find(({ id }) => id === node.voiceId);
      log.push({ is: "line", nodeId: node.id, text: node.text, voiceName: voice?.name, voiceColor: voice?.color });
      return stop(node.id);
    }
    if (node.kind === "options") return stop(node.id);
    if (seen.includes(node.id)) return stop(null, true);
    seen.push(node.id);
    const note = (text: string) => log.push({ is: "note", nodeId: node.id, text });
    const leave = (key: string, next: Target) => {
      trail.push({ nodeId: node.id, key });
      target = next;
    };
    switch (node.kind) {
      case "check":
        if (canAttempt(node, state)) return stop(node.id);
        note(`${node.code} can’t be attempted, so it goes the way of failure`);
        leave("failure", node.failure);
        break;
      case "branch": {
        const met = node.cases.find(({ condition }) => isMet(condition, flow, state));
        note(met ? `if ${formatCondition(met.condition, known)}` : "otherwise");
        leave(met?.id ?? OTHERWISE, met ? met.next : node.otherwise);
        break;
      }
      case "sequence": {
        const count = state.visits[node.id] ?? 0;
        state = { ...state, visits: { ...state.visits, [node.id]: count + 1 } };
        const index = node.after === "loop" ? count % node.turns.length : Math.min(count, node.turns.length - 1);
        const turn = node.turns[index];
        note(`${ordinal(count + 1)} time`);
        leave(turn?.id ?? NEXT, turn?.next ?? null);
        break;
      }
      case "effect":
        for (const mutation of node.mutations) {
          state = mutate(state, mutation, flow);
          note(formatMutationSummary(mutation, known));
        }
        for (const { name, fields } of node.signals) {
          if (!name.trim()) continue;
          const named = fields.filter((field) => field.name.trim()).map((field) => [field.name.trim(), field.value] as const);
          log.push({ is: "signal", nodeId: node.id, name: name.trim(), payload: Object.fromEntries(named), time: Date.now() });
        }
        leave(NEXT, node.next);
    }
  }
}

const NOWHERE: Omit<Playthrough, "state"> = { at: null, lineId: null, passed: [], wentRound: false, log: [], trail: [] };

/** The Conversation from its start, or from another node. */
export function begin(flow: Flow, state: State, from?: string): Playthrough {
  return follow(flow, { ...NOWHERE, state }, { nodeId: null, key: NEXT }, from ?? flow.start);
}

/** What the next time in the same playthrough begins with. */
export function forAnotherTime(flow: Flow, { values, ...state }: State): State {
  const resets = new Set(flow.stateVariables.filter(({ scope, autoReset }) => scope === "conversation" && autoReset).map(({ id }) => id));
  return { ...state, values: Object.fromEntries(Object.entries(values).filter(([id]) => !resets.has(id))) };
}

// ---- How it stands ----

export type Choice = {
  readonly option: Option;
  readonly isAvailable: boolean;
  /** Why it isn't. */
  readonly reason?: string;
  /** Players don't see it at all. */
  readonly isHidden: boolean;
  /** What choosing it attempts. */
  readonly check?: CheckNode;
};

/**
 * - `continue`: there's only the line to read, and something comes after it.
 * - `choose`: waits for the player.
 * - `stuck`: it would, but every option is unavailable.
 * - `check`: waits for the game.
 * - `ended`: also when the last line is still there.
 */
export type Look = {
  readonly standing: "continue" | "choose" | "stuck" | "check" | "ended";
  readonly line?: PassageNode;
  readonly list?: OptionsNode;
  readonly choices: ReadonlyArray<Choice>;
  readonly check?: CheckNode;
  /** What to point out on the canvas. */
  readonly nodeId: string | null;
};

const choiceOf = (option: Option, flow: Flow, state: State, known: References): Choice => {
  const check = checkBehind(flow, option.next);
  const verdict = option.condition && workOut(option.condition, flow, state);
  const reason = verdict && verdict.met !== true
    ? explainUnmet(option.condition!, verdict, { values: valuesOf(flow, state), results: state.results }, known)
    : check && !canAttempt(check, state)
      ? state.locked.includes(check.id) ? `${check.code} is locked` : `${check.code} is Once Only, and was attempted before`
      : undefined;
  return { option, check, reason, isAvailable: reason === undefined, isHidden: reason !== undefined && option.hideWhenUnmet === true };
};

/** How it stands now, given how the Conversation is now, which someone may have changed meanwhile. */
export function look(written: Flow, play: Playthrough): Look {
  const { flow } = unstacked(written);
  const at = nodeIn(flow, play.at);
  const shown = nodeIn(flow, play.lineId);
  const line = shown?.kind === "passage" ? shown : undefined;
  if (at?.kind === "check") return { standing: "check", line, check: at, choices: [], nodeId: at.id };
  const after = at?.kind === "passage" ? nodeIn(flow, at.next) : undefined;
  // A line and the options right after it arrive together.
  const list = at?.kind === "options" ? at : after?.kind === "options" ? after : undefined;
  if (list) {
    const known = referencesOf(flow);
    const choices = list.options.map((option) => choiceOf(option, flow, play.state, known));
    return { standing: choices.some(({ isAvailable }) => isAvailable) ? "choose" : "stuck", line, list, choices, nodeId: list.id };
  }
  return { standing: after ? "continue" : "ended", line, choices: [], nodeId: at?.id ?? null };
}

// ---- Steps, which change nothing when they aren't possible ----

export function choose(flow: Flow, play: Playthrough, optionId: string): Playthrough {
  const { list, choices } = look(flow, play);
  const choice = choices.find(({ option }) => option.id === optionId);
  if (!list || !choice?.isAvailable) return play;
  return follow(flow, play, { nodeId: list.id, key: optionId }, choice.option.next, [{ is: "chosen", nodeId: list.id, text: choice.option.text }]);
}

export function proceed(flow: Flow, play: Playthrough): Playthrough {
  const { standing, line } = look(flow, play);
  return standing === "continue" && line ? follow(flow, play, { nodeId: line.id, key: NEXT }, line.next) : play;
}

export function answer(flow: Flow, play: Playthrough, succeeded: boolean): Playthrough {
  const { check } = look(flow, play);
  if (!check) return play;
  const state = { ...play.state, results: { ...play.state.results, [check.id]: succeeded } };
  const from = follow(
    flow, { ...play, state }, { nodeId: check.id, key: succeeded ? "success" : "failure" }, succeeded ? check.success : check.failure,
    [{ is: "checked", nodeId: check.id, name: check.code, succeeded }], play.passed,
  );
  return { ...from, previous: play };
}

export const setValue = (state: State, variableId: string, value: StateValue): State => ({ ...state, values: { ...state.values, [variableId]: value } });
export const setLocked = (state: State, checkId: string, locked: boolean): State =>
  ({ ...state, locked: [...state.locked.filter((id) => id !== checkId), ...(locked ? [checkId] : [])] });
