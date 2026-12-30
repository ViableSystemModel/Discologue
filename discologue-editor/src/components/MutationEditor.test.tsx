// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { type References, type StateMutation, buildVariableMap } from "~/domain/schema";
import { MutationEditor } from "./MutationEditor";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const known: References = {
  variables: buildVariableMap({ voices: [], stateVariables: [{ id: "1", name: "trust", type: "number", scope: "global", defaultValue: 0 }] }),
  checks: new Map([["1", { id: "1", name: "sway", skillName: "Rhetoric" }], ["2", { id: "2", name: "charm" }]]),
};

let stop: () => void;
afterEach(() => { stop(); document.body.innerHTML = ""; });

const select = (label: string) => document.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
const pick = (label: string, name: string) => {
  select(label).value = [...select(label).options].find((each) => each.text === name)!.value;
  select(label).dispatchEvent(new Event("change", { bubbles: true }));
  flush();
};

it("changes a State Variable or locks a Skill Check, whichever is picked", () => {
  const [mutations, setMutations] = createSignal<ReadonlyArray<StateMutation>>([{ id: "a", variableId: "1", op: "increment", value: 2 }]);
  stop = render(() => <MutationEditor mutations={mutations()} known={known} onChange={(next) => { setMutations(next); }} />, document.body);
  flush();

  pick("State Variable or Skill Check", "sway (Rhetoric)");
  expect(mutations()).toEqual([{ id: "a", op: "lock", checkId: "1" }]);
  expect(select("How it changes")).toBeNull();
  pick("What it does to the Skill Check", "unlock");
  pick("State Variable or Skill Check", "charm (no skill)");
  expect(mutations()).toEqual([{ id: "a", op: "unlock", checkId: "2" }]);
  pick("State Variable or Skill Check", "trust (num)");
  expect(mutations()).toEqual([{ id: "a", variableId: "1", op: "set", value: 0 }]);
  expect(select("What it does to the Skill Check")).toBeNull();
});
