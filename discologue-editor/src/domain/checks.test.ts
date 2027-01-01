import { describe, expect, it } from "vitest";
import { type ConditionExpr, type PassageNode, type ResponseOption, NEXT } from "./schema";
import { checkNames, copyContents, copyPassagesContents, freeName, nameInCode, newCheck, relink, withNewOption } from "./checks";

const option = (text: string, change: Partial<ResponseOption> = {}): ResponseOption =>
  ({ id: "o", text, targetId: null, mutations: [], signals: [], ...change });
const passage = (options: ResponseOption[], title = ""): PassageNode =>
  ({ id: "a", title, voiceId: null, text: "", position: { x: 0, y: 0 }, options });

describe("a Check's name", () => {
  it("comes from what the player says", () => {
    const named = (text: string, title = "The gate", taken: string[] = []) => newCheck(passage([], title), option(text), taken).name;
    expect(named("Convince them to let you in, now.")).toBe("convince_them_to_let");
    expect(named("Don't move!")).toBe("dont_move");
    expect(named("2 more, please")).toBe("_2_more_please");
    expect(named("«Открой»")).toBe("the_gate");
    expect(named("", "")).toBe("check");
    expect(named("Wait", "", ["Wait", "wait2"])).toBe("wait3");
    expect(named("a".repeat(300))).toHaveLength(56);
  });

  it("is made to fit in code when someone types one", () => {
    expect(["Sway", " sway the guard ", "1st", "a-b.c", "zoë", "???", ""].map(nameInCode))
      .toEqual(["Sway", "sway_the_guard", "_1st", "a_b_c", "zo_", "", ""]);
    expect(nameInCode("a".repeat(80))).toHaveLength(64);
    expect(freeName("Sway", ["sway"])).toBe("Sway2");
    expect(freeName("room_3", ["room_3"])).toBe("room_3_2");
    expect(freeName("a".repeat(64), ["a".repeat(64)])).toBe(`${"a".repeat(56)}2`);
  });

  it("differs from the others, also in copies", () => {
    const original = option("Go", { check: newCheck(passage([]), option("Go"), []) });
    const own = newCheck(passage([], "Gate"), undefined, []);
    const nodes = [{ ...passage([original, option("Stay")]), check: own }];
    expect(checkNames(nodes)).toEqual(["gate", "go"]);
    expect(checkNames(nodes, original.check!.id)).toEqual(["gate"]);
    const copy = copyContents({ ...passage([original, original, option("Stay")]), check: own }, "b", checkNames(nodes));
    expect([copy, ...copy.options].map(({ check }) => check?.name)).toEqual(["gate2", "go2", "go3", undefined]);
    const ids = [original, ...copy.options.slice(0, 2)].flatMap(({ id, check }) => [id, check!.id]);
    expect(new Set([...ids, own.id, copy.check!.id]).size).toBe(8);
  });
});

it("leads a copy back to itself where the original led back to itself", () => {
  const again = option("Again", { targetId: "a", check: { ...newCheck(passage([]), option("Again"), []), failureTargetId: "a" } });
  const own = { ...newCheck(passage([]), undefined, []), failureTargetId: "a" };
  const copy = copyContents({ ...passage([again, option("On", { targetId: "z" })]), check: own }, "b", []);
  expect(copyContents({ ...passage([]), targetId: "a" }, "b", []).targetId).toBe("b");
  expect(copyContents({ ...passage([]), targetId: "z" }, "b", []).targetId).toBe("z");
  expect(copy.check).toMatchObject({ passive: true, failureTargetId: "b" });
  expect(copy.options.map(({ targetId, check }) => [targetId, check?.failureTargetId])).toEqual([["b", "b"], ["z", undefined]]);
});

