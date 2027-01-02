// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { ConversationGraph } from "~/domain/schema";
import { branch, check, effect, graphOf, option, options, passage } from "~/domain/testing";
import { DEFAULT_BINDINGS } from "~/input/bindings";
import { type Playthrough, beginning, goBack } from "~/playtest/rules";
import { loadRules } from "~/playtest/testing";
import { PlaytestPanel } from "./PlaytestPanel";

// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));

const { answer, choose, look, proceed, setLocked } = await loadRules();
const voices = [{ id: "v", name: "Reasoning", identifier: "reasoning", color: "#5cb0d6" }];

let stop = () => {};
afterEach(() => stop());
/** Plays along with what's pressed. */
const play = (graph: ConversationGraph) => {
  const [play, setPlay] = createSignal<Playthrough>(beginning(0));
  const step = (next: Playthrough | { refused: string }) => { if (!("refused" in next)) setPlay(next); };
  const selected: string[] = [];
  stop = render(() => (
    <PlaytestPanel
      graph={graph} now={look(play(), graph)} canGoBack={play().path.length > 0} bindings={DEFAULT_BINDINGS}
      onChoose={(id) => step(choose(play(), graph, id, 0))} onAnswer={(id, succeeded) => step(answer(play(), graph, id, succeeded, 0))}
      onSetLocked={(id, locked) => step(setLocked(play(), graph, id, locked))} onGoBackTo={(at) => step(goBack(play(), at))}
      onPlayFrom={() => {}} onSelect={(id) => selected.push(id)}
      onAction={(action) => { if (action === "continueConversation") step(proceed(play(), graph, 0)); else if (action === "undoChoice") step(goBack(play())); }}
    />
  ), document.body);
  flush();
  return { selected, now: () => look(play(), graph) };
};
const button = (name: string) => [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name);
const press = (name: string) => { button(name)!.click(); flush(); };
const choice = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=playtest-now] button")].find((each) => each.textContent!.includes(text));
const tape = () => [...document.querySelector("[data-testid=playtest-tape]")!.children].map((entry) => entry.textContent!.trim());
const now = () => document.querySelector("[data-testid=playtest-now]")!.textContent!;

it("keeps everything that happened in order, and goes back to before any of it", () => {
  const graph = {
    ...graphOf("a",
      passage("a", "o", { text: "Who goes there?", voiceId: "v" }), options("o", option("1", "k", { text: "Me" }), option("2")),
      check("k", "won", "r", { code: "sway", difficulty: 3, voiceId: "v" }), branch("r", "lost", { id: "c", next: null }),
      { ...effect("won", "b"), signals: [{ id: "s", name: "horn", fields: [] }] }, passage("b", null, { text: "Pass." }), passage("lost", "o", { text: "No." }),
    ), voices,
  };
  const { selected } = play(graph);
  expect(tape()).toEqual(["REReasoningWho goes there?"]);
  choice("Me")!.click();
  flush();
  expect(document.querySelector("[aria-label=Check]")!.textContent).toMatch(/Reasoning · 3sway/);
  press("Failure");
  expect(tape()).toEqual(["REReasoningWho goes there?", "Me", "Reasoning3: Failure", "· otherwise", "?No VoiceNo."]);
  choice("Me")!.click();
  flush();
  press("Success");
  expect(tape().slice(-4)).toEqual(["Me", "Reasoning3: Success", "horn", "?No VoicePass."]);
  expect(now()).toContain("End of conversation");

  // The first answer, which takes everything after it along.
  (document.querySelector("[data-testid=playtest-tape]")!.children[1] as HTMLElement).click();
  flush();
  expect(tape()).toEqual(["REReasoningWho goes there?"]);
  (document.querySelector("[data-testid=playtest-tape]")!.children[0] as HTMLElement).click();
  expect(selected).toEqual(["a"]);
});

it("says why an answer can't be chosen, and only shows hidden ones when asked", () => {
  const isReady = { kind: "compare" as const, variableId: "1", op: "eq" as const, value: true };
  play({
    ...graphOf("o", options("o", option("1", null, { text: "Leave" }), option("2", null, { text: "Secret", condition: isReady, hideWhenUnmet: true }), option("3", null, { text: "Ready", condition: isReady }))),
    stateVariables: [{ id: "1", name: "ready", type: "boolean", scope: "global", defaultValue: false }],
  });
  expect(now()).toMatch(/1\.Leave3\.ReadyLocked: ready is false/);
  expect(choice("Ready")!.disabled).toBe(true);
  press("1 hidden");
  expect(now()).toMatch(/2\.SecretHidden: ready is false/);
});

it("shows which Checks are locked, and unlocks and locks them", () => {
  const graph = { ...graphOf("o", options("o", option("1", "sway", { text: "Go" }), option("2", null, { text: "Leave" })), check("sway", null, null, { voiceId: "v" }), check("enter")), voices };
  const { now: look } = play(graph);
  press("0 locked");
  expect(document.querySelector("[aria-label=Checks]")!.textContent).toContain("Reasoning · not attempted");
  press("Check Lock of sway");
  press("Check Lock of enter");
  expect(look().locked).toEqual(["enter", "sway"]);
  expect(now()).toContain("Locked: sway is locked");
  press("Unlock the Check sway");
  expect(look().choices[0].isAvailable).toBe(true);
  expect(button("Unlock the Check sway")).toBeUndefined();
});

it("says what players don't notice of a secret Check", () => {
  play(graphOf("o", options("o", option("1", "k", { text: "Look" })), check("k", "o", "o", { code: "spot", difficulty: 3, secret: true })));
  // Nothing tells them that it takes one, and a Check Lock doesn't either.
  expect(choice("Look")!.textContent).toBe("1.Look");
  press("0 locked");
  press("Check Lock of spot");
  expect(choice("Look")!.disabled).toBe(false);
  press("Check Lock of spot");
  choice("Look")!.click();
  flush();
  expect(document.querySelector("[aria-label=Check]")!.textContent).toContain("Secret Check");
  press("Failure");
  expect(tape().at(-1)).toBe("spot3: Failure Players don’t notice");
  choice("Look")!.click();
  flush();
  press("Success");
  expect(tape().at(-1)).toBe("spot3: Success");
});

it("says when the player can't go on, and shows every answer then", () => {
  const graph = graphOf("o", options("o", option("1", "k", { text: "Go", hideWhenUnmet: true })), check("k", "o", "o", { onceOnly: true }));
  play(graph);
  choice("Go")!.click();
  flush();
  press("Success");
  expect(now()).toMatch(/The player can’t go on from here.*1\.Go.*Hidden: k is Once Only/);
  press("Back");
  expect(now()).toContain("In the game, this is up to the game’s own rules.");
});
