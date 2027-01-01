import {
  type Alternate,
  type ConditionExpr,
  type ConversationGraph,
  type Outcome,
  type PassageNode,
  type ResponseOption,
  type Check,
  type StateValue,
  type Voice,
  NEXT,
  buildReferences,
  explainUnmet,
  voiceOf,
} from "../domain/schema";
import { same } from "../editing/content";
import type { Module, Obstacle, Seen, Step } from "./module";

/**
 * What a playtest does with the rules for playing, which are in `discologue-rules`, so that it plays
 * like the game: it goes back, starts anywhere, follows edits, and tells the writer what happened.
 */

/** Everything the rules need to know about a Conversation. */
export type Script = Pick<ConversationGraph, "startNodeId" | "nodes" | "voices" | "stateVariables">
  & Partial<Pick<ConversationGraph, "openings" | "deletedChecks">>;

/** Values by State Variable id. */
export type Values = Readonly<Record<string, StateValue>>;

/** Whether each Check that was attempted succeeded the last time, by its id. */
export type Results = Readonly<Record<string, boolean>>;

export type CheckResult = { checkId: string; succeeded: boolean };

export type Spot =
  /** It follows how the Conversation begins when someone changes that. */
  | { kind: "start" }
  | Place;

export type Place = Visit | { kind: "end"; skipped: ReadonlyArray<string>; wentRound: boolean };

/** Being at a Passage, or on the way to it. */
export type Visit = {
  kind: "passage";
  passageId: string;
  /** Nothing is left to attempt before the game gets it. */
  arrived: boolean;
  /** Once it has: the Alternate that it arrived with. Null for the Passage's own text. */
  alternate: string | null;
  /** Until it has: the Passage that arrived before it, if one did. */
  before: string | null;
  /** What that one arrived with. */
  beforeAlternate: string | null;
  /**
   * The Checks that led from there to here, in order. That can be an Active one, and then the
   * own ones of Passages, of which all but the last failed.
   */
  ledHere: ReadonlyArray<CheckResult>;
  /** The Passive ones of its Response Options that were attempted in this visit. */
  tried: ReadonlyArray<CheckResult>;
  /** Waits for the result of this one. It was chosen with its Response Option, unless it's Passive. */
  asks: { checkId: string; chosen: boolean } | null;
  /** The names of the Checks that kept their Passage from being shown without being attempted. */
  skipped: ReadonlyArray<string>;
};

/** On the way to a Passage, without anything having led there. */
export const toward = (passageId: string): Visit =>
  ({
    kind: "passage", passageId, arrived: false, alternate: null, before: null, beforeAlternate: null,
    ledHere: [], tried: [], asks: null, skipped: [],
  });

