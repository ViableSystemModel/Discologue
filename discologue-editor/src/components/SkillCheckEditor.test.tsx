// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ConversationGraph, type ResponseOption, buildVariableMap } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { SkillCheckEditor } from "./SkillCheckEditor";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const plain: ResponseOption = { id: "o", text: "Talk your way in", targetId: "b", mutations: [], signals: [] };
const [option, setOption] = createSignal<ResponseOption>(plain);
const graph = (): ConversationGraph => ({
  ...EMPTY_GRAPH,
  nodes: ["a", "b", "c"].map((id) => ({ id, title: id, voiceId: null, text: "", position: { x: 0, y: 0 }, options: id === "a" ? [option()] : [] })),
  voices: [
    { id: "7", name: "Rhetoric", identifier: "rhetoric", color: "#5cb0d6" },
    { id: "8", name: "Logic", identifier: "logic", color: "#5cb0d6", deleted: true },
  ],
  stateVariables: [{ id: "1", name: "trust", type: "number", scope: "global", defaultValue: 0 }],
});

let stop: () => void;
const text = () => document.body.textContent!;
const find = <Kind extends Element = HTMLElement>(selector: string) => document.querySelector<Kind>(selector)!;
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name)!;
const press = (name: string, within?: ParentNode) => { button(name, within).click(); flush(); };
const fill = (element: HTMLInputElement | HTMLSelectElement, value: string, event: "input" | "change") => {
  element.value = value;
  element.dispatchEvent(new Event(event, { bubbles: true }));
  flush();
};
const field = <Kind extends Element>(label: string) =>
  [...document.querySelectorAll("label")].find((each) => each.textContent!.trim().startsWith(label))!.querySelector("input, select") as unknown as Kind;

beforeEach(() => {
  setOption(plain);
  flush();
  stop = render(() => (
    <SkillCheckEditor
      graph={graph()} passage={graph().nodes[0]} option={option()} variables={buildVariableMap(graph())}
      onChange={(update) => { setOption(update(option())); }} onSelectNode={() => {}} placeOf={() => undefined} presence={[]} onPlace={() => {}}
    />
  ), document.body);
  flush();
});
afterEach(() => { stop(); document.body.innerHTML = ""; });

it("adds one, which says that it's unfinished until it has a skill", () => {
  press("+ skill check");
  expect(option()).toMatchObject({ targetId: "b", check: { name: "talk_your_way_in", skillId: null, difficulty: 10, failureTargetId: null } });
  expect(text()).toContain("players can’t choose the option");
  fill(field<HTMLSelectElement>("Skill"), "7", "change");
  expect(option().check!.skillId).toBe("7");
  expect(text()).not.toContain("players can’t choose the option");

  setOption({ ...option(), check: { ...option().check!, skillId: "8" } });
  flush();
  expect(text()).toContain("Logic (deleted)");
  expect(text()).toContain("players can’t choose the option");

  // Success keeps leading where the Response Option did, and so does the option without it.
  press("Remove Skill Check");
  expect(option()).toEqual({ ...plain, check: undefined });
});

it("changes what follows success and failure", () => {
  press("+ skill check");
  fill(find("[aria-label='Passage that success leads to']"), "c", "change");
  fill(find("[aria-label='Passage that failure leads to']"), "b", "change");
  expect(option()).toMatchObject({ targetId: "c", check: { failureTargetId: "b" } });

  press("+ state", find("[aria-label=Failure]"));
  press("+ state", find("[aria-label=Success]"));
  expect(option().mutations).toEqual([]);
  expect(option().check).toMatchObject({ success: { mutations: [{ variableId: "1" }] }, failure: { mutations: [{ variableId: "1" }] } });
});

it("tidies a name, and never empties the difficulty", () => {
  press("+ skill check");
  const name = field<HTMLInputElement>("Name in code");
  fill(name, " Sway the guard ", "change");
  expect([option().check!.name, name.value]).toEqual(["Sway_the_guard", "Sway_the_guard"]);
  fill(name, "???", "change");
  expect([option().check!.name, name.value]).toEqual(["Sway_the_guard", "Sway_the_guard"]);

  const difficulty = field<HTMLInputElement>("Difficulty");
  fill(difficulty, "", "input");
  expect(option().check!.difficulty).toBe(10);
  fill(difficulty, "-2.5", "input");
  expect(option().check!.difficulty).toBe(-2.5);
});
