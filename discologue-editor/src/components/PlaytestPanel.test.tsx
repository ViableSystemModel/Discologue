// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import type { ConversationGraph, ResponseOption } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { BEGINNING, type Playthrough, choose, look } from "~/playtest/rules";
import { PlaytestPanel } from "./PlaytestPanel";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

it("says how a Skill Check went as the button says", () => {
  const nothing = { mutations: [], signals: [] };
  const option: ResponseOption = {
    id: "o", text: "Go", targetId: null, ...nothing,
    check: { id: "c", name: "try", skillId: "v", difficulty: 1, success: nothing, failure: nothing, failureTargetId: null },
  };
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH, startNodeId: "a", voices: [{ id: "v", name: "Logic", identifier: "logic", color: "#5cb0d6" }],
    nodes: [{ id: "a", title: "a", voiceId: null, text: "", position: { x: 0, y: 0 }, options: [option] }],
  };
  const play = choose(BEGINNING, graph, "o", 0) as Playthrough;
  const answers: unknown[] = [];
  const stop = render(() => (
    <PlaytestPanel
      graph={graph} path={play.path} now={look(play, graph)} bindings={DEFAULT_BINDINGS}
      onChoose={() => {}} onAnswer={(...answer) => answers.push(answer)} onGoBackTo={() => {}} onJump={() => {}} onAction={() => {}}
    />
  ), document.body);
  flush();
  for (const name of ["Success", "Failure"]) {
    [...document.querySelectorAll("button")].find((button) => button.textContent!.trim() === name)!.click();
  }
  expect(answers).toEqual([["c", true], ["c", false]]);
  stop();
});
