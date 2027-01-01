import { afterAll, describe, expect, it } from "vitest";
import { findMisfits, type SharedDefinitions, withShared } from "./releases";
import { createEditorRuntime } from "./runtime";
import type { ConversationGraph, StateVariable } from "./schema";
import { EMPTY_GRAPH } from "./seed";
import { effect, option, options, passage } from "./testing";

const MADE_AT = 1000;
const mood: StateVariable = { id: "1", name: "mood", type: "enum", scope: "global", defaultValue: "calm", enumValues: ["calm", "tense"] };
const trust: StateVariable = { id: "2", name: "trust", type: "number", scope: "character", voiceId: "7", defaultValue: 0 };
const shared = (change: Partial<SharedDefinitions> = {}, changedAt: { voice?: number; mood?: number; trust?: number } = {}): SharedDefinitions => ({
  voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" }],
  stateVariables: [mood, trust],
  changedAt: {
    voice: new Map([["7", changedAt.voice ?? 0]]),
    stateVariable: new Map([["1", changedAt.mood ?? 0], ["2", changedAt.trust ?? 0]]),
  },
  ...change,
});
/** Uses all of them, and a State Variable of its own. */
const released: ConversationGraph = {
  ...EMPTY_GRAPH,
  title: "Dockside",
  start: "10",
  stateVariables: [{ id: "3", name: "own", type: "boolean", scope: "conversation", defaultValue: false }],
  nodes: [
    passage("10", "20", { name: "Pier", voiceId: "7", text: "Fog." }),
    options("20", option("21", "30", { text: "Wait.", condition: { kind: "compare", variableId: "1", op: "eq", value: "tense" } }), option("22")),
    { ...effect("30", null, { id: "a", variableId: "2", op: "increment", value: 1 }, { id: "b", variableId: "3", op: "toggle", value: true }), name: "Warm up" },
  ],
};

describe("what no longer fits a release", () => {
  const runtime = createEditorRuntime();
  afterAll(() => runtime.dispose());
  const misfits = (now: SharedDefinitions) =>
    findMisfits([{ conversation: "Dockside", diagnostics: runtime.validateGraph(withShared(released, now)) }], now, MADE_AT);

  it("is nothing while what it uses is still there, even if that changed", () => {
    expect(misfits(shared())).toEqual([]);
    expect(misfits(shared({}, { voice: 2000, mood: 2000, trust: 2000 }))).toEqual([]);
  });

  it("is a Voice that was deleted since, and its State Variables with it", () => {
    const now = shared({
      voices: [{ ...shared().voices[0], deleted: true }],
      stateVariables: [mood, { ...trust, deleted: "voice" }],
    }, { voice: 2000 });
    expect(misfits(now)).toEqual([
      {
        of: "voice", id: "7", name: "Mara", deleted: true, changedAt: 2000,
        problems: [{ conversation: "Dockside", message: 'Passage “Pier” uses the deleted Voice “Mara”.' }],
      },
      {
        of: "stateVariable", id: "2", name: "mara.trust", deleted: true, changedAt: 2000,
        problems: [{ conversation: "Dockside", message: 'Effect “Warm up” changes the deleted State Variable “mara.trust”.' }],
      },
    ]);
  });

  it("is a State Variable that lost a value since, latest change first", () => {
    const now = shared({ stateVariables: [{ ...mood, enumValues: ["calm"] }, { ...trust, deleted: "itself" }] }, { mood: 3000, trust: 2000 });
    expect(misfits(now).map(({ name, deleted, changedAt }) => [name, deleted, changedAt])).toEqual([["mood", false, 3000], ["mara.trust", true, 2000]]);
  });

  it("isn't what was already wrong when it was made", () => {
    expect(misfits(shared({ stateVariables: [{ ...mood, enumValues: ["calm"] }, { ...trust, deleted: "itself" }] }, { mood: 500, trust: 1000 }))).toEqual([]);
  });
});
