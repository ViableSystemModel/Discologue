import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import {
  type ConditionEvalResult,
  type ConditionExpr,
  type ConversationGraph,
  ConversationGraphSchema,
  type GodotSignalEvent,
  type GraphDiagnostic,
  type KvPrimitive,
  type ResponseOption,
  type StateVariableDef,
  buildStateSchemaMap,
  evaluateCondition,
} from "./schema";
import {
  GraphValidator,
  GraphValidatorLive,
  SignalBus,
  SignalBusLive,
  StateStore,
  makeStateStoreLayer,
} from "./services";

export interface OptionExecutionResult {
  readonly nextState: Record<string, KvPrimitive>;
  readonly emittedSignals: ReadonlyArray<GodotSignalEvent>;
  readonly nextLog: ReadonlyArray<GodotSignalEvent>;
  readonly nextNodeId: string | null;
}

/**
 * Dedicated Effect 4 ManagedRuntime combining the schema-typed KV StateStore,
 * Godot SignalBus, and GraphValidator layers for an editing/playtest session.
 */
export function createDialogueRuntime(initialSchema: ReadonlyArray<StateVariableDef>) {
  const AppLayer = Layer.mergeAll(
    makeStateStoreLayer(initialSchema),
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
            signalName: sig.name,
            rawPayload: sig.payload,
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

  const syncSchema = (defs: ReadonlyArray<StateVariableDef>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        return yield* store.syncSchema(defs);
      })
    );

  const setKv = (key: string, value: KvPrimitive) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        return yield* store.set(key, value);
      })
    );

  const removeKv = (key: string) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        return yield* store.remove(key);
      })
    );

  const resetSession = (defs: ReadonlyArray<StateVariableDef>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* StateStore;
        const bus = yield* SignalBus;
        const state = yield* store.reset(defs);
        yield* bus.clear;
        return { state, log: [] as ReadonlyArray<GodotSignalEvent> };
      })
    );

  const clearSignals = () =>
    runtime.runPromise(
      Effect.gen(function* () {
        const bus = yield* SignalBus;
        yield* bus.clear;
      })
    );

  const evaluateOptionCondition = (
    condition: ConditionExpr | undefined,
    state: Record<string, KvPrimitive>,
    defs: ReadonlyArray<StateVariableDef>
  ): ConditionEvalResult =>
    evaluateCondition(condition, state, buildStateSchemaMap(defs));

  const validateGraph = (graph: ConversationGraph): ReadonlyArray<GraphDiagnostic> =>
    runtime.runSync(
      Effect.gen(function* () {
        const validator = yield* GraphValidator;
        return yield* validator.validate(graph);
      })
    );

  const encodeGraphJson = (graph: ConversationGraph): Promise<string> =>
    runtime.runPromise(
      Schema.encodeUnknownEffect(ConversationGraphSchema)(graph).pipe(
        Effect.map((encoded) => JSON.stringify(encoded, null, 2))
      )
    );

  return {
    executeOption,
    syncSchema,
    setKv,
    removeKv,
    resetSession,
    clearSignals,
    evaluateOptionCondition,
    validateGraph,
    encodeGraphJson,
    dispose: () => runtime.dispose(),
  };
}