it("refers to the copied Checks in a copy where the original referred to its own", () => {
  const went = (checkId: string): ConditionExpr => ({ kind: "check", checkId, result: "failed" });
  const group = (...rules: ConditionExpr[]): ConditionExpr => ({ kind: "group", logic: "and", negate: false, rules });
  const lock = (checkId: string) => ({ id: checkId, checkId, op: "lock" as const });
  const about = (...ids: string[]) => ({ mutations: [...ids.map(lock), { id: "m", variableId: "own", op: "set" as const, value: 1 }], signals: [] });
  const own = { ...newCheck(passage([]), undefined, []), id: "own", failure: about("go", "elsewhere") };
  const go = option("Go", {
    condition: group(went("own"), group(went("go"), went("elsewhere"))),
    ...about("own", "go"),
    check: { ...newCheck(passage([]), option("Go"), []), id: "go", success: about("go") },
  });
  const alternates = [{ id: "x", text: "Again?", condition: went("own") }, { id: "y", text: "" }];
  const copy = copyContents({ ...passage([go, option("Stay")]), check: own, alternates }, "b", []);
  const [copiedOwn, copiedGo] = [copy.check!.id, copy.options[0].check!.id];
  expect(new Set(["own", "go", copiedOwn, copiedGo]).size).toBe(4);
  expect(copy.check!.failure.mutations).toMatchObject([{ checkId: copiedGo }, { checkId: "elsewhere" }, { variableId: "own" }]);
  expect(copy.options[0].condition).toEqual(group(went(copiedOwn), group(went(copiedGo), went("elsewhere"))));
  expect(copy.options[0].mutations.slice(0, 2)).toMatchObject([{ checkId: copiedOwn }, { checkId: copiedGo }]);
  expect(copy.options[0].check!.success.mutations[0]).toMatchObject({ checkId: copiedGo });
  expect(copy.options[1].condition).toBeUndefined();
  expect(copy.alternates).toEqual([{ id: expect.any(String), text: "Again?", condition: went(copiedOwn) }, { id: expect.any(String), text: "" }]);
  expect(copy.alternates!.map(({ id }) => id)).not.toContain("x");
});

it("copies several Passages so that what led between them leads between the copies", () => {
  const at = (id: string, options: ResponseOption[]): PassageNode => ({ ...passage(options), id });
  const gate = newCheck(at("a", []), option("Gate"), []);
  const a = { ...at("a", [option("Next", { id: "x", targetId: "b" }), option("Out", { id: "y", targetId: "z" })]), check: gate };
  const b = at("b", [option("Back", { id: "p", targetId: "a", condition: { kind: "check", checkId: gate.id, result: "failed" } })]);
  const [copyA, copyB] = copyPassagesContents([a, b], new Map([["a", "A2"], ["b", "B2"]]), ["gate"]);
  expect(copyA.options.map(({ targetId }) => targetId)).toEqual(["B2", "z"]);
  expect(copyB.options[0]).toMatchObject({ targetId: "A2", condition: { checkId: copyA.check!.id } });
  expect(copyA.check).toMatchObject({ name: "gate2" });
  expect(copyA.check!.id).not.toBe(gate.id);
});

it("links either outcome", () => {
  const checked = option("Go", { targetId: "a", check: newCheck(passage([]), option("Go"), []) });
  const linked = (from: ResponseOption, failure: boolean) => relink(passage([from]), { optionId: "o", failure }, "b").options[0];
  expect(linked(checked, false)).toMatchObject({ targetId: "b", check: { failureTargetId: null } });
  expect(linked(checked, true)).toMatchObject({ targetId: "a", check: { failureTargetId: "b" } });
  // Someone else removed the Check meanwhile.
  expect(linked(option("Go"), true)).toEqual(option("Go"));
});

it("links the failure of a Passage's own, which the writer has to choose again once it's unlinked", () => {
  const checked = { ...passage([]), check: newCheck(passage([]), undefined, []) };
  expect(checked.check).toMatchObject({ passive: true });
  expect(checked.check).not.toHaveProperty("failureTargetId");
  const linked = relink(checked, { failure: true }, "b");
  expect(linked.check?.failureTargetId).toBe("b");
  expect(relink(linked, { failure: true }, null).check?.failureTargetId).toBeUndefined();
  expect(relink(passage([]), { failure: true }, "b")).toEqual(passage([]));
});

it("links the success of a Passage's own Check, which goes back to none when it's unlinked", () => {
  const checked = { ...passage([]), check: newCheck(passage([]), undefined, []) };
  const linked = relink(checked, { failure: false }, "b");
  expect(linked.check).toMatchObject({ successTargetId: "b" });
  expect(relink(linked, { failure: false }, null).check?.successTargetId).toBeUndefined();
  // The failure stays where it was.
  expect(relink(relink(checked, { failure: true }, "c"), { failure: false }, "b").check).toMatchObject({ failureTargetId: "c", successTargetId: "b" });
});

it("links a Passage itself, apart from its own Check", () => {
  const checked = { ...passage([]), check: newCheck(passage([]), undefined, []) };
  const linked = relink(checked, { optionId: NEXT, failure: false }, "b");
  expect(linked).toEqual({ ...checked, targetId: "b" });
  expect(relink(linked, { optionId: NEXT, failure: false }, null).targetId).toBeUndefined();
});

it("leads the first Response Option where the Passage led by itself", () => {
  const first = withNewOption({ ...passage([]), targetId: "b" });
  expect([first.targetId, first.options.map(({ targetId }) => targetId)]).toEqual(["b", ["b"]]);
  expect(withNewOption(first).options.map(({ targetId }) => targetId)).toEqual(["b", null]);
  expect(withNewOption(passage([])).options[0].targetId).toBeNull();
});
