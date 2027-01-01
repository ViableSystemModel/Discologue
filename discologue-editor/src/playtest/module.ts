import { Context, Effect, Layer, Schema } from "effect";
import address from "../../../discologue-rules/web/discologue_rules.wasm?url";
import type { StateValue, Verdict } from "../domain/schema";
import type { Place, Script, Standing, State } from "./rules";

/** Such as when the connection is gone, or the site was updated since the page was opened. */
export class RulesNotLoaded extends Schema.TaggedError<RulesNotLoaded>()("RulesNotLoaded", {
  cause: Schema.Defect(),
}) {}

export type Step =
  | { do: "choose"; optionId: string }
  /** Goes on from a Passage whose own Check succeeded, which it then leaves to its success target. */
  | { do: "proceed" }
  | { do: "answer"; checkId: string; succeeded: boolean }
  /** Goes straight to a Passage, which isn't settled until it's looked at. */
  | { do: "goTo"; passageId: string }
  | { do: "set"; variableId: string; value: StateValue }
  | { do: "setLocked"; checkId: string; locked: boolean }
  /** Puts every value back at its default, and forgets the results and Check Locks. */
  | { do: "reset" }
  /** The Conversation starts again. */
  | { do: "start" };

/** What's in the way of a Response Option. */
export type Obstacle = "condition" | "failed" | "usedUp" | "locked";

export type Seen = {
  /** Where that leads: until a Check needs a result, or the Passage arrives. */
  at: Place;
  standing: Standing;
  passageId: string | null;
  /** Null when it shows the Passage's own text. */
  alternateId: string | null;
  /** In the order of the Passage's Response Options. */
  choices: ReadonlyArray<{ hidden: boolean; obstacle: Obstacle | null; verdict: Verdict | null }>;
  asked: { checkId: string; passageId: string; optionId: string | null } | null;
  values: State["values"];
};

export type Took =
  | { at: Place; state: State; emitted: ReadonlyArray<{ name: string; payload: Record<string, StateValue> }> }
  | { refused: "unavailable" | "absent" | "waiting" | "unasked" | "value" | "notContinuing" };

/** The rules of `discologue-rules`, as they are. Its `web` folder is the other side of this. */
export class Module extends Context.Service<Module, {
  /** A place of null is where the Conversation begins. */
  look(script: Script, at: Place | null, state: State): Seen;
  take(script: Script, at: Place | null, state: State, step: Step): Took;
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

/** The rules don't use titles or what's said, so typing doesn't change this. Reading it all again takes a while. */
const needed = ({ startNodeId, openings, stateVariables, voices, nodes }: Script) => ({
  startNodeId,
  openings,
  stateVariables,
  voices,
  nodes: nodes.map(({ id, voiceId, alternates, check, options }) => ({
    id, title: "", voiceId, text: "", check,
    alternates: alternates?.map((alternate) => ({ ...alternate, text: "" })),
    options: options.map((option) => ({ ...option, text: "" })),
  })),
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
  const ask = (script: Script, at: Place | null, { values, results, locked }: State, step: Step | { do: "look" }) => {
    if (script !== last) {
      const content = JSON.stringify(needed(script));
      const problem: string | null = content === loaded ? null : call(load, content);
      if (problem) throw new Error(`The rules can't read the Conversation: ${problem}`);
      loaded = content;
      last = script;
    }
    return call(take, JSON.stringify({ at, state: { values, results, locked }, step }));
  };

  return {
    look: (script, at, state) => ask(script, at, state, { do: "look" }),
    take: ask,
  };
}
