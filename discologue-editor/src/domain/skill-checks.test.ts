import { describe, expect, it } from "vitest";
import type { PassageNode, ResponseOption } from "./schema";
import { checkNames, copyOptions, freeName, nameInCode, newCheck, relink } from "./skill-checks";

const option = (text: string, change: Partial<ResponseOption> = {}): ResponseOption =>
  ({ id: "o", text, targetId: null, mutations: [], signals: [], ...change });
const passage = (options: ResponseOption[], title = ""): PassageNode =>
  ({ id: "a", title, voiceId: null, text: "", position: { x: 0, y: 0 }, options });

describe("a Skill Check's name", () => {
  it("comes from what the player says", () => {
    const named = (text: string, title = "The gate", taken: string[] = []) => newCheck(option(text), passage([], title), taken).name;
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
    const original = option("Go", { check: newCheck(option("Go"), passage([]), []) });
    const nodes = [passage([original, option("Stay")])];
    expect(checkNames(nodes)).toEqual(["go"]);
    expect(checkNames(nodes, original.check!.id)).toEqual([]);
    const copies = copyOptions(passage([original, original, option("Stay")]), "b", checkNames(nodes));
    expect(copies.map(({ check }) => check?.name)).toEqual(["go2", "go3", undefined]);
    const ids = [original, ...copies.slice(0, 2)].flatMap(({ id, check }) => [id, check!.id]);
    expect(new Set(ids).size).toBe(6);
  });
});

it("leads a copy back to itself where the original led back to itself", () => {
  const again = option("Again", { targetId: "a", check: { ...newCheck(option("Again"), passage([]), []), failureTargetId: "a" } });
  const copies = copyOptions(passage([again, option("On", { targetId: "z" })]), "b", []);
  expect(copies.map(({ targetId, check }) => [targetId, check?.failureTargetId])).toEqual([["b", "b"], ["z", undefined]]);
});

it("links either outcome", () => {
  const checked = option("Go", { targetId: "a", check: newCheck(option("Go"), passage([]), []) });
  expect(relink(checked, false, "b")).toMatchObject({ targetId: "b", check: { failureTargetId: null } });
  expect(relink(checked, true, "b")).toMatchObject({ targetId: "a", check: { failureTargetId: "b" } });
  // Someone else removed the Skill Check meanwhile.
  expect(relink(option("Go"), true, "b")).toEqual(option("Go"));
});
