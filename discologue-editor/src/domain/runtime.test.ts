import { Cause, Logger } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo } from "../errors/errors";
import { createEditorRuntime } from "./runtime";
import { type ConversationGraph, type PassageNode, type ResponseOption, type SkillCheck, type StateVariable, voiceLabel } from "./schema";

const trust: StateVariable = { id: "1", name: "trust", type: "number", scope: "global", defaultValue: 1 };
const ready: StateVariable = { id: "2", name: "ready", type: "boolean", scope: "conversation", defaultValue: false };

describe("checking and exporting", () => {
  let dispose: (() => Promise<void>) | undefined;
  afterEach(async () => { await dispose?.(); dispose = undefined; });
  const start = () => {
    const runtime = createEditorRuntime();
    dispose = runtime.dispose;
    return runtime;
  };

  const passage = (id: string, change: Partial<PassageNode> = {}): PassageNode =>
    ({ id, title: id, voiceId: "7", text: "", position: { x: 0, y: 0 }, options: [], ...change });
  const graph = (nodes: PassageNode[]): ConversationGraph => ({
    schemaVersion: 5, id: "1", deletedPassages: [], deletedChecks: [], title: "", identifier: "scene", subtitle: "", startNodeId: nodes[0].id, nodes,
    voices: [
      { id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" },
      { id: "8", name: "Ivo", identifier: "ivo", color: "#5cb0d6", deleted: true },
      { id: "9", name: "Unused", identifier: "unused", color: "#5cb0d6" },
    ],
    stateVariables: [trust, ready, { ...trust, id: "5", name: "unused" }, { ...trust, id: "6", name: "warmth", scope: "character", voiceId: "9" }],
  });

  it("points out Passages without a Voice, or with a deleted one", () => {
    const messages = (voiceId: string | null) =>
      start().validateGraph(graph([passage("a", { voiceId })])).map((diagnostic) => diagnostic.message);
    expect(messages("7")).toEqual([]);
    expect(messages(null)).toEqual(['Passage "a" has no Voice.']);
    expect(messages("8")).toEqual(['Passage "a" uses the deleted Voice "Ivo".']);
  });

  it("tells Voices with the same name apart by identifier", () => {
    const voice = (id: string, name: string, identifier: string) => ({ id, name, identifier, color: "#5cb0d6" });
    const voices = [voice("1", "Guard", "guard"), voice("2", "guard", "gate_guard"), voice("3", "Mara", "mara")];
    expect(voices.map((each) => voiceLabel(each, voices))).toEqual(["Guard (guard)", "guard (gate_guard)", "Mara"]);
  });

  it("points out a Response Option that leads to a deleted Passage", () => {
    const option = { id: "o", text: "Go on", targetId: "gone", mutations: [], signals: [] };
    const withDeleted = { ...graph([passage("a", { options: [option] })]), deletedPassages: [{ id: "gone", title: "Pier" }] };
    const messages = start().validateGraph(withDeleted).map(({ message }) => message);
    expect(messages).toContain('Option "Go on" in "a" leads to the deleted Passage "Pier".');
  });

  it("exports only what the Conversation uses", async () => {
    const option = { id: "o", text: "", targetId: null, signals: [], mutations: [{ id: "m", variableId: "6", op: "set" as const, value: 1 }],
      condition: { kind: "compare" as const, variableId: "1", op: "eq" as const, value: 1 } };
    const exported = JSON.parse(await start().encodeGraphJson(graph([passage("a", { options: [option] })])));
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["trust", "ready", "warmth"]);
    expect(exported).not.toHaveProperty("deletedPassages");
    expect(exported).not.toHaveProperty("deletedChecks");
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });

  const nothing = { mutations: [], signals: [] };
  const checked = (change: Partial<SkillCheck> = {}): ResponseOption => ({
    id: "o", text: "Go on", targetId: null, ...nothing,
    check: { id: "c", name: "sway", skillId: "7", difficulty: 10, success: nothing, failure: nothing, failureTargetId: null, ...change },
  });
  const check = (option: ResponseOption, ...others: PassageNode[]) => start().validateGraph(graph([passage("a", { options: [option] }), ...others]));

  it("points out unfinished Skill Checks", () => {
    const messages = (skillId: string | null) => check(checked({ skillId })).map(({ severity, message }) => `${severity}: ${message}`);
    expect(messages("7")).toEqual([]);
    expect(messages(null)).toEqual(['error: Skill Check "sway" in "a" has no skill yet, so its option is unavailable.']);
    expect(messages("8")).toEqual(['error: Skill Check "sway" in "a" uses the deleted Voice "Ivo", so its option is unavailable.']);
    expect(messages("99")).toEqual(['error: Skill Check "sway" in "a" uses a Voice that doesn\'t exist, so its option is unavailable.']);
  });

  it("checks what follows success and failure like anything else", () => {
    expect(check(checked({ failureTargetId: "b" }), passage("b"))).toEqual([]);
    expect(check({ ...checked({ failureTargetId: "gone" }), targetId: "gone too" }).map(({ message }) => message)).toEqual([
      'Passing the Skill Check "sway" in "a" leads to a Passage that doesn\'t exist.',
      'Failing the Skill Check "sway" in "a" leads to a Passage that doesn\'t exist.',
    ]);
    const wrong = { mutations: [{ id: "m", variableId: null, op: "set" as const, value: 1 }], signals: [] };
    const nameless = { mutations: [], signals: [{ id: "s", name: "", fields: [] }] };
    expect(check(checked({ success: wrong, failure: nameless })).map(({ id }) => id)).toEqual(["empty-kv-o-m", "empty-sig-o-s"]);
  });

  const own = (id: string, failureTargetId?: string | null, change: Partial<SkillCheck> = {}) =>
    passage(id, { check: { ...checked({ id: `c-${id}`, name: id, passive: true, ...change }).check!, failureTargetId } });
  const messagesOf = (...nodes: PassageNode[]) => start().validateGraph(graph(nodes)).map(({ severity, message }) => `${severity}: ${message}`);

  it("checks a Passage's own Skill Check like those of Response Options", () => {
    expect(messagesOf(own("a", "b"), passage("b"))).toEqual([]);
    expect(messagesOf(own("a", null))).toEqual([]);
    expect(messagesOf(own("a"))).toEqual(['warning: Nobody has chosen where failing the Skill Check "a" of "a" leads. Until then, it ends the Conversation.']);
    expect(messagesOf(own("a", "gone"))).toEqual(['error: Failing the Skill Check "a" in "a" leads to a Passage that doesn\'t exist.']);
    expect(messagesOf(own("a", null, { skillId: null }))).toEqual(['error: Skill Check "a" in "a" has no skill yet, so that Passage never appears.']);
    const wrong = { mutations: [{ id: "m", variableId: null, op: "set" as const, value: 1 }], signals: [{ id: "s", name: "", fields: [] }] };
    expect(messagesOf(own("a", null, { failure: wrong }))).toEqual([
      'warning: Skill Check in "a" has a State Mutation without a State Variable.',
      'warning: Skill Check in "a" emits a Signal Hook with an empty name.',
    ]);
  });

  it("doesn't look at where failing a Passive one of a Response Option would lead", () => {
    expect(check(checked({ passive: true, failureTargetId: "gone" }))).toEqual([]);
    expect(check(checked({ passive: true, failureTargetId: "b" }), passage("b")).map(({ id }) => id)).toEqual(["unreachable-b"]);
  });

  it("points out each loop of failing Skill Checks once", () => {
    const entry = passage("a", { options: ["b", "e", "f"].map((targetId) => ({ ...checked(), check: undefined, id: targetId, targetId })) });
    expect(messagesOf(entry, own("b", "c"), own("c", "d"), own("d", "c"), own("e", "e"), own("f", "g"), passage("g"))).toEqual([
      'warning: Failing the Skill Checks of "c" and "d" leads round in a loop. When all of them fail, the Conversation ends.',
      'warning: Failing the Skill Check "e" leads back to "e", which ends the Conversation.',
    ]);
  });

  it("exports what only a Passage's own Skill Check uses", async () => {
    const failure = { mutations: [{ id: "m", variableId: "5", op: "set" as const, value: 1 }], signals: [] };
    const node = own("a", undefined, { skillId: "9", failure });
    const exported = JSON.parse(await start().encodeGraphJson(graph([node])));
    expect(exported.nodes[0].check).toEqual(JSON.parse(JSON.stringify(node.check)));
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["ready", "unused"]);
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });

  it("exports the skills and State Variables of Skill Checks", async () => {
    const failure = { mutations: [{ id: "m", variableId: "5", op: "set" as const, value: 1 }], signals: [] };
    const option = checked({ skillId: "9", failure });
    const exported = JSON.parse(await start().encodeGraphJson(graph([passage("a", { options: [option] })])));
    expect(exported.nodes[0].options[0]).toEqual(option);
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["ready", "unused"]);
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });

  it("points out Conditions and State Mutations about a Skill Check that was deleted, or never was", () => {
    const condition = { kind: "group" as const, logic: "or" as const, negate: false, rules: ["c", "gone", "never"].map((checkId) =>
      ({ kind: "check" as const, checkId, result: "succeeded" as const })) };
    const mutations = ["c", "gone", "never"].map((checkId) => ({ id: checkId, checkId, op: "unlock" as const }));
    const option = checked({ failure: { mutations, signals: [] } });
    const withDeleted = { ...graph([passage("a", { options: [{ ...option, condition }] })]), deletedChecks: [{ id: "gone", name: "charm" }] };
    expect(start().validateGraph(withDeleted).map(({ severity, message }) => `${severity}: ${message}`)).toEqual([
      'error: In "a": Condition uses the deleted Skill Check "charm".',
      'error: In "a": Condition uses a Skill Check that doesn\'t exist.',
      'error: State Mutation in "a" uses the deleted Skill Check "charm".',
      'error: State Mutation in "a" uses a Skill Check that doesn\'t exist.',
    ]);
  });

  it("warns about Passive Skill Checks that are Once Only", () => {
    const warnings = (change: Partial<SkillCheck>) => check(checked(change)).map(({ severity, message }) => `${severity}: ${message}`);
    expect(warnings({ onceOnly: true })).toEqual([]);
    expect(warnings({ passive: true })).toEqual([]);
    expect(warnings({ passive: true, onceOnly: true })).toEqual([expect.stringMatching(/^warning: Skill Check "sway" in "a" is Passive and Once Only.*its option is unavailable/)]);
    expect(messagesOf(own("a", null, { onceOnly: true }))).toEqual([expect.stringMatching(/^warning: .*they never see that Passage again/)]);
  });

  it("points out State Mutations that change nothing, as the playtest skips them", () => {
    const mutations = [
      { id: "m1", variableId: "1", op: "set" as const, value: "high" },
      { id: "m2", variableId: "1", op: "increment" as const, value: "2" },
      { id: "m3", variableId: "1", op: "toggle" as const, value: true },
      { id: "m4", variableId: null, op: "set" as const, value: 1 },
      { id: "m5", variableId: "1", op: "increment" as const, value: 2 },
    ];
    const option = { id: "o", text: "", targetId: null, signals: [], mutations };
    const ids = start().validateGraph(graph([passage("a", { options: [option] })])).map(({ id }) => id);
    expect(ids).toEqual(["badval-kv-o-m1", "badval-kv-o-m2", "badop-kv-o-m3", "empty-kv-o-m4"]);
  });

  it("reports it once when a check breaks", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const errors: unknown[] = [];
    alsoLogTo(Logger.make(({ cause }) => { errors.push(Cause.squash(cause)); }));
    let thrown: unknown;
    try {
      start().validateGraph({ ...graph([passage("a")]), nodes: null as unknown as PassageNode[] });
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
