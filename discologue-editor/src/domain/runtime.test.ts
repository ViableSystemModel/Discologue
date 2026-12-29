import { afterEach, describe, expect, it } from "vitest";
import { createDialogueRuntime } from "./runtime";
import type { ConversationGraph, PassageNode, StateVariable } from "./schema";

const trust: StateVariable = { id: "1", name: "trust", type: "number", scope: "global", defaultValue: 1 };
const ready: StateVariable = { id: "2", name: "ready", type: "boolean", scope: "conversation", defaultValue: false };
const heard: StateVariable = { ...ready, id: "3", name: "heard", autoReset: true };

describe("dialogue runtime", () => {
  let dispose: (() => Promise<void>) | undefined;
  afterEach(async () => { await dispose?.(); dispose = undefined; });
  const start = (variables: StateVariable[]) => {
    const runtime = createDialogueRuntime(variables);
    dispose = runtime.dispose;
    return runtime;
  };

  it("applies State Mutations and logs Signals", async () => {
    const result = await start([trust, ready]).executeOption("n1", {
      id: "o1", text: "Agree", targetId: "n2", mutations: [
        { id: "m1", variableId: "1", op: "increment", value: 2 },
        { id: "m2", variableId: "2", op: "toggle", value: true },
      ], signals: [{ id: "s1", name: " quest_started ", fields: [{ name: "id", value: 4 }] }],
    });
    expect(result.nextState).toEqual({ 1: 3, 2: true });
    expect(result.nextNodeId).toBe("n2");
    expect(result.emittedSignals[0]).toMatchObject({
      signalName: "quest_started", payload: { id: 4 }, sourceNodeId: "n1", sourceOptionId: "o1",
    });
    expect(result.nextLog).toHaveLength(1);
  });

  it("carries on past State Mutations that have nothing to change", async () => {
    const result = await start([trust, { ...ready, deleted: "itself" }]).executeOption("n1", {
      id: "o1", text: "", targetId: null, signals: [], mutations: [
        { id: "m1", variableId: null, op: "set", value: true },
        { id: "m2", variableId: "2", op: "toggle", value: true },
        { id: "m3", variableId: "1", op: "set", value: 5 },
      ],
    });
    expect(result.nextState).toEqual({ 1: 5 });
  });

  it("keeps values through a rename, and drops those that no longer fit", async () => {
    const mood: StateVariable = { id: "4", name: "mood", type: "enum", scope: "global", defaultValue: "calm", enumValues: ["calm", "tense"] };
    const runtime = start([trust, mood]);
    await runtime.setValue("1", 7);
    await runtime.setValue("4", "tense");
    expect(await runtime.syncVariables([{ ...trust, name: "faith" }, { ...mood, enumValues: ["calm"] }, ready]))
      .toEqual({ 1: 7, 4: "calm", 2: false });
    expect(await runtime.syncVariables([{ ...trust, deleted: "itself" }])).toEqual({});
  });

  it("resets only what's set to Auto-reset when the Conversation starts again", async () => {
    const runtime = start([trust, ready, heard]);
    await runtime.setValue("1", 7);
    await runtime.setValue("2", true);
    await runtime.setValue("3", true);
    expect(await runtime.revisit()).toEqual({ 1: 7, 2: true, 3: false });
    expect(await runtime.resetSession([trust, ready, heard])).toEqual({ state: { 1: 1, 2: false, 3: false }, log: [] });
  });

  const passage = (id: string, change: Partial<PassageNode> = {}): PassageNode =>
    ({ id, title: id, voiceId: "7", text: "", position: { x: 0, y: 0 }, options: [], ...change });
  const graph = (nodes: PassageNode[]): ConversationGraph => ({
    schemaVersion: 3, deletedPassages: [], title: "", subtitle: "", startNodeId: nodes[0].id, nodes,
    voices: [
      { id: "7", name: "Mara", color: "#5cb0d6" },
      { id: "8", name: "Ivo", color: "#5cb0d6", deleted: true },
      { id: "9", name: "Unused", color: "#5cb0d6" },
    ],
    stateVariables: [trust, ready, { ...trust, id: "5", name: "unused" }, { ...trust, id: "6", name: "warmth", scope: "character", voiceId: "9" }],
  });

  it("points out Passages without a Voice, or with a deleted one", () => {
    const messages = (voiceId: string | null) =>
      start([]).validateGraph(graph([passage("a", { voiceId })])).map((diagnostic) => diagnostic.message);
    expect(messages("7")).toEqual([]);
    expect(messages(null)).toEqual(['Passage "a" has no Voice.']);
    expect(messages("8")).toEqual(['Passage "a" uses the deleted Voice "Ivo".']);
  });

  it("points out a Response Option that leads to a deleted Passage", () => {
    const option = { id: "o", text: "Go on", targetId: "gone", mutations: [], signals: [] };
    const withDeleted = { ...graph([passage("a", { options: [option] })]), deletedPassages: [{ id: "gone", title: "Pier" }] };
    const messages = start([]).validateGraph(withDeleted).map(({ message }) => message);
    expect(messages).toContain('Option "Go on" in "a" leads to the deleted Passage "Pier".');
  });

  it("exports only what the Conversation uses", async () => {
    const option = { id: "o", text: "", targetId: null, signals: [], mutations: [{ id: "m", variableId: "6", op: "set" as const, value: 1 }],
      condition: { kind: "compare" as const, variableId: "1", op: "eq" as const, value: 1 } };
    const exported = JSON.parse(await start([]).encodeGraphJson(graph([passage("a", { options: [option] })])));
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["trust", "ready", "warmth"]);
    expect(exported).not.toHaveProperty("deletedPassages");
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });
});
