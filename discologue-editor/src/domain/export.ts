import { unfolded } from "./nodes";
import { type ConditionExpr, type ConversationGraph, type ExportedConversation, conditionVariableIds } from "./schema";

/**
 * What games know of a Conversation: without Stacks, portals and positions, which are only for writing. Leaves
 * out the rest of the Game's Voices and State Variables, which this one doesn't use. A Pull does the same in
 * `discologue-pull/src/convert.rs`.
 */
export function conversationForExport(written: ConversationGraph): ExportedConversation {
  const { id, title, identifier, start, ...graph } = unfolded(written).graph;
  const nodes = graph.nodes.map(({ position: _, ...node }) => node);

  const conditions: ReadonlyArray<ConditionExpr | undefined> = nodes.flatMap((node) =>
    (node.kind === "options" ? node.options : node.kind === "branch" ? node.cases : []).map(({ condition }) => condition));
  const changed = nodes.flatMap((node) => (node.kind === "effect" ? node.mutations : []))
    .flatMap((mutation) => ("checkId" in mutation ? [] : [mutation.variableId]));
  const usedVariables = new Set([...conditions.flatMap(conditionVariableIds), ...changed]);
  const stateVariables = graph.stateVariables.filter(
    (variable) => usedVariables.has(variable.id) || (variable.scope === "conversation" && !variable.deleted)
  );
  const usedVoices = new Set([
    ...nodes.map((node) => ("voiceId" in node ? node.voiceId : null)),
    ...stateVariables.map(({ voiceId }) => voiceId),
  ]);
  return { schemaVersion: 10, id, title, identifier, start, stateVariables, voices: graph.voices.filter((voice) => usedVoices.has(voice.id)), nodes };
}