export type EmittedSignal = {
  /** Counts up. */
  id: number;
  name: string;
  payload: Record<string, StateValue>;
  /** In milliseconds since 1970. */
  time: number;
  /** What the Response Option says, or the title of the Passage that a Check came before. */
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

/** How a Check went, which is a step of its own, so that it can be taken back on its own. */
export type CheckBeat = CheckResult & {
  kind: "check";
  passive: boolean;
  passageId: string;
  /** Missing for a Passage's own. */
  optionId?: string;
  /** What the Response Option says, or the Passage's title. */
  from: string;
  name: string;
  voiceName?: string;
  voiceColor?: string;
  difficulty: number;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

/** Going on from a Passage without a choice, once its text was shown. */
export type ProceedBeat = {
  kind: "proceed";
  passageId: string;
  /** Missing when its own Check led on, which succeeded then. */
  optionId?: typeof NEXT;
  succeeded?: true;
  voiceName?: string;
  voiceColor?: string;
  text: string;
  emitted: ReadonlyArray<EmittedSignal>;
  before: Moment;
};

export type Beat = ChoiceBeat | CheckBeat | ProceedBeat;

/** What a playthrough's Conversations share, and what decides what's available. */
export type State = {
  /** Only of State Variables that aren't at their default. May hold some that no longer fit. */
  values: Values;
  results: Results;
  /**
   * The ids of the Checks with a Check Lock. Like results, they stay when someone deletes the
   * Check, who may restore it.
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

/** Undoes a choice or a result, and all those after it. */
export function goBack(play: Playthrough, index = play.path.length - 1): Playthrough {
  const beat = play.path[index];
  return beat ? { ...beat.before, path: play.path.slice(0, index) } : play;
}

/** Going back doesn't bring them back either. */
export const clearSignals = (play: Playthrough): Playthrough => ({
  ...play,
  signals: [],
  path: play.path.map((beat) => ({ ...beat, before: { ...beat.before, signals: [] } })),
});

/**
 * - `open`: waits for a choice.
 * - `continue`: another Passage comes next without a choice. This one's text is all there is to show, and
 *   the game goes on with `proceed`.
 * - `waiting`: waits for the result of a Check. Nothing can be chosen until then.
 * - `stuck`: every Response Option is unavailable. The Conversation is still paused, and what
 *   happens next is up to the game.
 * - `ended`: the last Response Option ended it, or the Passage has none and leads nowhere.
 * - `missing`: the Passage was deleted, or never existed.
 */
export type Standing = "open" | "continue" | "waiting" | "stuck" | "ended" | "missing";

export type Choice = {
  option: ResponseOption;
  /** Whether it can be chosen, and why not. */
  availability: { passed: boolean; reason?: string };
  /** Set when a Check Lock is all that's in the way. */
  lockedCheck?: Check;
  /** The player doesn't see it at all. One that's neither available nor hidden is shown as locked. */
  hidden: boolean;
};

/** A Check that needs a result. */
export type Asked = {
  check: Check;
  /** Also one that's deleted. */
  voice?: Voice;
  /** What it belongs to. Without a Response Option, that's the Passage itself. */
  passage: PassageNode;
  option?: ResponseOption;
};

export type Look = {
  standing: Standing;
  /**
   * Null at the end. While a Check comes before a Passage, that's still the one that arrived
   * last, or null if there's none.
   */
  passageId: string | null;
  passage?: PassageNode;
  /** The one that the Passage has instead of its own text. */
  alternate?: Alternate;
  /** What the Passage says. */
  text: string;
  /** None while waiting. */
  choices: ReadonlyArray<Choice>;
  /** Only while waiting. */
  asked?: Asked;
  skipped: ReadonlyArray<string>;
  /** It ended because failure led round again. */
  wentRound: boolean;
} & State;

/** Why something isn't possible. */
export type Refusal =
  | { refused: "unavailable"; reason: string }
  | { refused: "absent" }
  /** Nothing can be chosen until the Check has a result. */
  | { refused: "waiting" }
  /** It isn't waiting for this Check, or no longer. */
  | { refused: "unasked" }
  /** No Passage comes next without a choice. */
  | { refused: "notContinuing" };

const OBSTACLES: Record<Exclude<Obstacle, "condition">, string> = {
  failed: "its Check failed",
  usedUp: "its Check is Once Only, and was attempted before",
  locked: "its Check is locked",
};

/** Null for where the Conversation begins, which the rules decide. */
const placeOf = ({ at }: Playthrough): Place | null => (at.kind === "start" ? null : at);

const passageIn = (script: Script, id: string | null) => script.nodes.find((node) => node.id === id);

export type Rules = ReturnType<typeof createRules>;

export function createRules(module: Module["Service"]) {
  /** How a playthrough stands, given how the Conversation is now. It has a value for every State Variable that isn't deleted. */
  function look(play: Playthrough, script: Script): Look {
    const seen = module.look(script, placeOf(play), play);
    const { at, standing, passageId, alternateId, values } = seen;
    const { results, locked } = play;
    const state: State = { values, results, locked };
    const passage = passageIn(script, passageId);
    const alternate = passage?.alternates?.find(({ id }) => id === alternateId);
    return {
      standing,
      passageId,
      passage,
      alternate,
      text: (alternate ?? passage)?.text ?? "",
      choices: choicesOf(seen, passage, script, state),
      asked: askedIn(seen, script),
      skipped: at.skipped,
      wentRound: at.kind === "end" && at.wentRound,
      ...state,
    };
  }

  /** Undefined when it can't be done. */
  function change(play: Playthrough, script: Script, step: Step): Playthrough | undefined {
    const took = module.take(script, placeOf(play), play, step);
    if ("refused" in took) return undefined;
    const next = { ...play, ...took.state };
    // For as long as it still begins the same way, it can follow edits to that.
    const follows = play.at.kind === "start" && same(module.look(script, placeOf(play), next).at, took.at);
    return follows ? next : { ...next, at: took.at };
  }

  function take(
    play: Playthrough,
    script: Script,
    step: Step,
    from: string,
    now: number,
    beat: Omit<ChoiceBeat, "emitted" | "before"> | Omit<CheckBeat, "emitted" | "before"> | Omit<ProceedBeat, "emitted" | "before">,
  ): Playthrough {
    const took = module.take(script, placeOf(play), play, step);
    if ("refused" in took) throw new Error(`The rules refused what they said was possible: ${took.refused}`);
    const { path, ...before } = play;
    const lastSignal = play.signals[0]?.id ?? 0;
    const emitted = took.emitted.map((signal, index): EmittedSignal => ({ id: lastSignal + 1 + index, ...signal, time: now, from }));
    return {
      ...took.state,
      at: took.at,
      signals: [...emitted.toReversed(), ...play.signals].slice(0, MAX_SIGNALS),
      path: [...path, { ...beat, emitted, before }],
    };
  }

  return {
    look,

    /** The Conversation again in the same playthrough, as when the player comes back to it. */
    startAgain: (play: Playthrough, script: Script): Playthrough =>
      ({ ...play, ...change(play, script, { do: "start" }), at: { kind: "start" }, path: [] }),

    /** Goes straight to a Passage, as if everything so far led to it. */
    startAt: (play: Playthrough, script: Script, passageId: string): Playthrough =>
      ({ ...play, ...change(play, script, { do: "goTo", passageId }), path: [] }),

    /** Undefined when the State Variable can't have this value. */
    setValue: (play: Playthrough, script: Script, variableId: string, value: StateValue) =>
      change(play, script, { do: "set", variableId, value }),

    /** Gives a Check a Check Lock, or takes it away. */
    setLocked: (play: Playthrough, script: Script, checkId: string, locked: boolean): Playthrough =>
      change(play, script, { do: "setLocked", checkId, locked }) ?? play,

    /** Puts every value back at its default, and forgets the results and Check Locks, without going anywhere. */
    resetValues: (play: Playthrough, script: Script): Playthrough => change(play, script, { do: "reset" }) ?? play,

    /**
     * Selects a Response Option of the current Passage. With an Active Check, the Conversation then
     * waits.
     */
    choose(play: Playthrough, script: Script, optionId: string, now: number): Playthrough | Refusal {
      const { standing, passage, text, choices } = look(play, script);
      if (standing === "waiting") return { refused: "waiting" };
      const choice = choices.find(({ option }) => option.id === optionId);
      if (!passage || !choice) return { refused: "absent" };
      const { option, availability } = choice;
      if (!availability.passed) return { refused: "unavailable", reason: availability.reason ?? "" };

      const voice = script.voices.find((each) => each.id === passage.voiceId);
      return take(play, script, { do: "choose", optionId }, option.text, now, {
        kind: "choice",
        passageId: passage.id,
        optionId,
        voiceName: voice?.name,
        voiceColor: voice?.color,
        text,
        chosenText: option.text,
      });
    },

    /** Goes on to the Passage that comes next without a choice. */
    proceed(play: Playthrough, script: Script, now: number): Playthrough | Refusal {
      const { standing, passage, text } = look(play, script);
      if (standing === "waiting") return { refused: "waiting" };
      if (standing !== "continue" || !passage) return { refused: "notContinuing" };

      const voice = script.voices.find((each) => each.id === passage.voiceId);
      return take(play, script, { do: "proceed" }, passage.title, now, {
        kind: "proceed",
        passageId: passage.id,
        ...(passage.check?.successTargetId ? { succeeded: true } : { optionId: NEXT }),
        voiceName: voice?.name,
        voiceColor: voice?.color,
        text,
      });
    },

    /** Says how the Check went that the Conversation waits for. */
    answer(play: Playthrough, script: Script, checkId: string, succeeded: boolean, now: number): Playthrough | Refusal {
      const { asked } = look(play, script);
      if (asked?.check.id !== checkId) return { refused: "unasked" };

      const { check, voice, passage, option } = asked;
      const from = option ? option.text : passage.title;
      return take(play, script, { do: "answer", checkId, succeeded }, from, now, {
        checkId,
        succeeded,
        kind: "check",
        passive: check.passive === true,
        from,
        passageId: passage.id,
        optionId: option?.id,
        name: check.name,
        voiceName: voice?.name,
        voiceColor: voice?.color,
        difficulty: check.difficulty,
      });
    },
  };
}

function choicesOf({ choices }: Seen, passage: PassageNode | undefined, script: Script, state: State): Choice[] {
  if (!passage || choices.length === 0) return [];
  const known = buildReferences(script);
  return choices.map(({ obstacle, verdict, hidden }, index) => {
    const option = passage.options[index];
    const reason = obstacle === "condition"
      ? explainUnmet(option.condition as ConditionExpr, verdict!, state, known)
      : obstacle ? OBSTACLES[obstacle] : undefined;
    return {
      option,
      availability: { passed: !obstacle, reason },
      lockedCheck: obstacle === "locked" ? option.check : undefined,
      hidden,
    };
  });
}

function askedIn({ asked }: Seen, script: Script): Asked | undefined {
  if (!asked) return undefined;
  const passage = passageIn(script, asked.passageId)!;
  const option = passage.options.find(({ id }) => id === asked.optionId);
  const check = (option ?? passage).check!;
  return { check, voice: voiceOf(check, script.voices), passage, option };
}
