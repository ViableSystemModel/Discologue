import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import {
  type ConversationGraph,
  ConversationGraphSchema,
  type GodotSignalEvent,
  type GraphDiagnostic,
  type ResponseOption,
  type StateValue,
  type StateVariable,
  conversationForExport,
} from "./schema";
import {
  GraphValidator,
  GraphValidatorLive,
  SignalBus,
  SignalBusLive,
  StateStore,
  type StateValues,
  makeStateStoreLayer,
} from "./services";

export interface OptionExecutionResult {
  readonly nextState: StateValues;
  readonly emittedSignals: ReadonlyArray<GodotSignalEvent>;
  readonly nextLog: ReadonlyArray<GodotSignalEvent>;
  readonly nextNodeId: string | null;
}

/**
 * Dedicated Effect 4 ManagedRuntime combining the schema-typed KV StateStore,
 * Godot SignalBus, and GraphValidator layers for an editing/playtest session.
 */
export function createDialogueRuntime(initialVariables: ReadonlyArray<StateVariable>) {
  const AppLayer = Layer.mergeAll(
    makeStateStoreLayer(initialVariables),
    SignalBusLive,
    GraphValidatorLive
  );

  const runtime = ManagedRuntime.make(AppLayer);

  const executeOption = (sourceNodeId: string, option: ResponseOption) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        const bus = yield* SignalBus;

        const nextState = yield* store.applyMutations(option.mutations);

        const emittedSignals: GodotSignalEvent[] = [];
        for (const sig of option.signals) {
          if (!sig.name.trim()) continue;
          const event = yield* bus.emit({
            signal: sig,
            sourceNodeId,
            sourceOptionId: option.id,
            sourceOptionText: option.text,
          });
          emittedSignals.push(event);
        }

        const nextLog = yield* bus.getLog;

        return {
          nextState,
          emittedSignals,
          nextLog,
          nextNodeId: option.targetId,
        } satisfies OptionExecutionResult;
      })
    );

  const syncVariables = (variables: ReadonlyArray<StateVariable>) =>
    runtime.runPromise(StateStore.use((store) => store.syncVariables(variables)));

  const setValue = (variableId: string, value: StateValue) =>
    runtime.runPromise(StateStore.use((store) => store.set(variableId, value)));

  /** Starts a new playthrough. */
  const resetSession = (variables: ReadonlyArray<StateVariable>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        const bus = yield* SignalBus;
        const state = yield* store.reset(variables);
        yield* bus.clear;
        return { state, log: [] as ReadonlyArray<GodotSignalEvent> };
      })
    );

  /** Starts the Conversation again in the same playthrough. */
  const revisit = () => runtime.runPromise(StateStore.use((store) => store.revisit));

  const clearSignals = () =>
    runtime.runPromise(
      Effect.gen(function* () {
        const bus = yield* SignalBus;
        yield* bus.clear;
      })
    );

  const validateGraph = (graph: ConversationGraph): ReadonlyArray<GraphDiagnostic> =>
    runtime.runSync(
      Effect.gen(function* () {
        const validator = yield* GraphValidator;
        return yield* validator.validate(graph);
      })
    );

  const encodeGraphJson = (graph: ConversationGraph): Promise<string> =>
    runtime.runPromise(
      Schema.encodeUnknownEffect(ConversationGraphSchema)(conversationForExport(graph)).pipe(
        Effect.map((encoded) => JSON.stringify(encoded, null, 2))
      )
    );

  return {
    executeOption,
    syncVariables,
    setValue,
    resetSession,
    revisit,
    clearSignals,
    validateGraph,
    encodeGraphJson,
    dispose: () => runtime.dispose(),
  };
}
