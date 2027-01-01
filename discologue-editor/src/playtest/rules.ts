import {
  type CheckNode, type ConversationGraph, type OptionsNode, type PassageNode, type ResponseOption, type StateValue, type Voice, buildReferences, explainUnmet,
  formatCondition, formatMutationSummary, voiceOf,
} from "../domain/schema";
import { type Source, type Unfolded, NEXT, labelOf, nodeIn, ordinal, unfolded } from "../domain/nodes";
import { same } from "../editing/content";
import type { Module, Obstacle, Place, Seen, Standing, State, Step, Took } from "./module";

/**
 * What a playtest does with the rules for playing, which are in `discologue-rules`, so that it plays
 * like the game: it goes back, starts anywhere, follows edits, and tells the writer what happened.
 */

/** Everything that's needed to play a Conversation, and to say how that goes. */
export type Played = Pick<ConversationGraph, "start" | "startPosition" | "nodes" | "voices" | "stateVariables"> & Partial<Pick<ConversationGraph, "deletedNodes">>;

export type EmittedSignal = {
  /** Counts up. */
  readonly id: number;
  readonly name: string;
  readonly payload: Record<string, StateValue>;
  /** In milliseconds since 1970. */
  readonly time: number;
  /** What the Effect goes by. */
  readonly from: string;
};

/** Something that happened, with what was said as it was at the time. */
export type Entry =
  | { readonly is: "line"; readonly nodeId: string; readonly text: string; readonly voiceName?: string; readonly voiceColor?: string }
  /** `step` is for going back to before it. */
  | { readonly is: "chosen"; readonly nodeId: string; readonly text: string; readonly step: number }
  | {
    readonly is: "checked"; readonly nodeId: string; readonly code: string; readonly voiceName?: string; readonly voiceColor?: string;
    readonly difficulty: number; readonly succeeded: boolean; readonly step: number;
    /** It was a secret one that failed, so players hear nothing of it. */
    readonly isUnnoticed: boolean;
  }
  /** What a Node did that players never see. */
  | { readonly is: "note"; readonly nodeId: string; readonly text: string }
  | { readonly is: "signal"; readonly nodeId: string; readonly name: string };

export type Moment = State & {
  readonly at: Place;
  /** Newest first. */
  readonly signals: ReadonlyArray<EmittedSignal>;
  readonly log: ReadonlyArray<Entry>;
  /** The links that the last step followed. */
  readonly trail: ReadonlyArray<Source>;
  /**
   * Since the Conversation began, for as long as nobody did anything that depends on how: what it began
   * with, and where. It then follows edits to what comes first.
   */
  readonly opening?: Opening;
};
type Opening = State & Pick<Moment, "signals"> & {
  /** What someone went to. Without it, the Conversation began from its start. */
  readonly nodeId?: string;
  /** What had been said last. */
  readonly line: string | null;
  readonly time: number;
};

export type Playthrough = Moment & {
  /** What was before each step since the Conversation last began. */
  readonly path: ReadonlyArray<Moment>;
};

const MAX_SIGNALS = 80;
const FRESH: State = { values: {}, results: {}, locked: [], visits: {} };
const NOWHERE: Place = { spot: { kind: "toward", target: null }, line: null, ledHere: [], passed: [], isAhead: false };

const stateOf = ({ values, results, locked, visits }: State): State => ({ values, results, locked, visits });
const opened = (opening: Opening): Playthrough =>
  ({ ...stateOf(opening), signals: opening.signals, at: { ...NOWHERE, line: opening.line }, log: [], trail: [], path: [], opening });

/** A new playthrough. */
export const beginning = (time: number): Playthrough => opened({ ...FRESH, signals: [], line: null, time });

/** Undoes a step, and all those after it. */
export function goBack(play: Playthrough, step = play.path.length - 1): Playthrough {
  const before = play.path[step];
  return before ? { ...before, path: play.path.slice(0, step) } : play;
}

