// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import type { ConversationGraph, ResponseOption, Check } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { BEGINNING, type Playthrough } from "~/playtest/rules";
import { loadRules } from "~/playtest/testing";
import { PlaytestPanel } from "./PlaytestPanel";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const { answer, choose, look, setLocked } = await loadRules();

const nothing = { mutations: [], signals: [] };
const voices = [{ id: "v", name: "Reasoning", identifier: "reasoning", color: "#5cb0d6" }];
const at = { voiceId: null, text: "", position: { x: 0, y: 0 } };

it("says how a Check went as the button says", () => {
  const option: ResponseOption = {
    id: "o", text: "Go", targetId: null, ...nothing,
    check: { id: "c", name: "try", voiceId: "v", difficulty: 1, success: nothing, failure: nothing, failureTargetId: null },
  };
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH, startNodeId: "a", voices, nodes: [{ id: "a", title: "a", ...at, options: [option] }],
  };
  const play = choose(BEGINNING, graph, "o", 0) as Playthrough;
  const answers: unknown[] = [];
  const stop = render(() => (
    <PlaytestPanel
      graph={graph} path={play.path} now={look(play, graph)} bindings={DEFAULT_BINDINGS}
      onChoose={() => {}} onAnswer={(...answer) => answers.push(answer)} onSetLocked={() => {}} onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
    />
  ), document.body);
  flush();
  for (const name of ["Success", "Failure"]) {
    [...document.querySelectorAll("button")].find((button) => button.textContent!.trim() === name)!.click();
  }
  expect(answers).toEqual([["c", true], ["c", false]]);
  stop();
});

it("says what a Passive Check decides, and what became of it", () => {
  const check = (id: string, change: Partial<Check> = {}): Check =>
    ({ id, name: id, passive: true, voiceId: "v", difficulty: 1, success: nothing, failure: nothing, failureTargetId: "a", ...change });
  const option: ResponseOption = { id: "o", text: "Go", targetId: null, ...nothing, check: check("notice") };
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH, startNodeId: "blank", voices,
    nodes: [
      { id: "blank", title: "Blank", ...at, check: check("shut"), options: [] },
      { id: "a", title: "Gate", ...at, check: check("enter"), options: [option] },
    ],
  };
  const shown = (...answers: [string, boolean][]) => {
    const start: Playthrough = { ...BEGINNING, locked: ["shut"] };
    const play = answers.reduce((now, [id, succeeded]) => answer(now, graph, id, succeeded, 0) as Playthrough, start);
    const stop = render(() => (
      <PlaytestPanel
        graph={graph} path={play.path} now={look(play, graph)} bindings={DEFAULT_BINDINGS}
        onChoose={() => {}} onAnswer={() => {}} onSetLocked={() => {}} onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
      />
    ), document.body);
    flush();
    const text = document.body.textContent!;
    const [jump] = document.querySelector<HTMLSelectElement>("#playtest-jump")!.selectedOptions;
    stop();
    return `${text} Jump: ${jump.text}.`;
  };
  expect(shown()).toContain("Passive Check");
  expect(shown()).toContain("Jump: Not there yet.");
  expect(shown()).toContain("Decides whether “Gate” is shown.");
  expect(shown()).toContain("this Check can’t be attempted: shut");
  expect(shown(["enter", true])).toContain("Decides whether “Go” can be chosen in “Gate”.");
  expect(shown(["enter", true])).toContain("1: Successbefore “Gate”");
  expect(shown(["enter", true], ["notice", false])).toContain("Locked: its Check failed");
  expect(shown(["enter", false])).toContain("led round to a Passage that was already passed over");
});

