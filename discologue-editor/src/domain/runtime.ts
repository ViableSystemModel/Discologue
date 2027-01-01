import { Effect, Layer, Schema } from "effect";
import { startRuntime } from "../errors/errors";
import { Module } from "../playtest/module";
import { Playtest } from "../playtest/playtest";
import { conversationForExport } from "./export";
import { type ConversationGraph, type GraphDiagnostic, ExportedConversationSchema } from "./schema";
import { GraphValidator } from "./validator";

export type OpenPlaytest = Awaited<ReturnType<ReturnType<typeof createEditorRuntime>["openPlaytest"]>>;

/** Runs the Effect services of the editor for the page, which isn't written with Effect. */
export function createEditorRuntime() {
  const runtime = startRuntime(GraphValidator.layer);

  return {
    /**
     * Begins a playtest. That loads the rules, so it's only done once someone uses it. Rejects when they
     * can't be loaded, which is then reported already.
     */
    async openPlaytest() {
      const playtest = await runtime.runPromise(Effect.provide(Playtest, Playtest.layer.pipe(Layer.provide(Module.layer))));
      /** Straight away, so that the next step always builds on this one. */
      const play = <A>(step: (playtest: Playtest["Service"]) => Effect.Effect<A>): A => runtime.runSync(step(playtest));
      return {
        look: playtest.look,
        /** Takes a step. */
        play,
        /** Takes one that may be refused. */
        tryPlay: <A, E>(step: (playtest: Playtest["Service"]) => Effect.Effect<A, E>) =>
          play((playtest) => Effect.result(step(playtest))),
      };
    },

    validateGraph: (graph: ConversationGraph): ReadonlyArray<GraphDiagnostic> =>
      runtime.runSync(GraphValidator.use((validator) => validator.validate(graph))),

    encodeGraphJson: (graph: ConversationGraph): Promise<string> =>
      runtime.runPromise(
        Schema.encodeUnknownEffect(ExportedConversationSchema)(conversationForExport(graph)).pipe(
          Effect.map((encoded) => JSON.stringify(encoded, null, 2))
        )
      ),

    dispose: () => runtime.dispose(),
  };
}
