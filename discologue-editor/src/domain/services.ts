import { Context, Effect, Layer, Ref } from "effect";
import {
  type ConversationGraph,
  type GodotSignalEvent,
  type GraphDiagnostic,
  type Signal,
  type StateMutation,
  type StateValue,
  type StateVariable,
  StateTypeError,
  buildInitialState,
  buildVariableMap,
  createId,
  getAllowedMutationOps,
  isValueValid,
  signalPayload,
  usable,
  validateCondition,
} from "./schema";

/** Current values, by State Variable id. Deleted State Variables have none. */
export type StateValues = Record<string, StateValue>;

/**
 * Holds the values of State Variables during a playtest, as the game would during a playthrough.
 * Only accepts values that a State Variable can have.
 */
export interface StateStoreShape {
  /** Follows changes to the State Variables themselves, keeping every value that still fits. */
  readonly syncVariables: (variables: ReadonlyArray<StateVariable>) => Effect.Effect<StateValues>;
  readonly set: (variableId: string, value: StateValue) => Effect.Effect<StateValues, StateTypeError>;
  /** A new playthrough. */
  readonly reset: (variables: ReadonlyArray<StateVariable>) => Effect.Effect<StateValues>;
  /** The Conversation starting again in the same playthrough. */
  readonly revisit: Effect.Effect<StateValues>;
  readonly applyMutations: (
    mutations: ReadonlyArray<StateMutation>
  ) => Effect.Effect<StateValues, StateTypeError>;
}

export class StateStore extends Context.Service<StateStore, StateStoreShape>()(
  "discologue/StateStore"
) {}

export const makeStateStoreLayer = (initialVariables: ReadonlyArray<StateVariable>) =>
  Layer.effect(
    StateStore,
    Effect.gen(function* () {
      const variablesRef = yield* Ref.make(usable(initialVariables));
      const stateRef = yield* Ref.make<StateValues>(buildInitialState(initialVariables));

      const syncVariables = Effect.fnUntraced(function* (variables: ReadonlyArray<StateVariable>) {
        const live = usable(variables);
        yield* Ref.set(variablesRef, live);
        return yield* Ref.updateAndGet(stateRef, (prev) =>
          Object.fromEntries(live.map((variable) => {
            const value = prev[variable.id];
            const fits = value !== undefined && isValueValid(value, variable);
            return [variable.id, fits ? value : variable.defaultValue];
          }))
        );
      });

      const reset = Effect.fnUntraced(function* (variables: ReadonlyArray<StateVariable>) {
        yield* Ref.set(variablesRef, usable(variables));
        return yield* Ref.updateAndGet(stateRef, () => buildInitialState(variables));
      });

      const revisit = Effect.gen(function* () {
        const resetting = (yield* Ref.get(variablesRef)).filter((variable) => variable.autoReset);
        return yield* Ref.updateAndGet(stateRef, (prev) => ({ ...prev, ...buildInitialState(resetting) }));
      });

      const requireFit = (variable: StateVariable, value: StateValue) =>
        isValueValid(value, variable)
          ? Effect.succeed(value)
          : Effect.fail(
              new StateTypeError({
                variableId: variable.id,
                expected: variable.type === "enum" ? `enum(${(variable.enumValues ?? []).join("|")})` : variable.type,
                received: value,
                message: `Value ${JSON.stringify(value)} is invalid for ${variable.type} variable "${variable.name}".`,
              })
            );

      const set = Effect.fnUntraced(function* (variableId: string, value: StateValue) {
        const variable = (yield* Ref.get(variablesRef)).find((each) => each.id === variableId);
        if (!variable) {
          return yield* new StateTypeError({
            variableId,
            expected: "an existing State Variable",
            received: value,
            message: "This State Variable doesn't exist.",
          });
        }
        yield* requireFit(variable, value);
        return yield* Ref.updateAndGet(stateRef, (prev) => ({ ...prev, [variableId]: value }));
      });

      const applyMutations = Effect.fnUntraced(function* (mutations: ReadonlyArray<StateMutation>) {
        const variables = new Map((yield* Ref.get(variablesRef)).map((variable) => [variable.id, variable]));
        const next = { ...(yield* Ref.get(stateRef)) };

        for (const mutation of mutations) {
          // Unfinished, or its State Variable was deleted. There's nothing to change, and the
          // validator points it out.
          const variable = mutation.variableId === null ? undefined : variables.get(mutation.variableId);
          if (!variable) continue;

          const allowedOps = getAllowedMutationOps(variable.type);
          if (!allowedOps.includes(mutation.op)) {
            return yield* new StateTypeError({
              variableId: variable.id,
              expected: allowedOps.join(" | "),
              received: mutation.op,
              message: `Operator "${mutation.op}" is invalid for ${variable.type} variable "${variable.name}".`,
            });
          }
          switch (mutation.op) {
            case "toggle":
              next[variable.id] = !next[variable.id];
              break;
            case "increment":
              next[variable.id] = Number(next[variable.id]) + (Number(mutation.value) || 0);
              break;
            case "set":
              next[variable.id] = yield* requireFit(variable, mutation.value);
          }
        }

        yield* Ref.set(stateRef, next);
        return next;
      });

      return { syncVariables, set, reset, revisit, applyMutations };
    })
  );

