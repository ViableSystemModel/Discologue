// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { type ConditionExpr, type References, buildVariableMap } from "~/domain/schema";
import { ConditionBuilder } from "./ConditionBuilder";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

// Their ids come from different places, so they can be the same.
const variables = buildVariableMap({ voices: [], stateVariables: [{ id: "1", name: "trust", type: "number", scope: "global", defaultValue: 0 }] });
const checks: References["checks"] = new Map([
  ["1", { id: "1", name: "sway", skillName: "Rhetoric" }], ["2", { id: "2", name: "charm" }], ["3", { id: "3", name: "old", deleted: true }],
]);

const [condition, setCondition] = createSignal<ConditionExpr>();
let stop: () => void;
const show = (known: References) => {
  setCondition(undefined);
  flush();
  stop = render(() => <ConditionBuilder condition={condition()} known={known} onChange={(next) => { setCondition(next); }} />, document.body);
  flush();
};
afterEach(() => { stop(); document.body.innerHTML = ""; });

const select = (label: string) => document.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
const picker = () => select("State Variable or Skill Check");
const press = (name: string) => { [...document.querySelectorAll("button")].find((each) => each.textContent!.trim() === name)!.click(); flush(); };
const pick = (from: HTMLSelectElement, name: string) => {
  from.value = [...from.options].find((each) => each.text === name)!.value;
  from.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
};
const rules = () => { const now = condition(); return now?.kind === "group" ? now.rules : []; };

it("compares a State Variable or the result of a Skill Check, whichever is picked", () => {
  show({ variables, checks });
  press("+ if");
  expect(rules()).toEqual([{ kind: "compare", variableId: "1", op: "eq", value: 0 }]);
  expect([...picker().options].map((each) => each.text)).toEqual(["trust (num)", "sway (Rhetoric)", "charm (no skill)"]);

  const before = picker();
  pick(picker(), "sway (Rhetoric)");
  expect(rules()).toEqual([{ kind: "check", checkId: "1", result: "succeeded" }]);
  expect(picker().selectedOptions[0].text).toBe("sway (Rhetoric)");
  // So whoever got there with the keyboard can go on from there.
  expect(picker()).toBe(before);
  pick(select("Latest result"), "not attempted");
  pick(picker(), "charm (no skill)");
  expect(rules()).toEqual([{ kind: "check", checkId: "2", result: "notAttempted" }]);
  expect(document.body.textContent).toContain("IF charm not attempted");

  pick(picker(), "trust (num)");
  expect(rules()).toEqual([{ kind: "compare", variableId: "1", op: "eq", value: 0 }]);
  expect(select("Latest result")).toBeNull();
});

it("begins with a Skill Check where there are no State Variables", () => {
  show({ variables: new Map(), checks });
  press("+ if");
  press("rule");
  expect(rules()).toEqual([1, 2].map(() => ({ kind: "check", checkId: "1", result: "succeeded" })));
});

it("still shows a deleted Skill Check, which can't be picked again", () => {
  show({ variables, checks });
  setCondition({ kind: "check", checkId: "3", result: "failed" });
  flush();
  expect(picker().selectedOptions[0].text).toBe("old (deleted)");
  pick(picker(), "sway (Rhetoric)");
  expect(rules()).toEqual([{ kind: "check", checkId: "1", result: "failed" }]);
  expect([...picker().options].map((each) => each.text)).not.toContain("old (deleted)");
});
