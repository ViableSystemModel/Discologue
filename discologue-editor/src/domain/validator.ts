import { Context, Effect, Layer } from "effect";
import { type OnCanvas, KINDS, isStop, labelOf, nodeIn, outletsOf, unfolded } from "./nodes";
import {
  type ConditionExpr, type ConversationGraph, type EffectNode, type GraphDiagnostic, type References,
  DAMAGED_TEXT_HINT, START_ID, buildReferences, getAllowedMutationOps, isValueValid, validateCondition,
} from "./schema";

/** Finds what someone should fix in a Conversation. */
export class GraphValidator extends Context.Service<GraphValidator, {
  validate(graph: ConversationGraph): Effect.Effect<ReadonlyArray<GraphDiagnostic>>;
}>()("discologue/domain/GraphValidator") {
  static readonly layer = Layer.sync(GraphValidator, () => GraphValidator.of({
    validate: (graph) => Effect.sync(() => findProblems(graph)),
  }));
}

/** Most of what could go wrong can't be drawn in the first place. */
function findProblems(written: ConversationGraph): ReadonlyArray<GraphDiagnostic> {
  const { graph, entry, home } = unfolded(written);
  const found: GraphDiagnostic[] = [];
  const known = buildReferences(written);
  const voices = new Map(written.voices.map((voice) => [voice.id, voice]));
  const isDamaged = (of: "passage" | "option", id: string) => written.damagedTexts.some((each) => each.of === of && each.id === id);
  const say = (severity: GraphDiagnostic["severity"], nodeId: string, key: string, message: string, about?: GraphDiagnostic["about"]) =>
    found.push({ id: `${nodeId}-${key}`, severity, nodeId: nodeId === START_ID ? START_ID : home(nodeId), message, about });

  const first = nodeIn(graph, graph.start);
  if (!first) say("error", START_ID, "start", "The start leads nowhere, so there’s nothing to play.");
  const reached = reachedFrom(first, graph.nodes);

  for (const node of graph.nodes) {
    const what = `${KINDS[node.kind].label} “${labelOf(node)}”`;
    const tell = (severity: GraphDiagnostic["severity"], key: string, message: string, about?: GraphDiagnostic["about"]) =>
      say(severity, node.id, key, `${what} ${message}`, about);
    const condition = (rule: ConditionExpr, key: string, where: string) =>
      validateCondition(rule, known).forEach(({ message, variableId }, index) =>
        say("error", node.id, `${key}-${index}`, `In ${where}${what}: ${message}`, variableId === undefined ? undefined : { of: "stateVariable", id: variableId }));

    // Nothing else in a Stack can be reached either, and one is enough to say so.
    const stack = nodeIn(written, home(node.id));
    if (first && !reached.has(node.id) && (stack?.kind !== "stack" || stack.items[0].id === node.id)) tell("info", "unreached", "can’t be reached from the start.");

    if (node.kind === "passage" || node.kind === "check") {
      const voice = node.voiceId === null ? undefined : voices.get(node.voiceId);
      if (voice?.deleted) tell("warning", "voice", `uses the deleted Voice “${voice.name}”.`, { of: "voice", id: voice.id });
      else if (node.voiceId !== null && !voice) tell("warning", "voice", "uses a Voice that doesn’t exist.");
      else if (node.kind === "passage" && !voice) tell("warning", "voice", "has no Voice.");
    }
    switch (node.kind) {
      case "passage":
        if (isDamaged("passage", node.id)) tell("error", "damaged", DAMAGED_TEXT_HINT);
        break;
      case "options":
        if (node.options.length === 0) tell("error", "empty", "has nothing to choose, so players get stuck there.");
        else if (node.options.every((option) => option.condition)) {
          tell("info", "stuck", "has a Condition on every Response Option. When none is met, players get stuck there.");
        }
        node.options.forEach((option, index) => {
          if (isDamaged("option", option.id)) say("error", node.id, `damaged-${option.id}`, `Response Option ${index + 1} in ${what} ${DAMAGED_TEXT_HINT}`);
          if (option.condition) condition(option.condition, option.id, `Response Option ${index + 1} of `);
        });
        break;
      case "branch":
        node.cases.forEach((each, index) => {
          if (each.condition) condition(each.condition, each.id, `case ${index + 1} of `);
          else tell("warning", each.id, `never goes the way of case ${index + 1}, which has no Condition.`);
        });
        break;
      case "sequence":
        if (node.turns.length === 0) tell("error", "empty", "has no turns, so the Conversation ends there.");
        break;
      case "effect":
        for (const { key, severity, message, about } of problemsOfEffect(node, known)) tell(severity, key, message, about);
        break;
    }
  }

  for (const node of written.nodes) {
    if (node.kind === "exit") {
      if (entry(node.id) === null) say("warning", node.id, "nowhere", "A portal leads nowhere, so the Conversation ends there. Link its exit to something.");
      if (!written.nodes.some((other) => other.kind === "portal" && other.exit === node.id)) say("info", node.id, "unused", `No portal leads to the exit “${labelOf(node, written)}”.`);
    }
    if (node.kind === "portal") {
      if (!nodeIn(written, node.exit)) say("warning", node.id, "nowhere", "A portal has no exit anymore, so the Conversation ends there.");
      if (written.start !== node.id && !written.nodes.some((other) => outletsOf(other).some(({ target }) => target === node.id))) {
        say("info", node.id, "unused", `Nothing leads into the portal “${labelOf(node, written)}”.`);
      }
    }
    if (node.kind === "stack" && node.items.length === 0) say("info", node.id, "empty", `Stack “${labelOf(node)}” has nothing in it, so the Conversation goes straight on.`);
  }

  for (const loop of endlessLoops(graph.nodes)) {
    say("warning", loop[0].id, "loop", `${loop.map((node) => `“${labelOf(node)}”`).join(" → ")} can go round without reaching a Passage or Options. The Conversation ends when it does.`);
  }
  return found;
}