/** Why a Response Option can't be chosen, or whether. */
export type Choice = {
  readonly option: ResponseOption;
  readonly isAvailable: boolean;
  /** Why it isn't. */
  readonly reason?: string;
  /** What choosing it attempts. */
  readonly check?: CheckNode;
  /** A Check Lock is all that's in the way. */
  readonly isLockedOnly: boolean;
  /** The player doesn't see it at all. One that's neither available nor hidden is shown as locked. */
  readonly isHidden: boolean;
};

export type Look = State & Pick<Moment, "log" | "trail" | "signals"> & Pick<Place, "ledHere"> & {
  readonly standing: Standing;
  /** What was said last. The player still sees it at Options and Checks. */
  readonly line?: PassageNode;
  /** What can be chosen from. It may have arrived together with the line. */
  readonly options?: OptionsNode;
  /** Of every Response Option, in order. */
  readonly choices: ReadonlyArray<Choice>;
  /** Only while waiting. */
  readonly asked?: { readonly check: CheckNode; /** Also one that's deleted. */ readonly voice?: Voice };
  /** What to point out on the canvas. Null at the end. */
  readonly nodeId: string | null;
  /** It ended because it came round without a pause. */
  readonly wentRound: boolean;
};

/** Why something isn't possible. */
export type Refusal =
  | { refused: "unavailable"; reason: string }
  | { refused: "absent" }
  /** Nothing can be chosen until the Check has a result. */
  | { refused: "waiting" }
  /** It isn't waiting for this Check, or no longer. */
  | { refused: "unasked" }
  /** There's something to choose, or nothing comes next. */
  | { refused: "notContinuing" };

const obstacleText = (obstacle: Exclude<Obstacle, "condition">, check: CheckNode | undefined) =>
  `${check?.code ?? "its Check"} ${obstacle === "locked" ? "is locked" : "is Once Only, and was attempted before"}`;

export type Rules = ReturnType<typeof createRules>;

