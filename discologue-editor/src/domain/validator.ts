import { Context, Effect, Layer } from "effect";
import {
  type ConversationGraph,
  type GraphDiagnostic,
  buildVariableMap,
  effectsOf,
  getAllowedMutationOps,
  isValueValid,
  skillOf,
  targetsOf,
  validateCondition,
} from "./schema";

/** Finds what someone should fix in a Conversation. */
export class GraphValidator extends Context.Service<GraphValidator, {
  validate(graph: ConversationGraph): Effect.Effect<ReadonlyArray<GraphDiagnostic>>;
}>()("discologue/domain/GraphValidator") {
  static readonly layer = Layer.sync(GraphValidator, () => GraphValidator.of({
    validate: (graph) => Effect.sync(() => findProblems(graph)),
  }));
}

function findProblems(graph: ConversationGraph): ReadonlyArray<GraphDiagnostic> {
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
    for (const targetId of node.options.flatMap(targetsOf)) {
      if (nodeIds.has(targetId) && !reachable.has(targetId)) {
        reachable.add(targetId);
        queue.push(targetId);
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
      const { check } = opt;
      const links = [
        { targetId: opt.targetId, which: "" },
        ...(check ? [{ targetId: check.failureTargetId, which: "-failure" }] : []),
      ];
      for (const { targetId, which } of links) {
        if (targetId === null || nodeIds.has(targetId)) continue;
        const from = check
          ? `${which ? "Failing" : "Passing"} the Skill Check "${check.name}"`
          : `Option "${opt.text.slice(0, 28)}"`;
        diagnostics.push({
          id: `dangling-${node.id}-${opt.id}${which}`,
          severity: "error",
          nodeId: node.id,
          optionId: opt.id,
          message: `${from} in "${node.title}" leads to ${
            deletedPassages.has(targetId)
              ? `the deleted Passage "${deletedPassages.get(targetId)!.title}"`
              : "a Passage that doesn't exist"
          }.`,
        });
      }

      if (check && !skillOf(check, graph.voices)) {
        const skill = check.skillId === null ? undefined : voices.get(check.skillId);
        diagnostics.push({
          id: `skill-${opt.id}`,
          severity: "error",
          nodeId: node.id,
          optionId: opt.id,
          message: `Skill Check "${check.name}" in "${node.title}" ${
            skill
              ? `uses the deleted Voice "${skill.name}"`
              : check.skillId === null
                ? "has no skill yet"
                : "uses a Voice that doesn't exist"
          }, so its option is unavailable.`,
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

      for (const mutation of effectsOf(opt).flatMap(({ mutations }) => mutations)) {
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
        } else if (mutation.op !== "toggle" && !isValueValid(mutation.value, variable)) {
          diagnostics.push({
            ...at,
            id: `badval-kv-${opt.id}-${mutation.id}`,
            severity: "error",
            message: `Value ${JSON.stringify(mutation.value)} does not match ${variable.type} variable "${variable.label}".`,
          });
        }
      }

      for (const sig of effectsOf(opt).flatMap(({ signals }) => signals)) {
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
}
