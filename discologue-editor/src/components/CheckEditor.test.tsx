// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ConversationGraph, type ResponseOption, type Check, buildReferences } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { CheckEditor } from "./CheckEditor";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const plain: ResponseOption = { id: "o", text: "Talk your way in", targetId: "b", mutations: [], signals: [] };
const [option, setOption] = createSignal<ResponseOption>(plain);
/** That of the Passage itself. */
const [own, setOwn] = createSignal<Check>();
const graph = (): ConversationGraph => ({
  ...EMPTY_GRAPH,
  nodes: ["a", "b", "c"].map((id) => ({
    id, title: id, voiceId: null, text: "", position: { x: 0, y: 0 }, ...(id === "a" ? { check: own(), options: [option()] } : { options: [] }),
  })),
  voices: [
    { id: "7", name: "Persuasion", identifier: "persuasion", color: "#5cb0d6" },
    { id: "8", name: "Reasoning", identifier: "reasoning", color: "#5cb0d6", deleted: true },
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

const shared = { onSelectNode: () => {}, placeOf: () => undefined, presence: [], onPlace: () => {} };
beforeEach(() => {
  setOption(plain);
  setOwn(undefined);
  flush();
  stop = render(() => (
    <CheckEditor
      {...shared} graph={graph()} passage={graph().nodes[0]} option={option()} known={buildReferences(graph())}
      onChange={(update) => { setOption({ ...option(), check: update(option().check) }); }}
      onOptionChange={(change) => { setOption({ ...option(), ...change }); }}
    />
  ), document.body);
  flush();
});
afterEach(() => { stop(); document.body.innerHTML = ""; });
const showOwn = () => {
  stop();
  stop = render(() => (
    <CheckEditor
      {...shared} graph={graph()} passage={graph().nodes[0]} known={buildReferences(graph())}
      onChange={(update) => { setOwn(update(own())); }}
    />
  ), document.body);
  flush();
};

it("adds one, which can have a Voice, and keeps one that's deleted", () => {
  press("+ check");
  expect(option()).toMatchObject({ targetId: "b", check: { name: "talk_your_way_in", voiceId: null, difficulty: 10, failureTargetId: null } });
  const voice = () => field<HTMLSelectElement>("Voice");
  const shown = () => voice().selectedOptions[0].text;
  expect(shown()).toBe("— None —");
  fill(voice(), "7", "change");
  expect(option().check!.voiceId).toBe("7");
  fill(voice(), "", "change");
  expect(option().check!.voiceId).toBeNull();

  setOption({ ...option(), check: { ...option().check!, voiceId: "8" } });
  flush();
  expect(shown()).toBe("Reasoning (deleted)");

  // Success keeps leading where the Response Option did, and so does the option without it.
  press("Remove Check");
  expect(option()).toEqual({ ...plain, check: undefined });
});

it("changes what follows success and failure", () => {
  press("+ check");
  fill(find("[aria-label='Passage that success leads to']"), "c", "change");
  fill(find("[aria-label='Passage that failure leads to']"), "b", "change");
  expect(option()).toMatchObject({ targetId: "c", check: { failureTargetId: "b" } });

  press("+ state or lock", find("[aria-label=Failure]"));
  press("+ state or lock", find("[aria-label=Success]"));
  expect(option().mutations).toEqual([]);
  expect(option().check).toMatchObject({ success: { mutations: [{ variableId: "1" }] }, failure: { mutations: [{ variableId: "1" }] } });
});

it("tidies a name, and never empties the difficulty", () => {
  press("+ check");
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
  // On the way to -0.5.
  fill(difficulty, "-0", "input");
  expect(difficulty.value).toBe("-0");
  fill(difficulty, "-0.5", "input");
  expect([option().check!.difficulty, difficulty.value]).toEqual([-0.5, "-0.5"]);
});

it("becomes Passive and Active again without losing anything", () => {
  press("+ check");
  fill(find("[aria-label='Passage that failure leads to']"), "c", "change");
  const active = option();
  press("Passive");
  expect(option()).toEqual({ ...active, check: { ...active.check, passive: true } });
  // Neither outcome leads anywhere, and what players see when it fails is up to the writer.
  expect(find("[aria-label='Passage that success leads to']")).toBeNull();
  expect(find("[aria-label='Passage that failure leads to']")).toBeNull();
  expect(text()).toContain("Players can’t choose the option, which is Locked.");
  setOption({ ...option(), hideWhenUnmet: true });
  flush();
  expect(text()).toContain("which is Hidden.");
  press("Active");
  expect(option()).toEqual({ ...active, hideWhenUnmet: true, check: { ...active.check, passive: undefined } });
});

it("can be Once Only, and says what that means for a Passive one", () => {
  press("+ check");
  const once = () => field<HTMLInputElement>("Once Only");
  expect(once().checked).toBe(false);
  once().click();
  flush();
  expect(option().check).toMatchObject({ onceOnly: true });
  expect(text()).not.toContain("without knowing");
  press("Passive");
  expect(text()).toContain("players may use up its only attempt without knowing");
  expect(once().checked).toBe(true);
  once().click();
  flush();
  expect(option().check!.onceOnly).toBeUndefined();
  expect(text()).not.toContain("without knowing");
});

it("locks and unlocks Checks as easily as it sets State Variables", () => {
  press("+ check");
  const success = () => find("[aria-label=Success]");
  const picker = () => success().querySelector<HTMLSelectElement>("[aria-label='State Variable or Check']")!;
  const pick = (name: string) => fill(picker(), [...picker().options].find((each) => each.text.startsWith(name))!.value, "change");
  const mutations = () => option().check!.success.mutations;
  press("+ state or lock", success());
  const [{ id }] = mutations();
  pick("talk_your_way_in");
  expect(mutations()).toEqual([{ id, checkId: option().check!.id, op: "lock" }]);
  expect(picker().selectedOptions[0].text).toBe("talk_your_way_in");
  fill(success().querySelector<HTMLSelectElement>("[aria-label='What it does to the Check']")!, "unlock", "change");
  expect(mutations()).toEqual([{ id, checkId: option().check!.id, op: "unlock" }]);
  pick("trust");
  expect(mutations()).toEqual([{ id, variableId: "1", op: "set", value: 0 }]);
});

it("asks where failure leads on a Passage, until someone chooses", () => {
  showOwn();
  press("+ check");
  expect(own()).toMatchObject({ name: "a", passive: true });
  expect(own()!.failureTargetId).toBeUndefined();
  expect(button("Active")).toBeUndefined();
  const leads = find<HTMLSelectElement>("[aria-label='Passage that failure leads to']");
  expect([leads.value, leads.options[0].text]).toEqual(["", "— Choose where this leads —"]);

  fill(leads, "b", "change");
  expect(own()!.failureTargetId).toBe("b");
  fill(leads, "end", "change");
  expect(own()!.failureTargetId).toBeNull();
  expect([leads.value, leads.options[0].text]).toEqual(["end", "— None (end conversation) —"]);
  press("Remove Check");
  expect(own()).toBeUndefined();
});
