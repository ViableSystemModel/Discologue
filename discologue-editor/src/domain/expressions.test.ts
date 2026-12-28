import { describe, expect, it } from "vitest";
import {
  evaluateCondition,
  formatCondition,
  formatScopedVarPath,
  getAllowedCompareOps,
  type ConditionExpr,
  type StateVariableDef,
} from "./expressions";

const schema: StateVariableDef[] = [
  { key: "trust", type: "number", scope: "global", defaultValue: 2 },
  { key: "name", type: "string", scope: "conversation", defaultValue: "Kim" },
];

describe("condition expressions", () => {
  it("evaluates comparisons using current state and defaults", () => {
    const compare: ConditionExpr = {
      kind: "compare", id: "c1", key: "trust", op: "gte", value: 3,
    };

    expect(evaluateCondition(compare, { trust: 4 }, new Map(schema.map((d) => [d.key, d]))).passed).toBe(true);
    expect(evaluateCondition(compare, {}, new Map(schema.map((d) => [d.key, d])))).toMatchObject({
      passed: false,
      reason: "trust is 2 (need >= 3)",
    });
  });

  it("handles nested logic, negation, and case-insensitive contains", () => {
    const expr: ConditionExpr = {
      kind: "group", id: "g1", logic: "and", negate: true, rules: [
        { kind: "compare", id: "c1", key: "name", op: "contains", value: "KIM" },
        { kind: "compare", id: "c2", key: "trust", op: "gt", value: 5 },
      ],
    };

    expect(evaluateCondition(expr, { name: "Kim", trust: 1 }, new Map(schema.map((d) => [d.key, d]))).passed).toBe(true);
    expect(formatCondition(expr)).toBe('NOT (name contains "KIM" AND trust > 5)');
  });

  it("reports unknown variables and formats scoped paths", () => {
    expect(evaluateCondition(
      { kind: "compare", id: "c", key: "missing", op: "eq", value: true },
      {}, new Map(),
    )).toEqual({ passed: false, reason: 'unknown state var "missing"' });
    expect(formatScopedVarPath({ key: "mood", type: "string", scope: "character", voiceId: "spk_kim", defaultValue: "" }, "x"))
      .toBe("char.kim.mood");
    expect(getAllowedCompareOps("string")).toContain("contains");
  });
});
