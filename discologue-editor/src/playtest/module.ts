import { Context, Effect, Layer, Schema } from "effect";
import address from "../../../discologue-rules/web/discologue_rules.wasm?url";
import type { OnCanvas } from "../domain/nodes";
import type { ConversationGraph, StateValue, Target, Verdict } from "../domain/schema";

/** Such as when the connection is gone, or the site was updated since the page was opened. */
export class RulesNotLoaded extends Schema.TaggedError<RulesNotLoaded>()("RulesNotLoaded", {
  cause: Schema.Defect(),
}) {}

/** What the rules play: a Conversation without Stacks and portals. */
export type Script = Pick<ConversationGraph, "start" | "stateVariables" | "voices"> & { readonly nodes: ReadonlyArray<OnCanvas> };

/** What a playthrough's Conversations share, and what decides where they go. */
export type State = {
  /** By State Variable id, and only of those that were set. May hold some that no longer fit. */
  readonly values: Readonly<Record<string, StateValue>>;
  /** Whether each Check that was attempted succeeded the last time, by its id. */
  readonly results: Readonly<Record<string, boolean>>;
  /** The ids of the Checks with a Check Lock. Like results, they stay when someone deletes the Check, who may restore it. */
  readonly locked: ReadonlyArray<string>;
  /** How often each Sequence was reached, by its id. */
  readonly visits: Readonly<Record<string, number>>;
};

/** Where a Conversation is. */
export type Place = {
  readonly spot:
    | { readonly kind: "toward"; readonly target: Target }
    /** Paused there. Someone may have deleted it since. */
    | { readonly kind: "at"; readonly nodeId: string }
    /** Paused at the line, and already further on than that. What's next waits until the player has read it. */
    | { readonly kind: "held"; readonly target: Target; readonly result: Place["ledHere"][number] | null }
    /** Coming round without a pause ends it too. */
    | { readonly kind: "end"; readonly wentRound: boolean };
  /** The Passage that arrived last, which the player still sees at Options and Checks. */
  readonly line: string | null;
  /** The Checks that were answered since the last Passage or Options, in order. */
  readonly ledHere: ReadonlyArray<{ readonly checkId: string; readonly succeeded: boolean }>;
  /** What it went through by itself since then. */
  readonly passed: ReadonlyArray<string>;
  /** It went on from the line before the player has read it, to bring along what comes with it. */
  readonly isAhead: boolean;
};

export type Step =
  | { do: "choose"; optionId: string }
  /** Goes on from a line that has nothing to choose. */
  | { do: "proceed" }
  | { do: "answer"; checkId: string; succeeded: boolean }
  /** Goes straight to a Node. */
  | { do: "goTo"; nodeId: string }
  | { do: "set"; variableId: string; value: StateValue }
  | { do: "setLocked"; checkId: string; locked: boolean }
  /** Puts every value back at its default, and forgets the results and Check Locks, and how far Sequences are. */
  | { do: "reset" }
  /** The Conversation starts again. */
  | { do: "start" };

/** What's in the way of a Response Option. */
export type Obstacle = "condition" | "usedUp" | "locked";

/**
 * - `open`: waits for a choice.
 * - `continue`: there's only the line to read, and something comes after it. The game goes on with `proceed`.
 * - `waiting`: waits for the result of a Check. Nothing can be chosen until then.
 * - `stuck`: every Response Option is unavailable. The Conversation is still paused, and what happens next is
 *   up to the game.
 * - `ended`: what was chosen or how a Check went ended it, or nothing comes after the line.
 * - `missing`: what it's at was deleted, or never existed.
 */
export type Standing = "open" | "continue" | "waiting" | "stuck" | "ended" | "missing";

export type Seen = {
  standing: Standing;
  lineId: string | null;
  /** The Options that the choices are from. */
  optionsId: string | null;
  /** In the order of those. */
  choices: ReadonlyArray<{ hidden: boolean; obstacle: Obstacle | null; verdict: Verdict | null; checkId: string | null }>;
  /** The Check that it waits for. */
  askedId: string | null;
  /** Of every State Variable that isn't deleted. */
  values: State["values"];
};

export type Took =
  | {
    at: Place;
    state: State;
    /** What it went through by itself, and which way it left each. */
    ways: ReadonlyArray<{ nodeId: string; outlet: string }>;
    /** When it got to a Passage: how many of `ways` came before that. */
    lineAfter: number | null;
    /** With the Effect that each is from. */
    emitted: ReadonlyArray<{ nodeId: string; name: string; payload: Record<string, StateValue> }>;
  }
  | { refused: "unavailable" | "absent" | "waiting" | "unasked" | "value" | "notContinuing" };

/** The rules of `discologue-rules`, as they are. Its `web` folder is the other side of this. */
export class Module extends Context.Service<Module, {
  look(script: Script, at: Place, state: State): Seen;
  take(script: Script, at: Place, state: State, step: Step): Took;
}>()("discologue/playtest/Module") {
  static readonly from = (read: () => Promise<BufferSource>) => Layer.effect(
    Module,
    Effect.tryPromise({
      try: async () => connect((await WebAssembly.instantiate(await read())).instance.exports as Exports),
      catch: (cause) => new RulesNotLoaded({ cause }),
    }),
  );

  static readonly layer = Module.from(async () => {
    const response = await fetch(address);
    if (!response.ok) throw new Error(`${address} gave ${response.status}`);
    return response.arrayBuffer();
  });
}

type Exports = {
  memory: WebAssembly.Memory;
  /** Where to write JSON of this length. */
  room: (length: number) => number;
  load: (at: number, length: number) => number;
  take: (at: number, length: number) => number;
  reply: () => number;
};

/** The rules don't use names or what's said, so typing doesn't change this. Reading it all again takes a while. */
const needed = ({ start, stateVariables, voices, nodes }: Script) => ({
  start,
  stateVariables,
  voices,
  nodes: nodes.map(({ name: _, position: __, ...node }) =>
    node.kind === "passage" ? { ...node, text: "" }
    : node.kind === "options" ? { ...node, options: node.options.map((option) => ({ ...option, text: "" })) }
    : node),
});

function connect({ memory, room, load, take, reply }: Exports): Module["Service"] {
  const call = (work: Exports["load"], content: string) => {
    const json = new TextEncoder().encode(content);
    const at = room(json.length);
    new Uint8Array(memory.buffer).set(json, at);
    const length = work(at, json.length);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, reply(), length)));
  };

  let last: Script | undefined;
  let loaded = "";
  const ask = (script: Script, at: Place, { values, results, locked, visits }: State, step: Step | { do: "look" }) => {
    if (script !== last) {
      const content = JSON.stringify(needed(script));
      const problem: string | null = content === loaded ? null : call(load, content);
      if (problem) throw new Error(`The rules can't read the Conversation: ${problem}`);
      loaded = content;
      last = script;
    }
    return call(take, JSON.stringify({ at, state: { values, results, locked, visits }, step }));
  };

  return {
    look: (script, at, state) => ask(script, at, state, { do: "look" }),
    take: ask,
  };
}
