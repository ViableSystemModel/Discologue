import { Context, Effect, Layer, Ref } from "effect";
import {
  type ConversationGraph,
  type GodotSignalEvent,
  type GraphDiagnostic,
  type KvPrimitive,
  type StateMutation,
  type StateVariableDef,
  StateTypeError,
  buildInitialStateFromSchema,
  buildStateSchemaMap,
  coerceValueForDef,
  createId,
  getAllowedMutationOps,
  isValueValidForDef,
  parseSignalPayload,
  validateConditionExpr,
} from "./schema";

/**
 * In-memory, schema-typed Key-Value state store modeled as an Effect Context.Service.
 * Validates writes and mutations against the active StateVariableDef registry.
 */
export interface StateStoreShape {
  readonly getSnapshot: Effect.Effect<Record<string, KvPrimitive>>;
  readonly syncSchema: (
    defs: ReadonlyArray<StateVariableDef>
  ) => Effect.Effect<Record<string, KvPrimitive>>;
  readonly set: (
    key: string,
    value: KvPrimitive
  ) => Effect.Effect<Record<string, KvPrimitive>, StateTypeError>;
  readonly remove: (key: string) => Effect.Effect<Record<string, KvPrimitive>>;
  readonly reset: (
    defs: ReadonlyArray<StateVariableDef>
  ) => Effect.Effect<Record<string, KvPrimitive>>;
  readonly applyMutations: (
    mutations: ReadonlyArray<StateMutation>
  ) => Effect.Effect<Record<string, KvPrimitive>, StateTypeError>;
}

export class StateStore extends Context.Service<StateStore, StateStoreShape>()(
  "discologue/StateStore"
) {}

export const makeStateStoreLayer = (initialSchema: ReadonlyArray<StateVariableDef>) =>
  Layer.effect(
    StateStore,
    Effect.gen(function* () {
      const schemaRef = yield* Ref.make<ReadonlyArray<StateVariableDef>>([...initialSchema]);
      const stateRef = yield* Ref.make<Record<string, KvPrimitive>>(
        buildInitialStateFromSchema(initialSchema)
      );

      const getSnapshot = Ref.get(stateRef);

      const syncSchema = (defs: ReadonlyArray<StateVariableDef>) =>
        Effect.gen(function* () {
          yield* Ref.set(schemaRef, [...defs]);
          return yield* Ref.updateAndGet(stateRef, (prev) => {
            const next: Record<string, KvPrimitive> = {};
            for (const def of defs) {
              if (!def.key.trim()) continue;
              if (def.key in prev && isValueValidForDef(prev[def.key], def)) {
                next[def.key] = prev[def.key];
              } else {
                next[def.key] = def.defaultValue;
              }
            }
            return next;
          });
        });

      const set = (key: string, value: KvPrimitive) =>
        Effect.gen(function* () {
          const clean = key.trim();
          const schemaMap = buildStateSchemaMap(yield* Ref.get(schemaRef));
          const def = schemaMap.get(clean);
          if (!def) {
            return yield* Effect.fail(
              new StateTypeError({
                key: clean,
                expected: "defined state variable",
                received: value,
                message: `State variable "${clean}" is not defined in stateSchema.`,
              })
            );
          }
          if (!isValueValidForDef(value, def)) {
            return yield* Effect.fail(
              new StateTypeError({
                key: clean,
                expected: def.type === "enum" ? `enum(${(def.enumValues ?? []).join("|")})` : def.type,
                received: value,
                message: `Value ${JSON.stringify(value)} is invalid for ${def.type} variable "${clean}".`,
              })
            );
          }
          return yield* Ref.updateAndGet(stateRef, (prev) => ({
            ...prev,
            [clean]: value,
          }));
        });

      const remove = (key: string) =>
        Ref.updateAndGet(stateRef, (prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });

      const reset = (defs: ReadonlyArray<StateVariableDef>) =>
        Effect.gen(function* () {
          yield* Ref.set(schemaRef, [...defs]);
          const fresh = buildInitialStateFromSchema(defs);
          yield* Ref.set(stateRef, fresh);
          return fresh;
        });

      const applyMutations = (mutations: ReadonlyArray<StateMutation>) =>
        Effect.gen(function* () {
          const schemaMap = buildStateSchemaMap(yield* Ref.get(schemaRef));
          const current = { ...(yield* Ref.get(stateRef)) };

          for (const mutation of mutations) {
            const key = mutation.key.trim();
            if (!key) continue;
            const def = schemaMap.get(key);
            if (!def) {
              return yield* Effect.fail(
                new StateTypeError({
                  key,
                  expected: "defined state variable",
                  received: mutation.value,
                  message: `Mutation targets undefined state variable "${key}".`,
                })
              );
            }

            const allowedOps = getAllowedMutationOps(def.type);
            if (!allowedOps.includes(mutation.op)) {
              return yield* Effect.fail(
                new StateTypeError({
                  key,
                  expected: allowedOps.join(" | "),
                  received: mutation.op,
                  message: `Operator "${mutation.op}" is invalid for ${def.type} variable "${key}".`,
                })
              );
            }

            if (mutation.op === "toggle") {
              current[key] = !Boolean(current[key]);
            } else if (mutation.op === "increment") {
              const prevNum = typeof current[key] === "number" ? (current[key] as number) : 0;
              const delta =
                typeof mutation.value === "number"
                  ? mutation.value
                  : Number(mutation.value) || 0;
              current[key] = prevNum + delta;
            } else {
              if (!isValueValidForDef(mutation.value, def)) {
                return yield* Effect.fail(
                  new StateTypeError({
                    key,
                    expected:
                      def.type === "enum"
                        ? `enum(${(def.enumValues ?? []).join("|")})`
                        : def.type,
                    received: mutation.value,
                    message: `Mutation value ${JSON.stringify(mutation.value)} does not match ${def.type} variable "${key}".`,
                  })
                );
              }
              current[key] = coerceValueForDef(mutation.value, def);
            }
          }

          yield* Ref.set(stateRef, current);
          return current;
        });

      return { getSnapshot, syncSchema, set, remove, reset, applyMutations };
    })
  );

