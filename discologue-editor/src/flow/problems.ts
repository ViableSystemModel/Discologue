import { type ConditionExpr, type GraphDiagnostic, getAllowedMutationOps, isValueValid, validateCondition } from "../domain/schema";
import { START_ID } from "../domain/schema";
import { type Flow, type FlowNode, KINDS, caseLabel, isStop, labelOf, nodeIn, outletsOf, referencesOf, unfolded } from "./model";

/** What someone should fix. Most of what could go wrong can't be drawn in the first place. */
export function findProblems(written: Flow): GraphDiagnostic[] {
  const { flow, entry, home } = unfolded(written);
  const found: GraphDiagnostic[] = [];
  const known = referencesOf(flow);
  const say = (severity: GraphDiagnostic["severity"], nodeId: string, key: string, message: string) =>
    found.push({ id: `${nodeId}-${key}`, severity, nodeId: home(nodeId), message });

  const first = nodeIn(flow, flow.start);
  if (!first) say("error", START_ID, "start", "The start leads nowhere, so there’s nothing to play.");

  const reached = new Set<string>();
  const waiting = first ? [first] : [];
  while (waiting.length > 0) {
    const node = waiting.pop()!;
    if (reached.has(node.id)) continue;
    reached.add(node.id);
    for (const { target } of outletsOf(node)) {
      const next = nodeIn(flow, target);
      if (next) waiting.push(next);
    }
  }

  for (const node of flow.nodes) {
    const what = `${KINDS[node.kind].label} “${labelOf(node)}”`;
    const tell = (severity: GraphDiagnostic["severity"], key: string, message: string) => say(severity, node.id, key, `${what} ${message}`);
    const condition = (rule: ConditionExpr, key: string) => validateCondition(rule, known).forEach(({ message }, index) => tell("error", `${key}-${index}`, `— ${message}`));
    // Nothing else in a Stack can be reached either, and one is enough to say so.
    const stack = nodeIn(written, home(node.id));
    if (first && !reached.has(node.id) && (stack?.kind !== "stack" || stack.items[0].id === node.id)) tell("info", "unreached", "can’t be reached from the start.");

    if (node.kind === "passage" || node.kind === "check") {
      const voice = flow.voices.find(({ id }) => id === node.voiceId);
      if (voice?.deleted) tell("warning", "voice", `uses the deleted Voice “${voice.name}”.`);
      else if (node.kind === "passage" && !voice) tell("warning", "voice", "has no Voice.");
    }
    switch (node.kind) {
      case "options":
        if (node.options.length === 0) tell("error", "empty", "has nothing to choose, so players get stuck there.");
        else if (node.options.every((option) => option.condition)) {
          tell("info", "stuck", "has a Condition on every option. When none is met, players get stuck there.");
        }
        for (const option of node.options) if (option.condition) condition(option.condition, option.id);
        break;
      case "branch":
        node.cases.forEach((each, index) => {
          if (each.condition) condition(each.condition, each.id);
          else tell("warning", each.id, `never goes the way of case ${index + 1}, which ${caseLabel(each, known)}.`);
        });
        break;
      case "sequence":
        if (node.turns.length === 0) tell("error", "empty", "has no turns, so the Conversation ends there.");
        break;
      case "effect":
        for (const mutation of node.mutations) {
          if ("checkId" in mutation) {
            if (nodeIn(flow, mutation.checkId)?.kind !== "check") tell("error", mutation.id, "changes the Check Lock of a Check that’s gone.");
            continue;
          }
          const variable = mutation.variableId === null ? undefined : known.variables.get(mutation.variableId);
          if (!variable || variable.deleted) tell("error", mutation.id, "changes a State Variable that’s gone.");
          else if (!getAllowedMutationOps(variable.type).includes(mutation.op) || (mutation.op === "set" && !isValueValid(mutation.value, variable))) {
            tell("error", mutation.id, `can’t change “${variable.label}” that way.`);
          }
        }
        if (node.signals.some(({ name }) => !name.trim())) tell("warning", "signal", "has a Signal without a name.");
        break;
    }
  }

  for (const node of written.nodes) {
    if (node.kind === "exit") {
      if (entry(node.id) === null) say("warning", node.id, "nowhere", "A portal leads nowhere, so the Conversation ends there. Link its exit to something.");
      if (!written.nodes.some((other) => other.kind === "portal" && other.exit === node.id)) say("info", node.id, "unused", `No portal leads to the exit “${labelOf(node, written)}”.`);
    }
    if (node.kind === "portal" && written.start !== node.id && !written.nodes.some((other) => outletsOf(other).some(({ target }) => target === node.id))) {
      say("info", node.id, "unused", `Nothing leads into the portal “${labelOf(node, written)}”.`);
    }
    if (node.kind === "stack" && node.items.length === 0) say("info", node.id, "empty", `Stack “${labelOf(node)}” has nothing in it, so the Conversation goes straight on.`);
  }

  for (const loop of endlessLoops(flow)) {
    say("warning", loop[0].id, "loop", `${loop.map((node) => `“${labelOf(node)}”`).join(" → ")} can go round without reaching a Passage or Options. The Conversation ends when it does.`);
  }
  return found;
}

/** Ways round that never stop for the player. */
function endlessLoops(flow: Flow): FlowNode[][] {
  const loops: FlowNode[][] = [];
  const done = new Set<string>();
  const walk = (node: FlowNode, way: FlowNode[]) => {
    if (way.includes(node)) return void loops.push(way.slice(way.indexOf(node)));
    if (done.has(node.id) || isStop(node)) return;
    for (const target of new Set(outletsOf(node).map((outlet) => outlet.target))) {
      const next = nodeIn(flow, target);
      if (next) walk(next, [...way, node]);
    }
    done.add(node.id);
  };
  for (const node of flow.nodes) walk(node, []);
  return loops;
}
