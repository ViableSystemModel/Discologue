import { Context, Effect, Layer } from "effect";
import {
  type ConditionExpr,
  type ConversationGraph,
  type GraphDiagnostic,
  type PassageNode,
  type ResponseOption,
  DAMAGED_TEXT_HINT,
  START_ID,
  beginningsOf,
  buildReferences,
  effectsOf,
  getAllowedMutationOps,
  goesOn,
  isValueValid,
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
  const known = buildReferences(graph);

  if (!nodeIds.has(graph.startNodeId)) {
    diagnostics.push({
      id: "missing-start",
      severity: "error",
      message: `Entry Point passage "${graph.startNodeId}" does not exist.`,
    });
  }

  const checkCondition = (condition: ConditionExpr, key: string, at: Pick<GraphDiagnostic, "nodeId" | "optionId">, where: string) => {
    validateCondition(condition, known).forEach(({ message, variableId }, idx) => {
      diagnostics.push({
        ...at,
        id: `cond-${key}-${idx}`,
        severity: "error",
        about: variableId === undefined ? undefined : { of: "stateVariable", id: variableId },
        message: `${where}: ${message}`,
      });
    });
  };

  for (const [index, { id, condition, targetId }] of (graph.openings ?? []).entries()) {
    const at = { nodeId: START_ID, optionId: id };
    const which = `Opening ${index + 1}`;
    if (condition) checkCondition(condition, `opening-${id}`, at, `In ${which}`);
    else {
      diagnostics.push({
        ...at, id: `opening-condition-${id}`, severity: "warning", message: `${which} has no Condition, so the Conversation never begins with it.`,
      });
    }
    if (targetId === null) {
      diagnostics.push({
        ...at, id: `opening-target-${id}`, severity: "warning", message: `${which} leads nowhere, so the Conversation never begins with it.`,
      });
    } else if (!nodeIds.has(targetId)) {
      const deleted = deletedPassages.get(targetId);
      diagnostics.push({
        ...at,
        id: `dangling-opening-${id}`,
        severity: "error",
        message: `${which} leads to ${deleted ? `the deleted Passage "${deleted.title}"` : "a Passage that doesn't exist"}.`,
      });
    }
  }

  // Reachability BFS from wherever it can begin
  const reachable = new Set<string>();
  const queue: string[] = [];
  for (const id of beginningsOf(graph)) {
    if (!nodeIds.has(id) || reachable.has(id)) continue;
    reachable.add(id);
    queue.push(id);
  }

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const node = nodeMap.get(currentId);
    if (!node) continue;
    for (const targetId of targetsOf(node)) {
      if (nodeIds.has(targetId) && !reachable.has(targetId)) {
        reachable.add(targetId);
        queue.push(targetId);
      }
    }
  }

  for (const loop of failureLoops(nodeMap)) {
    const [first] = loop;
    const titles = loop.map(({ title }) => `"${title}"`);
    diagnostics.push({
      id: `loop-${first.id}`,
      severity: "warning",
      nodeId: first.id,
      message: loop.length === 1
        ? `Failing the Check "${first.check!.name}" leads back to ${titles[0]}, which ends the Conversation.`
        : `Failing the Checks of ${titles.slice(0, -1).join(", ")} and ${titles.at(-1)} leads round in a loop. When all of them fail, the Conversation ends.`,
    });
  }

  for (const node of graph.nodes) {
    const voice = node.voiceId === null ? undefined : voices.get(node.voiceId);
    if (!voice || voice.deleted) {
      diagnostics.push({
        id: `voice-${node.id}`,
        severity: "warning",
        nodeId: node.id,
        about: voice && { of: "voice", id: voice.id },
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
        message: `"${node.title}" is unreachable from the start.`,
      });
    }

    for (const [index, { id, condition }] of (node.alternates ?? []).entries()) {
      const at = { nodeId: node.id };
      if (graph.damagedTexts.some((damaged) => damaged.of === "alternate" && damaged.id === id)) {
        diagnostics.push({
          ...at,
          id: `damaged-alternate-${id}`,
          severity: "error",
          message: `Part of the text of Alternate ${index + 1} of "${node.title}" ${DAMAGED_TEXT_HINT}`,
        });
      }
      if (condition) checkCondition(condition, `alternate-${id}`, at, `In Alternate ${index + 1} of "${node.title}"`);
      else {
        diagnostics.push({
          ...at,
          id: `alternate-condition-${id}`,
          severity: "warning",
          message: `Alternate ${index + 1} of "${node.title}" has no Condition, so players never see it.`,
        });
      }
    }

    const own: Partial<ResponseOption> & Pick<PassageNode, "check"> = { check: node.check };
    for (const opt of [own, ...node.options]) {
      const { check } = opt;
      const isOwn = opt === own;
      const at = { nodeId: node.id, optionId: opt.id };
      /** What the ids of its problems begin with. */
      const key = opt.id ?? node.id;
      const what = isOwn ? "Check" : "Option";
      if (graph.damagedTexts.some(({ of, id }) => id === key && of === (isOwn ? "passage" : "option"))) {
        diagnostics.push({
          ...at,
          id: `damaged-${key}`,
          severity: "error",
          message: `Part of the text of ${isOwn ? "" : "a Response Option in "}"${node.title}" ${DAMAGED_TEXT_HINT}`,
        });
      }
      const leadsOnFailure = check && (isOwn || !check.passive);
      const links = [
        isOwn
          ? { targetId: goesOn(node) ? node.targetId : undefined, from: "Going on", which: "-next" }
          : { targetId: opt.targetId, from: leadsOnFailure ? `Passing the Check "${check.name}"` : `Option "${opt.text?.slice(0, 28)}"`, which: "" },
        ...(leadsOnFailure ? [{ targetId: check.failureTargetId, from: `Failing the Check "${check.name}"`, which: "-failure" }] : []),
        ...(isOwn && check?.successTargetId != null ? [{ targetId: check.successTargetId, from: `Passing the Check "${check.name}"`, which: "-success" }] : []),
      ];
      for (const { targetId, from, which } of links) {
        if (targetId == null || nodeIds.has(targetId)) continue;
        diagnostics.push({
          ...at,
          id: `dangling-${node.id}-${key}${which}`,
          severity: "error",
          message: `${from} ${which === "-next" ? "from" : "in"} "${node.title}" leads to ${
            deletedPassages.has(targetId)
              ? `the deleted Passage "${deletedPassages.get(targetId)!.title}"`
              : "a Passage that doesn't exist"
          }.`,
        });
      }

      if (check && isOwn && check.successTargetId != null && node.options.length > 0) {
        diagnostics.push({
          ...at,
          id: `success-options-${node.id}`,
          severity: "warning",
          message: `Passing the Check "${check.name}" of "${node.title}" leads on, so its ${node.options.length} Response Option${
            node.options.length === 1 ? "" : "s"
          } can never be chosen.`,
        });
      }

      if (check && isOwn && check.failureTargetId === undefined) {
        diagnostics.push({
          ...at,
          id: `failure-${node.id}`,
          severity: "warning",
          message: `Nobody has chosen where failing the Check "${check.name}" of "${node.title}" leads. Until then, it ends the Conversation.`,
        });
      }

      const checkVoice = check?.voiceId ? voices.get(check.voiceId) : undefined;
      if (check?.voiceId && (!checkVoice || checkVoice.deleted)) {
        diagnostics.push({
          ...at,
          id: `check-voice-${key}`,
          severity: "warning",
          about: { of: "voice", id: check.voiceId },
          message: `Check "${check.name}" in "${node.title}" uses ${checkVoice ? `the deleted Voice "${checkVoice.name}"` : "a Voice that doesn't exist"}.`,
        });
      }

      if (check?.passive && check.onceOnly) {
        diagnostics.push({
          ...at,
          id: `once-${key}`,
          severity: "warning",
          message: `Check "${check.name}" in "${node.title}" is Passive and Once Only, so players may use up its only attempt without knowing. After that, ${
            isOwn ? "they never see that Passage again" : "its option is unavailable from the next visit on"
          }, even if it succeeded.`,
        });
      }

      if (opt.condition) checkCondition(opt.condition, key, at, `In "${node.title}"`);

      for (const mutation of effectsOf(opt).flatMap(({ mutations }) => mutations)) {
        if ("checkId" in mutation) {
          const target = known.checks.get(mutation.checkId);
          if (target && !target.deleted) continue;
          diagnostics.push({
            ...at,
            id: `undef-check-${key}-${mutation.id}`,
            severity: "error",
            message: target
              ? `State Mutation in "${node.title}" uses the deleted Check "${target.name}".`
              : `State Mutation in "${node.title}" uses a Check that doesn't exist.`,
          });
          continue;
        }
        if (mutation.variableId === null) {
          diagnostics.push({
            ...at,
            id: `empty-kv-${key}-${mutation.id}`,
            severity: "warning",
            message: `${what} in "${node.title}" has a State Mutation without a State Variable.`,
          });
          continue;
        }
        const variable = known.variables.get(mutation.variableId);
        const about = { of: "stateVariable", id: mutation.variableId } as const;
        if (!variable || variable.deleted) {
          diagnostics.push({
            ...at,
            id: `undef-kv-${key}-${mutation.id}`,
            severity: "error",
            about,
            message: variable
              ? `State Mutation in "${node.title}" uses the deleted State Variable "${variable.label}".`
              : `State Mutation in "${node.title}" uses a State Variable that doesn't exist.`,
          });
          continue;
        }
        if (!getAllowedMutationOps(variable.type).includes(mutation.op)) {
          diagnostics.push({
            ...at,
            id: `badop-kv-${key}-${mutation.id}`,
            severity: "error",
            about,
            message: `Operator "${mutation.op}" is invalid for ${variable.type} variable "${variable.label}".`,
          });
        } else if (mutation.op !== "toggle" && !isValueValid(mutation.value, variable)) {
          diagnostics.push({
            ...at,
            id: `badval-kv-${key}-${mutation.id}`,
            severity: "error",
            about,
            message: `Value ${JSON.stringify(mutation.value)} does not match ${variable.type} variable "${variable.label}".`,
          });
        }
      }

      for (const sig of effectsOf(opt).flatMap(({ signals }) => signals)) {
        if (!sig.name.trim()) {
          diagnostics.push({
            ...at,
            id: `empty-sig-${key}-${sig.id}`,
            severity: "warning",
            message: `${what} in "${node.title}" emits a Signal Hook with an empty name.`,
          });
        }
        const names = sig.fields.map((field) => field.name.trim());
        if (names.includes("") || new Set(names).size < names.length) {
          diagnostics.push({
            ...at,
            id: `field-sig-${key}-${sig.id}`,
            severity: "warning",
            message: `Each field of the Signal "${sig.name}" in "${node.title}" needs a name of its own.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

/**
 * Those in which each Passage has a Check of its own, and failure leads from one to the next
 * until it's back at the first.
 */
function failureLoops(nodes: ReadonlyMap<string, PassageNode>): PassageNode[][] {
  const loops: PassageNode[][] = [];
  const seen = new Set<string>();
  for (const start of nodes.values()) {
    const way: PassageNode[] = [];
    let node: PassageNode | undefined = start;
    while (node?.check && !seen.has(node.id)) {
      seen.add(node.id);
      way.push(node);
      node = nodes.get(node.check.failureTargetId ?? "");
    }
    const from = node ? way.indexOf(node) : -1;
    if (from >= 0) loops.push(way.slice(from));
  }
  return loops;
}
