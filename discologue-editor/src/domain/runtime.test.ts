import { Cause, Logger } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo } from "../errors/errors";
import { createEditorRuntime } from "./runtime";
import { type ConversationGraph, type PassageNode, type ResponseOption, type Check, type StateVariable, START_ID, voiceLabel } from "./schema";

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
    schemaVersion: 8, id: "1", deletedPassages: [], deletedChecks: [], damagedTexts: [], title: "", identifier: "scene", subtitle: "", startNodeId: nodes[0].id, nodes,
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
  const checked = (change: Partial<Check> = {}): ResponseOption => ({
    id: "o", text: "Go on", targetId: null, ...nothing,
    check: { id: "c", name: "sway", voiceId: "7", difficulty: 10, success: nothing, failure: nothing, failureTargetId: null, ...change },
  });
  const check = (option: ResponseOption, ...others: PassageNode[]) => start().validateGraph(graph([passage("a", { options: [option] }), ...others]));

  it("points out Checks whose Voice is deleted or never existed, and not those without one", () => {
    const messages = (voiceId: string | null) => check(checked({ voiceId })).map(({ severity, message }) => `${severity}: ${message}`);
    expect(messages("7")).toEqual([]);
    expect(messages(null)).toEqual([]);
    expect(messages("8")).toEqual(['warning: Check "sway" in "a" uses the deleted Voice "Ivo".']);
    expect(messages("99")).toEqual(['warning: Check "sway" in "a" uses a Voice that doesn\'t exist.']);
  });

  it("checks what follows success and failure like anything else", () => {
    expect(check(checked({ failureTargetId: "b" }), passage("b"))).toEqual([]);
    expect(check({ ...checked({ failureTargetId: "gone" }), targetId: "gone too" }).map(({ message }) => message)).toEqual([
      'Passing the Check "sway" in "a" leads to a Passage that doesn\'t exist.',
      'Failing the Check "sway" in "a" leads to a Passage that doesn\'t exist.',
    ]);
    const wrong = { mutations: [{ id: "m", variableId: null, op: "set" as const, value: 1 }], signals: [] };
    const nameless = { mutations: [], signals: [{ id: "s", name: "", fields: [] }] };
    expect(check(checked({ success: wrong, failure: nameless })).map(({ id }) => id)).toEqual(["empty-kv-o-m", "empty-sig-o-s"]);
  });

  const own = (id: string, failureTargetId?: string | null, change: Partial<Check> = {}) =>
    passage(id, { check: { ...checked({ id: `c-${id}`, name: id, passive: true, ...change }).check!, failureTargetId } });
  const messagesOf = (...nodes: PassageNode[]) => start().validateGraph(graph(nodes)).map(({ severity, message }) => `${severity}: ${message}`);

  it("checks where a Passage's own Check leads on success", () => {
    const leading = (successTargetId: string, change: Partial<PassageNode> = {}) =>
      ({ ...own("a", "b"), ...change, check: { ...own("a", "b").check!, successTargetId } });
    // Without Response Options, success shows the Passage and leads on.
    expect(messagesOf(leading("b"), passage("b"))).toEqual([]);
    // With some, they can never be chosen.
    expect(messagesOf(leading("b", { options: [{ id: "o", text: "Go", targetId: null, ...nothing }] }), passage("b"))).toEqual([
      'warning: Passing the Check "a" of "a" leads on, so its 1 Response Option can never be chosen.',
    ]);
    expect(messagesOf(leading("gone"), passage("b"))).toEqual([
      'error: Passing the Check "a" in "a" leads to a Passage that doesn\'t exist.',
    ]);
  });

  it("checks the Passage that comes next without a choice", () => {
    expect(messagesOf(passage("a", { targetId: "b" }), passage("b"))).toEqual([]);
    expect(messagesOf(passage("a", { targetId: "gone" }))).toEqual(['error: Going on from "a" leads to a Passage that doesn\'t exist.']);
    // While something else decides what comes next, its link does nothing.
    const options = [{ id: "o", text: "Go", targetId: null, ...nothing }];
    expect(messagesOf(passage("a", { targetId: "b", options }), passage("b"))).toEqual(['info: "b" is unreachable from the start.']);
    const led = own("a", "b");
    expect(messagesOf({ ...led, targetId: "gone", check: { ...led.check!, successTargetId: "b" } }, passage("b"))).toEqual([]);
  });

  it("checks a Passage's own Check like those of Response Options", () => {
    expect(messagesOf(own("a", "b"), passage("b"))).toEqual([]);
    expect(messagesOf(own("a", null))).toEqual([]);
    expect(messagesOf(own("a"))).toEqual(['warning: Nobody has chosen where failing the Check "a" of "a" leads. Until then, it ends the Conversation.']);
    expect(messagesOf(own("a", "gone"))).toEqual(['error: Failing the Check "a" in "a" leads to a Passage that doesn\'t exist.']);
    expect(messagesOf(own("a", null, { voiceId: null }))).toEqual([]);
    expect(messagesOf(own("a", null, { voiceId: "8" }))).toEqual(['warning: Check "a" in "a" uses the deleted Voice "Ivo".']);
    const wrong = { mutations: [{ id: "m", variableId: null, op: "set" as const, value: 1 }], signals: [{ id: "s", name: "", fields: [] }] };
    expect(messagesOf(own("a", null, { failure: wrong }))).toEqual([
      'warning: Check in "a" has a State Mutation without a State Variable.',
      'warning: Check in "a" emits a Signal Hook with an empty name.',
    ]);
  });

  it("doesn't look at where failing a Passive one of a Response Option would lead", () => {
    expect(check(checked({ passive: true, failureTargetId: "gone" }))).toEqual([]);
    expect(check(checked({ passive: true, failureTargetId: "b" }), passage("b")).map(({ id }) => id)).toEqual(["unreachable-b"]);
  });

  it("points out each loop of failing Checks once", () => {
    const entry = passage("a", { options: ["b", "e", "f"].map((targetId) => ({ ...checked(), check: undefined, id: targetId, targetId })) });
    expect(messagesOf(entry, own("b", "c"), own("c", "d"), own("d", "c"), own("e", "e"), own("f", "g"), passage("g"))).toEqual([
      'warning: Failing the Checks of "c" and "d" leads round in a loop. When all of them fail, the Conversation ends.',
      'warning: Failing the Check "e" leads back to "e", which ends the Conversation.',
    ]);
  });

  it("exports what only a Passage's own Check uses", async () => {
    const failure = { mutations: [{ id: "m", variableId: "5", op: "set" as const, value: 1 }], signals: [] };
    const node = own("a", undefined, { voiceId: "9", failure });
    const exported = JSON.parse(await start().encodeGraphJson(graph([node])));
    expect(exported.nodes[0].check).toEqual(JSON.parse(JSON.stringify(node.check)));
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["ready", "unused"]);
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });

  it("exports the Voices and State Variables of Checks", async () => {
    const failure = { mutations: [{ id: "m", variableId: "5", op: "set" as const, value: 1 }], signals: [] };
    const option = checked({ voiceId: "9", failure });
    const exported = JSON.parse(await start().encodeGraphJson(graph([passage("a", { options: [option] })])));
    expect(exported.nodes[0].options[0]).toEqual(option);
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["ready", "unused"]);
    expect(exported.voices.map((voice: { name: string }) => voice.name)).toEqual(["Mara", "Unused"]);
  });

  it("points out Conditions and State Mutations about a Check that was deleted, or never was", () => {
    const condition = { kind: "group" as const, logic: "or" as const, negate: false, rules: ["c", "gone", "never"].map((checkId) =>
      ({ kind: "check" as const, checkId, result: "succeeded" as const })) };
    const mutations = ["c", "gone", "never"].map((checkId) => ({ id: checkId, checkId, op: "unlock" as const }));
    const option = checked({ failure: { mutations, signals: [] } });
    const withDeleted = { ...graph([passage("a", { options: [{ ...option, condition }] })]), deletedChecks: [{ id: "gone", name: "charm" }] };
    expect(start().validateGraph(withDeleted).map(({ severity, message }) => `${severity}: ${message}`)).toEqual([
      'error: In "a": Condition uses the deleted Check "charm".',
      'error: In "a": Condition uses a Check that doesn\'t exist.',
      'error: State Mutation in "a" uses the deleted Check "charm".',
      'error: State Mutation in "a" uses a Check that doesn\'t exist.',
    ]);
  });

  it("points out texts that are damaged", () => {
    const damagedTexts = [{ of: "passage" as const, id: "a" }, { of: "option" as const, id: "o" }, { of: "option" as const, id: "a" }];
    const problems = start().validateGraph({ ...graph([passage("a", { options: [checked({})] })]), damagedTexts });
    expect(problems).toMatchObject([
      { severity: "error", nodeId: "a", message: expect.stringMatching(/^Part of the text of "a" is damaged/) },
      { severity: "error", nodeId: "a", optionId: "o", message: expect.stringMatching(/^Part of the text of a Response Option in "a" is damaged/) },
    ]);
  });

  const met = { kind: "compare" as const, variableId: "2", op: "eq" as const, value: true };

  it("points out Openings and Alternates that can't be used", () => {
    const nodes = [passage("a", {
      alternates: [{ id: "x", text: "", condition: met }, { id: "y", text: "" }, { id: "z", text: "", condition: { ...met, variableId: "gone" } }],
    }), passage("b"), passage("c")];
    const openings = [
      { id: "1", condition: met, targetId: "b" },
      { id: "2", targetId: "c" },
      { id: "3", condition: { ...met, variableId: null }, targetId: null },
      { id: "4", condition: met, targetId: "pier" },
    ];
    const problems = start().validateGraph({ ...graph(nodes), openings, deletedPassages: [{ id: "pier", title: "Pier" }], damagedTexts: [{ of: "alternate", id: "x" }] });
    expect(problems.map(({ severity, nodeId, message }) => [severity, nodeId, message])).toEqual([
      ["warning", START_ID, "Opening 2 has no Condition, so the Conversation never begins with it."],
      ["error", START_ID, expect.stringMatching(/^In Opening 3: /)],
      ["warning", START_ID, "Opening 3 leads nowhere, so the Conversation never begins with it."],
      ["error", START_ID, 'Opening 4 leads to the deleted Passage "Pier".'],
      ["error", "a", expect.stringMatching(/^Part of the text of Alternate 1 of "a" is damaged/)],
      ["warning", "a", 'Alternate 2 of "a" has no Condition, so players never see it.'],
      ["error", "a", expect.stringMatching(/^In Alternate 3 of "a": /)],
      // An Opening that's never used doesn't lead there.
      ["info", "c", '"c" is unreachable from the start.'],
    ]);
  });

  it("exports what Openings and Alternates use, and not where the start is on the canvas", async () => {
    const about = (variableId: string) => ({ ...met, variableId });
    const exported = JSON.parse(await start().encodeGraphJson({
      ...graph([passage("a", { alternates: [{ id: "x", text: "Hm.", condition: about("6") }] })]),
      openings: [{ id: "1", condition: about("1"), targetId: "a" }],
      startPosition: { x: 1, y: 2 },
    }));
    expect(exported.stateVariables.map((variable: StateVariable) => variable.name)).toEqual(["trust", "ready", "warmth"]);
    expect(exported).toMatchObject({ openings: [{ targetId: "a" }], nodes: [{ alternates: [{ text: "Hm." }] }] });
    expect(exported).not.toHaveProperty("startPosition");
  });

  it("warns about Passive Checks that are Once Only", () => {
    const warnings = (change: Partial<Check>) => check(checked(change)).map(({ severity, message }) => `${severity}: ${message}`);
    expect(warnings({ onceOnly: true })).toEqual([]);
    expect(warnings({ passive: true })).toEqual([]);
    expect(warnings({ passive: true, onceOnly: true })).toEqual([expect.stringMatching(/^warning: Check "sway" in "a" is Passive and Once Only.*its option is unavailable/)]);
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
