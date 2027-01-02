import { Cause, Logger } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo } from "../errors/errors";
import { createEditorRuntime } from "./runtime";
import { type ConditionExpr, type ConversationGraph, type GraphNode, type StateMutation, type StateVariable, type Target, START_ID, voiceLabel } from "./schema";
import { branch, check, effect, exit, graphOf, line, option, options, passage, portal, sequence, stack } from "./testing";

const trust: StateVariable = { id: "1", name: "trust", type: "number", scope: "global", defaultValue: 1 };
const ready: StateVariable = { id: "2", name: "ready", type: "boolean", scope: "conversation", defaultValue: false };
const isReady: ConditionExpr = { kind: "compare", variableId: "2", op: "eq", value: true };
const says = (id: string, next: Target = null, voiceId: string | null = "7") => passage(id, next, { voiceId });

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });
const start = () => {
  const runtime = createEditorRuntime();
  dispose = runtime.dispose;
  return runtime;
};
/** Starts with the first one. */
const graph = (...nodes: GraphNode[]): ConversationGraph => ({
  ...graphOf(nodes[0]?.id ?? null, ...nodes),
  voices: [
    { id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" },
    { id: "8", name: "Ivo", identifier: "ivo", color: "#5cb0d6", deleted: true },
    { id: "9", name: "Unused", identifier: "unused", color: "#5cb0d6" },
  ],
  stateVariables: [trust, ready, { ...trust, id: "5", name: "unused" }, { ...trust, id: "6", name: "warmth", scope: "character", voiceId: "9" }],
});
const found = (written: ConversationGraph) => start().validateGraph(written).map(({ severity, nodeId, message }) => `${severity} ${nodeId}: ${message}`);

describe("checking", () => {
  it("has nothing to say about what's fine, also when it goes round by way of the player", () => {
    expect(found(graph(says("a", "o"), options("o", option("1", "k"), option("2", "s"), option("3")), check("k", "e", "o"), effect("e", "o"), sequence("s", "b", "c"), says("b", "o"), says("c", "o")))).toEqual([]);
  });

  it("points out a start that leads nowhere", () => {
    expect(found({ ...graph(says("a")), start: null })).toEqual([`error ${START_ID}: The start leads nowhere, so there’s nothing to play.`]);
  });

  it("points out Voices that are missing or deleted", () => {
    expect(found(graph(says("a", null, null)))).toEqual(["warning a: Passage “a” has no Voice."]);
    expect(found(graph(says("a", null, "8")))).toEqual(["warning a: Passage “a” uses the deleted Voice “Ivo”."]);
    expect(found(graph(check("k", null, null, { voiceId: "99" })))).toEqual(["warning k: Check “k” uses a Voice that doesn’t exist."]);
    expect(found(graph(check("k")))).toEqual([]);
  });

  it("points out Options that players get stuck at", () => {
    expect(found(graph(options("o")))).toEqual([expect.stringMatching(/^error o: .* has nothing to choose, so players get stuck there\.$/)]);
    expect(found(graph(options("o", option("1", null, { condition: isReady }))))).toEqual([expect.stringMatching(/^info o: .* has a Condition on every Response Option/)]);
  });

  it("points out Conditions that are missing or can't be met", () => {
    const check = (checkId: string): ConditionExpr => ({ kind: "check", checkId, result: "succeeded" });
    const nodes = [branch("r", null, { id: "1", next: null }, { id: "2", condition: check("gone"), next: null }, { id: "3", condition: check("never"), next: null })];
    const deleted = { node: { kind: "check", id: "gone", code: "charm", position: { x: 0, y: 0 }, voiceId: null, difficulty: 1, success: null, failure: null } as const };
    expect(found({ ...graph(...nodes), deletedNodes: [deleted] })).toEqual([
      expect.stringMatching(/^warning r: .* never goes the way of case 1, which has no Condition\.$/),
      expect.stringMatching(/^error r: In case 2 of Branch .*the deleted Check "charm"/),
      expect.stringMatching(/^error r: In case 3 of Branch .*a Check that doesn't exist/),
    ]);
    expect(found(graph(options("o", option("1", null, { condition: { ...isReady, variableId: null } }), option("2"))))).toEqual([
      expect.stringMatching(/^error o: In Response Option 1 of /),
    ]);
  });

  it("points out Effects that change nothing, as the playtest skips them", () => {
    const mutations: StateMutation[] = [
      { id: "m1", variableId: "1", op: "set", value: "high" },
      { id: "m2", variableId: "1", op: "increment", value: "2" },
      { id: "m3", variableId: "1", op: "toggle", value: true },
      { id: "m4", variableId: null, op: "set", value: 1 },
      { id: "m5", variableId: "1", op: "increment", value: 2 },
      { id: "m6", checkId: "gone", op: "unlock" },
    ];
    const nameless = { ...effect("e", null, ...mutations), signals: [{ id: "s", name: "", fields: [] }] };
    expect(start().validateGraph(graph(nameless)).map(({ id }) => id)).toEqual(["e-m1", "e-m2", "e-m3", "e-m4", "e-m6", "e-s"]);
  });

  it("points out what can't be reached, once for a whole Stack, and blames the Stack for what's wrong in it", () => {
    expect(found(graph(says("a"), stack("s", null, line("b"), line("c"))))).toEqual([
      "info s: Passage “b” can’t be reached from the start.",
      "warning s: Passage “b” has no Voice.",
      "warning s: Passage “c” has no Voice.",
    ]);
    expect(found(graph(stack("s", null)))).toEqual([
      // Going straight on leads nowhere here.
      `error ${START_ID}: The start leads nowhere, so there’s nothing to play.`,
      expect.stringMatching(/^info s: Stack .* has nothing in it/),
    ]);
  });

  it("points out portals that lead nowhere, and ends that nothing uses", () => {
    expect(found(graph(says("a", "p"), portal("p", "x"), exit("x")))).toEqual([expect.stringMatching(/^warning x: A portal leads nowhere/)]);
    expect(found(graph(says("a", "p"), portal("p", "gone")))).toEqual([expect.stringMatching(/^warning p: A portal has no exit anymore/)]);
    expect(found(graph(says("a"), portal("p", "x"), exit("x", "a"), exit("y", "a")))).toEqual([
      expect.stringMatching(/^info p: Nothing leads into the portal/),
      expect.stringMatching(/^info y: No portal leads to the exit/),
    ]);
  });

  it("points out each way to go round without a pause once", () => {
    expect(found(graph(options("o", option("1", "k"), option("2", "m")), check("k", null, "l"), check("l", null, "k"), check("m", "m", null)))).toEqual([
      "warning k: “k” → “l” can go round without reaching a Passage or Options. The Conversation ends when it does.",
      "warning m: “m” can go round without reaching a Passage or Options. The Conversation ends when it does.",
    ]);
  });

  it("points out texts that are damaged", () => {
    const damagedTexts = [{ of: "passage", id: "a" }, { of: "option", id: "1" }, { of: "option", id: "a" }] as const;
    expect(found({ ...graph(says("a", "o"), options("o", option("1"))), damagedTexts })).toEqual([
      expect.stringMatching(/^error a: Passage “a” is damaged/),
      expect.stringMatching(/^error o: Response Option 1 in .* is damaged/),
    ]);
  });

  it("reports it once when a check breaks", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const errors: unknown[] = [];
    alsoLogTo(Logger.make(({ cause }) => { errors.push(Cause.squash(cause)); }));
    let thrown: unknown;
    try {
      start().validateGraph({ ...graph(says("a")), nodes: null as unknown as GraphNode[] });
    } catch (error) {
      thrown = error;
    }
    await Promise.resolve();
    alsoLogTo(undefined);
    vi.restoreAllMocks();
    expect(thrown).toBeInstanceOf(TypeError);
    expect(errors).toEqual([thrown]);
  });
});

describe("exporting", () => {
  const exported = async (written: ConversationGraph) => JSON.parse(await start().encodeGraphJson(written));
  const names = (list: Array<{ name: string }>) => list.map(({ name }) => name);

  it("leaves out what's only for writing", async () => {
    const written = graph(says("a", "p"), portal("p", "x"), exit("x", "s"), stack("s", "o", line("b"), line("c")), options("o", option("1", "p")));
    const file = await exported({ ...written, deletedNodes: [{ node: says("gone") }] });
    expect(Object.keys(file).sort()).toEqual(["id", "identifier", "nodes", "schemaVersion", "start", "stateVariables", "title", "voices"]);
    expect(file).toMatchObject({ schemaVersion: 10, start: "a" });
    expect(file.nodes).toEqual([
      { kind: "passage", id: "a", voiceId: "7", text: "a", next: "b" },
      { kind: "passage", id: "b", voiceId: null, text: "b", next: "c" },
      { kind: "passage", id: "c", voiceId: null, text: "c", next: "o" },
      { kind: "options", id: "o", options: [{ id: "1", text: "1", next: "b" }] },
    ]);
  });

  it("has only the Voices and State Variables that the Conversation uses", async () => {
    const about = (variableId: string): ConditionExpr => ({ kind: "compare", variableId, op: "eq", value: 1 });
    const byCondition = await exported(graph(says("a", "o"), options("o", option("1", null, { condition: about("1") })), branch("r", null, { id: "1", condition: about("6"), next: null })));
    expect([names(byCondition.stateVariables), names(byCondition.voices)]).toEqual([["trust", "ready", "warmth"], ["Mara", "Unused"]]);
    const byEffect = await exported(graph(check("k", "e", null, { voiceId: "9" }), effect("e", null, { id: "m", variableId: "5", op: "set", value: 1 })));
    expect([names(byEffect.stateVariables), names(byEffect.voices)]).toEqual([["ready", "unused"], ["Unused"]]);
  });
});

it("tells Voices with the same name apart by identifier", () => {
  const voice = (id: string, name: string, identifier: string) => ({ id, name, identifier, color: "#5cb0d6" });
  const voices = [voice("1", "Guard", "guard"), voice("2", "guard", "gate_guard"), voice("3", "Mara", "mara")];
  expect(voices.map((each) => voiceLabel(each, voices))).toEqual(["Guard (guard)", "guard (gate_guard)", "Mara"]);
});