/**
 * Godot-ready Signal Bus service.
 * Records emitted signals with parsed payloads and source metadata.
 */
export interface SignalBusShape {
  readonly emit: (input: {
    signalName: string;
    rawPayload: string;
    sourceNodeId: string;
    sourceOptionId: string;
    sourceOptionText: string;
  }) => Effect.Effect<GodotSignalEvent>;
  readonly getLog: Effect.Effect<ReadonlyArray<GodotSignalEvent>>;
  readonly clear: Effect.Effect<void>;
}

export class SignalBus extends Context.Service<SignalBus, SignalBusShape>()(
  "discologue/SignalBus"
) {}

export const SignalBusLive = Layer.effect(
  SignalBus,
  Effect.gen(function* () {
    const logRef = yield* Ref.make<ReadonlyArray<GodotSignalEvent>>([]);

    const emit: SignalBusShape["emit"] = (input) =>
      Effect.gen(function* () {
        const event: GodotSignalEvent = {
          id: createId("sig"),
          timestamp: new Date().toLocaleTimeString([], {
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
          signalName: input.signalName.trim() || "unnamed_signal",
          payload: parseSignalPayload(input.rawPayload),
          sourceNodeId: input.sourceNodeId,
          sourceOptionId: input.sourceOptionId,
          sourceOptionText: input.sourceOptionText,
        };
        yield* Ref.update(logRef, (prev) => [event, ...prev].slice(0, 80));
        return event;
      });

    const getLog = Ref.get(logRef);
    const clear = Ref.set(logRef, []);

    return { emit, getLog, clear };
  })
);

/**
 * Pure graph & state-type validator expressed as an Effect service.
 */
export interface GraphValidatorShape {
  readonly validate: (graph: ConversationGraph) => Effect.Effect<ReadonlyArray<GraphDiagnostic>>;
}

export class GraphValidator extends Context.Service<GraphValidator, GraphValidatorShape>()(
  "discologue/GraphValidator"
) {}

export const GraphValidatorLive = Layer.succeed(GraphValidator, {
  validate: (graph) =>
    Effect.sync(() => {
      const diagnostics: GraphDiagnostic[] = [];
      const nodeIds = new Set(graph.nodes.map((n) => n.id));
      const voiceIds = new Set(graph.voices.map((s) => s.id));
      const schemaMap = buildStateSchemaMap(graph.stateSchema);

      // Validate state schema definitions
      const seenKeys = new Set<string>();
      for (const def of graph.stateSchema) {
        if (!def.key.trim()) {
          diagnostics.push({
            id: `schema-empty-key`,
            severity: "warning",
            message: `State schema contains a variable with an empty key.`,
          });
          continue;
        }
        if (seenKeys.has(def.key)) {
          diagnostics.push({
            id: `schema-dup-${def.key}`,
            severity: "error",
            message: `Duplicate state variable key "${def.key}".`,
          });
        }
        seenKeys.add(def.key);

        if (def.type === "enum" && (!def.enumValues || def.enumValues.length === 0)) {
          diagnostics.push({
            id: `schema-enum-empty-${def.key}`,
            severity: "error",
            message: `Enum variable "${def.key}" has no allowed values.`,
          });
        }

        if (!isValueValidForDef(def.defaultValue, def)) {
          diagnostics.push({
            id: `schema-default-${def.key}`,
            severity: "error",
            message: `Default value ${JSON.stringify(def.defaultValue)} does not match ${def.type} variable "${def.key}".`,
          });
        }

        if (def.scope === "character" && (!def.voiceId || !voiceIds.has(def.voiceId))) {
          diagnostics.push({
            id: `schema-voice-${def.key}`,
            severity: "error",
            message: `Character-scoped variable "${def.key}" must reference an existing voice.`,
          });
        }
      }

      if (!nodeIds.has(graph.startNodeId)) {
        diagnostics.push({
          id: "missing-start",
          severity: "error",
          message: `Entry Point passage "${graph.startNodeId}" does not exist.`,
        });
      }

      // Reachability BFS from start node
      const reachable = new Set<string>();
      const queue: string[] = [];
      if (nodeIds.has(graph.startNodeId)) {
        reachable.add(graph.startNodeId);
        queue.push(graph.startNodeId);
      }

      const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
      while (queue.length > 0) {
        const currentId = queue.shift()!;
        const node = nodeMap.get(currentId);
        if (!node) continue;
        for (const opt of node.options) {
          if (opt.targetId && nodeIds.has(opt.targetId) && !reachable.has(opt.targetId)) {
            reachable.add(opt.targetId);
            queue.push(opt.targetId);
          }
        }
      }

      for (const node of graph.nodes) {
        if (!voiceIds.has(node.voiceId)) {
          diagnostics.push({
            id: `voice-${node.id}`,
            severity: "warning",
            nodeId: node.id,
            message: `Passage "${node.title}" references missing voice "${node.voiceId}".`,
          });
        }

        if (!reachable.has(node.id) && graph.nodes.length > 1) {
          diagnostics.push({
            id: `unreachable-${node.id}`,
            severity: "info",
            nodeId: node.id,
            message: `"${node.title}" is unreachable from the start passage.`,
          });
        }

        for (const opt of node.options) {
          if (opt.targetId !== null && !nodeIds.has(opt.targetId)) {
            diagnostics.push({
              id: `dangling-${node.id}-${opt.id}`,
              severity: "error",
              nodeId: node.id,
              optionId: opt.id,
              message: `Option "${opt.text.slice(0, 28)}" links to missing passage "${opt.targetId}".`,
            });
          }

          if (opt.condition) {
            const condErrors = validateConditionExpr(opt.condition, schemaMap);
            condErrors.forEach((msg, idx) => {
              diagnostics.push({
                id: `cond-${opt.id}-${idx}`,
                severity: "error",
                nodeId: node.id,
                optionId: opt.id,
                message: `In "${node.title}": ${msg}`,
              });
            });
          }

          for (const mutation of opt.mutations) {
            if (!mutation.key.trim()) {
              diagnostics.push({
                id: `empty-kv-${opt.id}-${mutation.id}`,
                severity: "warning",
                nodeId: node.id,
                optionId: opt.id,
                message: `Option in "${node.title}" has a state mutation with an empty key.`,
              });
              continue;
            }
            const def = schemaMap.get(mutation.key);
            if (!def) {
              diagnostics.push({
                id: `undef-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                nodeId: node.id,
                optionId: opt.id,
                message: `Mutation in "${node.title}" references undefined state variable "${mutation.key}".`,
              });
              continue;
            }
            const allowedOps = getAllowedMutationOps(def.type);
            if (!allowedOps.includes(mutation.op)) {
              diagnostics.push({
                id: `badop-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                nodeId: node.id,
                optionId: opt.id,
                message: `Operator "${mutation.op}" is invalid for ${def.type} variable "${def.key}".`,
              });
            }
            if (mutation.op === "set" && !isValueValidForDef(mutation.value, def)) {
              diagnostics.push({
                id: `badval-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                nodeId: node.id,
                optionId: opt.id,
                message: `Value ${JSON.stringify(mutation.value)} does not match ${def.type} variable "${def.key}".`,
              });
            }
          }

          for (const sig of opt.signals) {
            if (!sig.name.trim()) {
              diagnostics.push({
                id: `empty-sig-${opt.id}-${sig.id}`,
                severity: "warning",
                nodeId: node.id,
                optionId: opt.id,
                message: `Option in "${node.title}" emits a Signal Hook with an empty name.`,
              });
            }
          }
        }
      }

      return diagnostics;
    }),
});