/** Each message goes on after what the Effect is called. */
function problemsOfEffect({ mutations, signals }: EffectNode, known: References): Array<Pick<GraphDiagnostic, "severity" | "message" | "about"> & { key: string }> {
  const ofMutations = mutations.flatMap((mutation): ReturnType<typeof problemsOfEffect> => {
    const key = mutation.id;
    if ("checkId" in mutation) {
      const check = known.checks.get(mutation.checkId);
      if (check && !check.deleted) return [];
      return [{ key, severity: "error", message: `changes the Check Lock of ${check ? `the deleted Check “${check.name}”` : "a Check that doesn’t exist"}.` }];
    }
    if (mutation.variableId === null) return [{ key, severity: "warning", message: "has a State Mutation without a State Variable." }];
    const variable = known.variables.get(mutation.variableId);
    if (!variable) return [{ key, severity: "error", message: "changes a State Variable that doesn’t exist." }];
    const about = { of: "stateVariable", id: variable.id } as const;
    if (variable.deleted) return [{ key, severity: "error", about, message: `changes the deleted State Variable “${variable.label}”.` }];
    if (!getAllowedMutationOps(variable.type).includes(mutation.op)) {
      return [{ key, severity: "error", about, message: `can’t ${mutation.op} “${variable.label}”, which is ${variable.type}.` }];
    }
    if (mutation.op === "toggle" || isValueValid(mutation.value, variable)) return [];
    return [{ key, severity: "error", about, message: `can’t set “${variable.label}” to ${JSON.stringify(mutation.value)}.` }];
  });
  const ofSignals = signals.flatMap(({ id, name, fields }): ReturnType<typeof problemsOfEffect> => {
    const names = fields.map((field) => field.name.trim());
    return [
      ...(name.trim() ? [] : [{ key: id, severity: "warning" as const, message: "has a Signal without a name." }]),
      ...(names.includes("") || new Set(names).size < names.length
        ? [{ key: `${id}-fields`, severity: "warning" as const, message: `has a Signal “${name}” with fields that need a name of their own.` }] : []),
    ];
  });
  return [...ofMutations, ...ofSignals];
}

function reachedFrom(first: OnCanvas | undefined, nodes: ReadonlyArray<OnCanvas>): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const reached = new Set<string>();
  const waiting = first ? [first] : [];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (reached.has(node.id)) continue;
    reached.add(node.id);
    for (const { target } of outletsOf(node)) {
      const next = byId.get(target ?? "");
      if (next) waiting.push(next);
    }
  }
  return reached;
}

/** Ways round that never stop for the player. */
function endlessLoops(nodes: ReadonlyArray<OnCanvas>): OnCanvas[][] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const loops: OnCanvas[][] = [];
  const done = new Set<string>();
  const walk = (node: OnCanvas, way: OnCanvas[]) => {
    if (way.includes(node)) return void loops.push(way.slice(way.indexOf(node)));
    if (done.has(node.id) || isStop(node)) return;
    for (const target of new Set(outletsOf(node).map((outlet) => outlet.target))) {
      const next = byId.get(target ?? "");
      if (next) walk(next, [...way, node]);
    }
    done.add(node.id);
  };
  for (const node of nodes) walk(node, []);
  return loops;
}