it("shows a Check without a Voice by its name", () => {
  const option: ResponseOption = {
    id: "o", text: "Go", targetId: null, ...nothing,
    check: { id: "c", name: "try", voiceId: null, difficulty: 3, success: nothing, failure: nothing, failureTargetId: null },
  };
  const graph: ConversationGraph = { ...EMPTY_GRAPH, startNodeId: "a", voices, nodes: [{ id: "a", title: "a", ...at, options: [option] }] };
  const [play, setPlay] = createSignal(BEGINNING);
  const stop = render(() => (
    <PlaytestPanel
      graph={graph} path={play().path} now={look(play(), graph)} bindings={DEFAULT_BINDINGS}
      onChoose={() => {}} onAnswer={() => {}} onSetLocked={() => {}} onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
    />
  ), document.body);
  setPlay(choose(play(), graph, "o", 0) as Playthrough);
  flush();
  expect(document.querySelector("[aria-label=Check]")!.textContent).toMatch(/^Checktry · 3/);
  setPlay(answer(play(), graph, "c", true, 0) as Playthrough);
  flush();
  expect(document.body.textContent).toContain("try3: Success");
  stop();
});

it("shows which Checks are locked, and unlocks and locks them", () => {
  const check = (id: string, change: Partial<Check> = {}): Check =>
    ({ id, name: id, voiceId: "v", difficulty: 1, success: nothing, failure: nothing, failureTargetId: "a", ...change });
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH, startNodeId: "cellar", voices,
    nodes: [
      { id: "cellar", title: "Cellar", ...at, check: check("enter", { passive: true }), options: [] },
      { id: "a", title: "Gate", ...at, options: [{ id: "o", text: "Go", targetId: null, ...nothing, check: check("sway") }, { id: "p", text: "Leave", targetId: null, ...nothing }] },
    ],
  };
  const [play, setPlay] = createSignal<Playthrough>({ ...BEGINNING, locked: ["enter", "sway"] });
  const stop = render(() => (
    <PlaytestPanel
      graph={graph} path={play().path} now={look(play(), graph)} bindings={DEFAULT_BINDINGS}
      onChoose={() => {}} onAnswer={() => {}} onSetLocked={(id, locked) => { setPlay((now) => setLocked(now, graph, id, locked)); }}
      onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
    />
  ), document.body);
  flush();
  const text = () => document.body.textContent!;
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name)!;
  const press = (name: string) => { button(name).click(); flush(); };
  expect(text()).toContain("this Check can’t be attempted: enter");
  expect(text()).toContain("Locked: its Check is locked");

  press("Unlock the Check sway");
  expect(look(play(), graph).choices[0].availability.passed).toBe(true);
  expect(button("Unlock the Check sway")).toBeUndefined();

  press("1 locked");
  expect(text()).toContain("Reasoning · not attempted");
  expect(["enter", "sway"].map((name) => button(`Check Lock of ${name}`).getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  press("Check Lock of sway");
  press("Check Lock of enter");
  expect(play().locked).toEqual(["sway"]);
  expect(text()).toContain("Locked: its Check is locked");
  stop();
});

it("shows the Alternate that a Passage arrived with, here and in the transcript", () => {
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH, startNodeId: "a", voices,
    stateVariables: [{ id: "1", name: "met", type: "boolean", scope: "global", defaultValue: true }],
    nodes: [{
      id: "a", title: "Hub", ...at, text: "Who are you?", options: [{ id: "o", text: "Wait", targetId: "a", ...nothing }],
      alternates: [
        { id: "1", text: "Unfinished" },
        { id: "2", text: "You again.", condition: { kind: "compare", variableId: "1", op: "eq", value: true } },
      ],
    }],
  };
  const shown = (play: Playthrough) => {
    const stop = render(() => (
      <PlaytestPanel
        graph={graph} path={play.path} now={look(play, graph)} bindings={DEFAULT_BINDINGS}
        onChoose={() => {}} onAnswer={() => {}} onSetLocked={() => {}} onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
      />
    ), document.body);
    flush();
    const now = document.querySelector("[data-testid=playtest-now]")!.textContent!;
    const all = document.body.textContent!;
    stop();
    return { now, all };
  };
  expect(shown(BEGINNING).now).toContain("Alternate 2You again.");
  const { all } = shown(choose(BEGINNING, graph, "o", 0) as Playthrough);
  expect(all.match(/You again\./g)).toHaveLength(2);
  expect(all).not.toContain("Who are you?");
});
