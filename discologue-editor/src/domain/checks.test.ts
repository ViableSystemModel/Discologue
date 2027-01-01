import { expect, it } from "vitest";
import { freeName, isNumbered, nameInCode } from "./checks";

it("makes what someone types fit in code", () => {
  expect(["Sway", " sway the guard ", "1st", "a-b.c", "zoë", "???", ""].map(nameInCode))
    .toEqual(["Sway", "sway_the_guard", "_1st", "a_b_c", "zo_", "", ""]);
  expect(nameInCode("a".repeat(80))).toHaveLength(64);
});

it("numbers a name that's taken", () => {
  expect(freeName("Sway", ["sway"])).toBe("Sway2");
  expect(freeName("Wait", ["Wait", "wait2"])).toBe("Wait3");
  expect(freeName("room_3", ["room_3"])).toBe("room_3_2");
  expect(freeName("a".repeat(64), ["a".repeat(64)])).toBe(`${"a".repeat(56)}2`);
  expect([isNumbered("sway2", "sway"), isNumbered("sway", "sway"), isNumbered("charm2", "sway")]).toEqual([true, false, false]);
});
