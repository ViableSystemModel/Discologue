import { Effect, Layer, Schema } from "effect";
import { startRuntime } from "../errors/errors";
import { Playtest } from "../playtest/playtest";
import { type ConversationGraph, type GraphDiagnostic, ConversationGraphSchema, conversationForExport } from "./schema";
import { GraphValidator } from "./validator";

/** Runs the Effect services of the editor for the page, which isn't written with Effect. */
export function createEditorRuntime() {
  const runtime = startRuntime(Layer.merge(Playtest.layer, GraphValidator.layer));

  /** Straight away, so that the next step always builds on this one. */
  const play = <A>(step: (playtest: Playtest["Service"]) => Effect.Effect<A>): A =>
    runtime.runSync(Playtest.use(step));

  return {
    /** Takes a step in the playtest. */
    play,
    /** Takes one that may be refused. */
    tryPlay: <A, E>(step: (playtest: Playtest["Service"]) => Effect.Effect<A, E>) =>
      play((playtest) => Effect.result(step(playtest))),

    validateGraph: (graph: ConversationGraph): ReadonlyArray<GraphDiagnostic> =>
      runtime.runSync(GraphValidator.use((validator) => validator.validate(graph))),

    encodeGraphJson: (graph: ConversationGraph): Promise<string> =>
      runtime.runPromise(
        Schema.encodeUnknownEffect(ConversationGraphSchema)(conversationForExport(graph)).pipe(
          Effect.map((encoded) => JSON.stringify(encoded, null, 2))
        )
      ),

    dispose: () => runtime.dispose(),
  };
}