/**
 * Godot-ready Signal Bus service.
 * Records emitted Signals and where they came from.
 */
export interface SignalBusShape {
  readonly emit: (input: {
    signal: Signal;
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
          signalName: input.signal.name.trim() || "unnamed_signal",
          payload: signalPayload(input.signal),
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
      const deletedPassages = new Map(graph.deletedPassages.map((passage) => [passage.id, passage]));
      const voices = new Map(graph.voices.map((voice) => [voice.id, voice]));
      const variables = buildVariableMap(graph);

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
        const voice = node.voiceId === null ? undefined : voices.get(node.voiceId);
        if (!voice || voice.deleted) {
          diagnostics.push({
            id: `voice-${node.id}`,
            severity: "warning",
            nodeId: node.id,
            message: voice
              ? `Passage "${node.title}" uses the deleted Voice "${voice.name}".`
              : node.voiceId === null
                ? `Passage "${node.title}" has no Voice.`
                : `Passage "${node.title}" uses a Voice that doesn't exist.`,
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
              message: `Option "${opt.text.slice(0, 28)}" in "${node.title}" leads to ${
                deletedPassages.has(opt.targetId)
                  ? `the deleted Passage "${deletedPassages.get(opt.targetId)!.title}"`
                  : "a Passage that doesn't exist"
              }.`,
            });
          }

          if (opt.condition) {
            const condErrors = validateCondition(opt.condition, variables);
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
            const at = { nodeId: node.id, optionId: opt.id };
            if (mutation.variableId === null) {
              diagnostics.push({
                ...at,
                id: `empty-kv-${opt.id}-${mutation.id}`,
                severity: "warning",
                message: `Option in "${node.title}" has a State Mutation without a State Variable.`,
              });
              continue;
            }
            const variable = variables.get(mutation.variableId);
            if (!variable || variable.deleted) {
              diagnostics.push({
                ...at,
                id: `undef-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                message: variable
                  ? `State Mutation in "${node.title}" uses the deleted State Variable "${variable.label}".`
                  : `State Mutation in "${node.title}" uses a State Variable that doesn't exist.`,
              });
              continue;
            }
            if (!getAllowedMutationOps(variable.type).includes(mutation.op)) {
              diagnostics.push({
                ...at,
                id: `badop-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                message: `Operator "${mutation.op}" is invalid for ${variable.type} variable "${variable.label}".`,
              });
            } else if (mutation.op === "set" && !isValueValid(mutation.value, variable)) {
              diagnostics.push({
                ...at,
                id: `badval-kv-${opt.id}-${mutation.id}`,
                severity: "error",
                message: `Value ${JSON.stringify(mutation.value)} does not match ${variable.type} variable "${variable.label}".`,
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
            const names = sig.fields.map((field) => field.name.trim());
            if (names.includes("") || new Set(names).size < names.length) {
              diagnostics.push({
                id: `field-sig-${opt.id}-${sig.id}`,
                severity: "warning",
                nodeId: node.id,
                optionId: opt.id,
                message: `Each field of the Signal "${sig.name}" in "${node.title}" needs a name of its own.`,
              });
            }
          }
        }
      }

      return diagnostics;
    }),
});
