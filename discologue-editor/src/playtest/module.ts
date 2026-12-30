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
export type Obstacle = "condition" | "unfinished" | "failed" | "locked";

export type Seen = {
  /** Where that leads: until a Skill Check needs a result, or the Passage arrives. */
  at: Place;
  standing: Standing;
  passageId: string | null;
  /** In the order of the Passage's Response Options. */
  choices: ReadonlyArray<{ hidden: boolean; obstacle: Obstacle | null; verdict: Verdict | null }>;
  asked: { checkId: string; passageId: string; optionId: string | null } | null;
  values: State["values"];
};

export type Took =
  | { at: Place; state: State; emitted: ReadonlyArray<{ name: string; payload: Record<string, StateValue> }> }
  | { refused: "unavailable" | "absent" | "waiting" | "unasked" | "value" };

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

function connect({ memory, room, load, take, reply }: Exports): Module["Service"] {
  const call = (work: Exports["load"], content: unknown) => {
    const json = new TextEncoder().encode(JSON.stringify(content));
    const at = room(json.length);
    new Uint8Array(memory.buffer).set(json, at);
    const length = work(at, json.length);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, reply(), length)));
  };

  let loaded: Script | undefined;
  const ask = (script: Script, at: Place, { values, results, locked }: State, step: Step | { do: "look" }) => {
    if (script !== loaded) {
      const { startNodeId, stateVariables, voices, nodes } = script;
      const problem: string | null = call(load, { startNodeId, stateVariables, voices, nodes });
      if (problem) throw new Error(`The rules can't read the Conversation: ${problem}`);
      loaded = script;
    }
    return call(take, { at, state: { values, results, locked }, step });
  };

  return {
    look: (script, at, state) => ask(script, at, state, { do: "look" }),
    take: ask,
  };
}
