import { describe, expect, it } from "vitest";
import {
  buildVariableMap,
  formatCondition,
  validateCondition,
  type CompareOp,
  type CheckOutcome,
  type ConditionExpr,
  type References,
  type StateValue,
  type StateVariable,
} from "./schema";
import { type Script, BEGINNING } from "../playtest/rules";
import { loadRules } from "../playtest/testing";

const stateVariables: StateVariable[] = [
  { id: "1", name: "trust", type: "number", scope: "character", voiceId: "7", defaultValue: 2 },
  { id: "2", name: "name", type: "string", scope: "conversation", defaultValue: "Mara" },
  { id: "3", name: "mood", type: "enum", scope: "global", defaultValue: "calm", enumValues: ["calm", "tense"] },
  { id: "4", name: "gone", type: "boolean", scope: "global", defaultValue: true, deleted: "itself" },
  { id: "5", name: "trust", type: "number", scope: "character", voiceId: "8", defaultValue: 0, deleted: "voice" },
];
const voices = [{ id: "7", name: "Ivo", identifier: "ivo", color: "#5cb0d6" }, { id: "8", name: "Mara", identifier: "mara", color: "#5cb0d6", deleted: true }];
const known: References = {
  variables: buildVariableMap({ stateVariables, voices }),
  checks: new Map([["1", { id: "1", name: "sway" }], ["4", { id: "4", name: "charm", deleted: true }]]),
};

const compare = (variableId: string | null, op: CompareOp, value: StateValue): ConditionExpr =>
  ({ kind: "compare", variableId, op, value });
const all = (...rules: ConditionExpr[]): ConditionExpr => ({ kind: "group", logic: "and", negate: false, rules });
const any = (...rules: ConditionExpr[]): ConditionExpr => ({ kind: "group", logic: "or", negate: false, rules });
const not = (...rules: ConditionExpr[]): ConditionExpr => ({ kind: "group", logic: "and", negate: true, rules });
const went = (checkId: string, result: CheckOutcome): ConditionExpr => ({ kind: "check", checkId, result });

const { look } = await loadRules();
const nothing = { mutations: [], signals: [] };
/** Whether a Response Option with this Condition can be chosen. */
const evaluate = (condition: ConditionExpr, values = {}, results = {}) => {
  const checks = [["1", "sway"], ["2", "other"]].map(([id, name]) =>
    ({ id, text: "", targetId: null, ...nothing, check: { id, name, voiceId: "7", difficulty: 1, success: nothing, failure: nothing } }));
  const option = { id: "o", text: "", targetId: null, ...nothing, condition };
  const script: Script = {
    startNodeId: "a", stateVariables, voices, deletedChecks: [{ id: "4", name: "charm" }],
    nodes: [{ id: "a", title: "", voiceId: null, text: "", position: { x: 0, y: 0 }, options: [option, ...checks] }],
  };
  return look({ ...BEGINNING, values, results }, script).choices[0].availability;
};
const passes = (expr: ConditionExpr, values = {}, results = {}) => evaluate(expr, values, results).passed;
const reasonFor = (expr: ConditionExpr, results = {}) => evaluate(expr, {}, results).reason;

describe("Conditions", () => {
  it("use current values, and defaults where there are none", () => {
    expect(passes(compare("1", "gte", 3), { 1: 4 })).toBe(true);
    expect(evaluate(compare("1", "gte", 3))).toEqual({
      passed: false, reason: "ivo.trust is 2 (need >= 3)",
    });
  });

  it("can nest groups and negate them", () => {
    const expr = all(compare("1", "gt", 1), any(compare("2", "eq", "Ana"), not(compare("3", "eq", "tense"))));
    expect(formatCondition(expr, known)).toBe('ivo.trust > 1 AND (name == "Ana" OR NOT (mood == "tense"))');
    expect(passes(expr)).toBe(true);
    expect(passes(expr, { 3: "tense" })).toBe(false);
    expect(passes(expr, { 3: "tense", 2: "Ana" })).toBe(true);
    expect(passes(expr, { 1: 1 })).toBe(false);
  });

  it("use the latest results of Checks", () => {
    const outcomes: CheckOutcome[] = ["notAttempted", "succeeded", "failed"];
    const met = (results: Record<string, boolean>) => outcomes.filter((outcome) => passes(went("1", outcome), {}, results));
    expect([met({}), met({ 1: true }), met({ 1: false }), met({ 2: true })]).toEqual([["notAttempted"], ["succeeded"], ["failed"], ["notAttempted"]]);
    expect(passes(not(went("1", "succeeded")))).toBe(true);
    expect(formatCondition(any(went("1", "notAttempted"), not(went("4", "failed"))), known))
      .toBe("sway not attempted OR NOT (charm (deleted) failed)");
    expect(reasonFor(went("1", "succeeded"))).toBe("sway wasn't attempted (need succeeded)");
    expect(reasonFor(went("1", "notAttempted"), { 1: false })).toBe("sway failed (need not attempted)");
  });

  it("compare text without regard to case", () => {
    expect(passes(compare("2", "eq", "MARA"))).toBe(true);
    expect(passes(compare("2", "neq", "MARA"))).toBe(false);
    expect(passes(compare("2", "contains", "aR"))).toBe(true);
  });

  it.each([
    ["an unfinished rule", compare(null, "eq", true), "missing a State Variable"],
    ["a State Variable that doesn't exist", compare("99", "eq", true), "doesn't exist"],
    ["a deleted State Variable", compare("4", "eq", true), 'deleted State Variable "gone"'],
    ["one whose Voice was deleted", compare("5", "eq", 0), 'deleted State Variable "mara.trust"'],
    ["a Check that doesn't exist", went("99", "notAttempted"), "Check that doesn't exist"],
    ["a deleted Check", went("4", "notAttempted"), 'deleted Check "charm"'],
    ["an operator that means nothing here", compare("2", "lt", "x"), "not valid"],
    ["a value of the wrong type", compare("1", "eq", "2"), "does not match"],
  ])("never pass with %s, not even negated or beside something true", (_what, rule, reason) => {
    for (const expr of [rule, not(rule), any(compare("1", "eq", 2), rule), not(all(any(rule)))]) {
      expect(evaluate(expr)).toEqual({ passed: false, reason: expect.stringContaining(reason) });
      expect(validateCondition(expr, known)).toHaveLength(1);
    }
  });

  it("point out a removed enum value, but can still be worked out", () => {
    const furious = compare("3", "eq", "furious");
    expect(validateCondition(furious, known)).toEqual([expect.objectContaining({ message: expect.stringContaining('can no longer be "furious"') })]);
    expect(passes(furious)).toBe(false);
    expect(passes(not(furious))).toBe(true);
  });
});