export function createRules(module: Module["Service"]) {
  type Done = Exclude<Took, { refused: string }>;
  const done = (took: Took): Done => {
    if ("refused" in took) throw new Error(`The rules refused what they said was possible: ${took.refused}`);
    return took;
  };

  /** What a step that the rules took makes of a playthrough, and what there is to tell about it. */
  function after(play: Moment, { graph }: Unfolded<Played>, { at, state, ways, lineAfter, emitted }: Done, first: Source | undefined, said: ReadonlyArray<Entry>, time: number): Moment {
    const known = buildReferences(graph);
    const log = [...play.log, ...said];
    const addLine = () => {
      const line = nodeIn(graph, at.line);
      if (line?.kind !== "passage") return;
      const voice = graph.voices.find(({ id }) => id === line.voiceId);
      log.push({ is: "line", nodeId: line.id, text: line.text, voiceName: voice?.name, voiceColor: voice?.color });
    };
    for (const [index, { nodeId, outlet }] of ways.entries()) {
      if (index === lineAfter) addLine();
      const node = nodeIn(graph, nodeId);
      const note = (text: string) => log.push({ is: "note", nodeId, text });
      switch (node?.kind) {
        case "check": note(`${node.code} can’t be attempted, so it goes the way of failure`); break;
        case "branch": {
          const met = node.cases.find(({ id }) => id === outlet);
          note(met ? `if ${formatCondition(met.condition, known)}` : "otherwise");
          break;
        }
        case "sequence": note(`${ordinal(state.visits[nodeId] ?? 1)} time`); break;
        case "effect":
          for (const mutation of node.mutations) note(formatMutationSummary(mutation, known));
          for (const signal of emitted) if (signal.nodeId === nodeId) log.push({ is: "signal", nodeId, name: signal.name });
      }
    }
    if (lineAfter === ways.length) addLine();
    const last = play.signals[0]?.id ?? 0;
    const signals = emitted.map(({ nodeId, name, payload }, index): EmittedSignal => {
      const effect = nodeIn(graph, nodeId);
      return { id: last + 1 + index, name, payload, time, from: effect ? labelOf(effect, graph) : "" };
    });
    return {
      ...state,
      at,
      log,
      signals: [...signals.toReversed(), ...play.signals].slice(0, MAX_SIGNALS),
      trail: [...(first ? [first] : []), ...ways.map(({ nodeId, outlet }) => ({ nodeId, key: outlet }))],
    };
  }

  /** How it stands by now, if it still follows how the Conversation begins. */
  function settled(play: Playthrough, written: Played): Playthrough {
    const { opening } = play;
    if (!opening) return play;
    const script = unfolded(written);
    const { nodeId } = opening;
    const target = nodeId === undefined ? script.graph.start
      : !nodeIn(script.graph, nodeId) && nodeIn(written, nodeId) ? script.entry(nodeId)
      : nodeId;
    const from = opened(opening);
    if (target === null) return { ...from, at: { ...NOWHERE, spot: { kind: "end", wentRound: false } } };
    const took = done(module.take(script.graph, from.at, opening, { do: "goTo", nodeId: target }));
    return { ...after(from, script, took, nodeId === undefined ? { nodeId: null, key: NEXT } : undefined, [], opening.time), opening, path: [] };
  }

  /** How a playthrough stands, given how the Conversation is now. It has a value for every State Variable that isn't deleted. */
  function look(unsettled: Playthrough, written: Played): Look {
    const play = settled(unsettled, written);
    const { graph, home } = unfolded(written);
    const seen = module.look(graph, play.at, play);
    const { results, locked, visits, log, trail, signals, at } = play;
    const state: State = { values: seen.values, results, locked, visits };
    const [line, options, check] = [seen.lineId, seen.optionsId, seen.askedId].map((id) => nodeIn(graph, id));
    const nodeId = options?.id ?? (at.spot.kind === "at" ? at.spot.nodeId : at.spot.kind === "held" ? at.line : null);
    // Options that come with a line were reached from it.
    const isWithLine = options && at.spot.kind === "at" && at.spot.nodeId === line?.id;
    return {
      ...state, log, signals,
      trail: isWithLine ? [...trail, { nodeId: line!.id, key: NEXT }] : trail,
      ledHere: at.ledHere,
      standing: seen.standing,
      line: line?.kind === "passage" ? line : undefined,
      options: options?.kind === "options" ? options : undefined,
      choices: options?.kind === "options" ? choicesOf(seen, options, graph, state) : [],
      asked: check?.kind === "check" ? { check, voice: voiceOf(check, graph.voices) } : undefined,
      nodeId: nodeId && home(nodeId),
      wentRound: at.spot.kind === "end" && at.spot.wentRound,
    };
  }

  function choicesOf({ choices }: Seen, { options }: OptionsNode, graph: Unfolded<Played>["graph"], state: State): Choice[] {
    const known = buildReferences(graph);
    return choices.map(({ obstacle, verdict, hidden, checkId }, index) => {
      const option = options[index];
      const attempted = nodeIn(graph, checkId);
      const check = attempted?.kind === "check" ? attempted : undefined;
      const reason = obstacle === "condition" ? explainUnmet(option.condition!, verdict!, state, known) : obstacle ? obstacleText(obstacle, check) : undefined;
      return { option, check, reason, isAvailable: !obstacle, isLockedOnly: obstacle === "locked", isHidden: hidden };
    });
  }

  /** Changes what's remembered, without going anywhere. Undefined when it can't be done. */
  function change(unsettled: Playthrough, written: Played, step: Step): Playthrough | undefined {
    const play = settled(unsettled, written);
    const { graph } = unfolded(written);
    const took = module.take(graph, play.at, play, step);
    if ("refused" in took) return undefined;
    const next = { ...play, ...took.state, opening: undefined };
    if (!play.opening) return next;
    // For as long as it still begins the same way, it can follow edits to that.
    const again = done(module.take(graph, NOWHERE, play.opening, step));
    const following = settled(opened({ ...play.opening, ...again.state }), written);
    return same(following.at, next.at) && same(stateOf(following), stateOf(next)) ? following : next;
  }

  function take(play: Playthrough, written: Played, step: Step, first: Source, said: ReadonlyArray<Entry>, time: number): Playthrough {
    const script = unfolded(written);
    const took = done(module.take(script.graph, play.at, play, step));
    const { path, ...before } = play;
    return { ...after(play, script, took, first, said, time), path: [...path, before] };
  }

  return {
    look,

    /** The Conversation again in the same playthrough, as when the player comes back to it. */
    startAgain(unsettled: Playthrough, written: Played, time: number): Playthrough {
      const play = settled(unsettled, written);
      const { graph } = unfolded(written);
      // Only for what comes with that, such as Auto-reset, as it's settled later.
      const { state } = done(module.take({ ...graph, start: null }, play.at, play, { do: "start" }));
      return opened({ ...state, signals: play.signals, line: null, time });
    },

    /** Goes straight to a Node, as if everything so far led to it. */
    startAt(unsettled: Playthrough, written: Played, nodeId: string, time: number): Playthrough {
      const play = settled(unsettled, written);
      return opened({ ...stateOf(play), signals: play.signals, line: play.at.line, nodeId, time });
    },

    /** Undefined when the State Variable can't have this value. */
    setValue: (play: Playthrough, written: Played, variableId: string, value: StateValue) =>
      change(play, written, { do: "set", variableId, value }),

    /** Gives a Check a Check Lock, or takes it away. */
    setLocked: (play: Playthrough, written: Played, checkId: string, locked: boolean): Playthrough =>
      change(play, written, { do: "setLocked", checkId, locked }) ?? play,

    /** Puts every value back at its default, and forgets everything about Checks and Sequences, without going anywhere. */
    resetValues: (play: Playthrough, written: Played): Playthrough => change(play, written, { do: "reset" }) ?? play,

    /** Going back doesn't bring them back either. */
    clearSignals(unsettled: Playthrough, written: Played): Playthrough {
      const play = settled(unsettled, written);
      const cleared = (moment: Moment): Moment => ({ ...moment, signals: [], opening: moment.signals.length > 0 ? undefined : moment.opening });
      return { ...cleared(play), path: play.path.map(cleared) };
    },

    /** Selects a Response Option. When it leads to a Check, the Conversation then waits. */
    choose(unsettled: Playthrough, written: Played, optionId: string, time: number): Playthrough | Refusal {
      const play = settled(unsettled, written);
      const { standing, options, choices } = look(play, written);
      if (standing === "waiting") return { refused: "waiting" };
      const choice = choices.find(({ option }) => option.id === optionId);
      if (!options || !choice) return { refused: "absent" };
      if (!choice.isAvailable) return { refused: "unavailable", reason: choice.reason ?? "" };
      const said: Entry = { is: "chosen", nodeId: options.id, text: choice.option.text, step: play.path.length };
      return take(play, written, { do: "choose", optionId }, { nodeId: options.id, key: optionId }, [said], time);
    },

    /** Goes on from a line that has nothing to choose. */
    proceed(unsettled: Playthrough, written: Played, time: number): Playthrough | Refusal {
      const play = settled(unsettled, written);
      const { standing, line } = look(play, written);
      if (standing === "waiting") return { refused: "waiting" };
      if (standing !== "continue" || !line) return { refused: "notContinuing" };
      // What led to what's next may have been a Check after the line.
      const from = (play.at.spot.kind === "held" && play.trail.at(-1)) || { nodeId: line.id, key: NEXT };
      return take(play, written, { do: "proceed" }, from, [], time);
    },

    /** Says how the Check went that the Conversation waits for. */
    answer(unsettled: Playthrough, written: Played, checkId: string, succeeded: boolean, time: number): Playthrough | Refusal {
      const play = settled(unsettled, written);
      const { asked } = look(play, written);
      if (asked?.check.id !== checkId) return { refused: "unasked" };
      const { check: { code, difficulty, secret = false }, voice } = asked;
      const of = { nodeId: checkId, code, difficulty, voiceName: voice?.name, voiceColor: voice?.color };
      const said: Entry = { is: "checked", ...of, succeeded, isUnnoticed: secret && !succeeded, step: play.path.length };
      return take(play, written, { do: "answer", checkId, succeeded }, { nodeId: checkId, key: succeeded ? "success" : "failure" }, [said], time);
    },
  };
}
