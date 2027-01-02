import { Result } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type OpenPlaytest, createEditorRuntime } from "../domain/runtime";
import type { GraphNode, ResponseOption, StateVariable, Target } from "../domain/schema";
import type { Played } from "./rules";

const position = { x: 0, y: 0 };
const passage = (id: string, next: Target = null): GraphNode => ({ kind: "passage", id, position, voiceId: "7", text: `${id}?`, next });
const option = (id: string, next: Target, change: Partial<ResponseOption> = {}): ResponseOption => ({ id, text: id, next, ...change });
const options = (id: string, ...options: ResponseOption[]): GraphNode => ({ kind: "options", id, position, options });
const check = (id: string, success: Target, failure: Target, change = {}): GraphNode =>
  ({ kind: "check", id, position, code: id, voiceId: "7", difficulty: 12, success, failure, ...change });
/** Adds to trust, and says so. */
const effect = (id: string, next: Target): GraphNode => ({
  kind: "effect", id, position, next,
  mutations: [{ id: "m", variableId: "1", op: "increment", value: 1 }], signals: [{ id: "s", name: "trusted", fields: [] }],
});
const trust: StateVariable = { id: "1", name: "trust", type: "number", scope: "global", defaultValue: 1 };
const mood: StateVariable = { id: "2", name: "mood", type: "enum", scope: "global", defaultValue: "calm", enumValues: ["calm", "tense"] };
const above = (value: number) => ({ condition: { kind: "compare" as const, variableId: "1", op: "gt" as const, value } });

/** What's asked comes back to the same Options, with another line each time. */
const script: Played = {
  start: "a",
  startPosition: position,
  nodes: [
    passage("a", "ask"), options("ask", option("name", "more"), option("try", "sway"), option("locked", "b", above(9)), option("leave", null)),
    effect("more", "b"), passage("b", "ask"), check("sway", "won", "lost"), passage("won"), passage("lost", "ask"),
  ],
  voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" }],
  stateVariables: [trust, mood],
};
const withNodes = (...nodes: GraphNode[]): Played => ({ ...script, nodes: [...script.nodes.filter(({ id }) => !nodes.some((node) => node.id === id)), ...nodes] });

describe("the playtest", () => {
  const editor = createEditorRuntime();
  afterAll(() => editor.dispose());
  let runtime: OpenPlaytest;
  beforeEach(async () => { runtime = await editor.openPlaytest(); });

  const attempt = (optionId: string, on = script) => runtime.tryPlay((playtest) => playtest.choose(on, optionId));
  const choose = (...optionIds: string[]) => optionIds.map((id) => Result.getOrThrow(attempt(id))).at(-1)!;
  const answer = (succeeded: boolean, checkId = "sway", on = script) => runtime.tryPlay((playtest) => playtest.answer(on, checkId, succeeded));
  const set = (id: string, value: string | number, on = script) => Result.getOrThrow(runtime.tryPlay((playtest) => playtest.setValue(on, id, value)));
  const setLocked = (checkId: string, locked: boolean, on = script) => runtime.play((playtest) => playtest.setLocked(on, checkId, locked));
  const back = (step?: number) => runtime.play((playtest) => playtest.goBack(step));
  const restart = () => runtime.play((playtest) => playtest.restart);
  const look = (play = back(99), on = script) => runtime.look(play, on);
  /** What the tape says, in short. */
  const tape = (on = script) => look(undefined, on).log.map((entry) =>
    entry.is === "line" || entry.is === "chosen" || entry.is === "note" ? entry.text : entry.is === "checked" ? `${entry.code} ${entry.succeeded}` : entry.name);

  it("tells of a line before what came along with it", () => {
    const along = withNodes(passage("b", "count"), effect("count", "peek"), check("peek", "won", "ask", { secret: true }));
    Result.getOrThrow(attempt("name", along));
    expect(tape(along).slice(1)).toEqual(["name", "trust +1", "trusted", "b?", "trust +1", "trusted"]);
    expect(look(undefined, along)).toMatchObject({ standing: "waiting", line: { id: "b" }, asked: { check: { id: "peek" } } });
    expect(look(Result.getOrThrow(answer(false, "peek", along)), along)).toMatchObject({ standing: "open", line: { id: "b" }, options: { id: "ask" } });
    expect(tape(along).at(-1)).toBe("peek false");

    back();
    const held = look(Result.getOrThrow(answer(true, "peek", along)), along);
    expect(held).toMatchObject({ standing: "continue", line: { id: "b" }, nodeId: "b", trail: [{ nodeId: "peek", key: "success" }] });
    const on = look(Result.getOrThrow(runtime.tryPlay((playtest) => playtest.proceed(along))), along);
    expect(on).toMatchObject({ line: { id: "won" }, ledHere: [{ checkId: "peek", succeeded: true }], trail: [{ nodeId: "peek", key: "success" }] });
  });

  it("keeps what was said, and what happened in between", () => {
    choose("name");
    expect(tape()).toEqual(["a?", "name", "trust +1", "trusted", "b?"]);
    const { log, line, options, choices, signals, trail, nodeId } = look();
    expect(log[0]).toMatchObject({ is: "line", voiceName: "Mara" });
    // The same Options, with another line.
    expect([line?.id, options?.id, nodeId, choices.map(({ option }) => option.id)]).toEqual(["b", "ask", "ask", ["name", "try", "locked", "leave"]]);
    expect(trail).toEqual([{ nodeId: "ask", key: "name" }, { nodeId: "more", key: "next" }, { nodeId: "b", key: "next" }]);
    expect(signals).toMatchObject([{ id: 1, name: "trusted", from: "1 change, trusted" }]);
    expect(Math.abs(Date.now() - signals[0].time)).toBeLessThan(5000);
  });

  it("says why a choice is refused, and changes nothing", () => {
    choose("name");
    expect(Result.getFailure(attempt("locked"))).toMatchObject({ value: { _tag: "OptionUnavailable", optionId: "locked", reason: "trust is 2 (need > 9)" } });
    expect(look().choices[2]).toMatchObject({ isAvailable: false, isHidden: false, reason: "trust is 2 (need > 9)" });
    // Such as when a second click arrives after the first one was handled.
    expect(Result.getFailure(attempt("gone"))).toMatchObject({ value: { _tag: "OptionAbsent" } });
    expect(Result.getFailure(runtime.tryPlay((playtest) => playtest.setValue(script, "2", "furious")))).toMatchObject({ value: { _tag: "ValueRefused" } });
    expect(choose("name").path).toHaveLength(2);
  });

  it("takes back the last choice, with what it changed and emitted, and goes back to an earlier point", () => {
    set("1", 5);
    const before = look();
    const first = choose("name");
    expect(look(back())).toEqual(before);
    // There's nothing left to take back.
    expect(look(back())).toEqual(before);
    choose("name", "name", "leave");
    expect(look()).toMatchObject({ standing: "ended", line: undefined, nodeId: null });
    expect(look(back(1))).toMatchObject({ values: { 1: 6 }, log: first.log });
  });

  it("clears the tape when it goes elsewhere, and everything in a new playthrough", () => {
    choose("name");
    const there = runtime.play((playtest) => playtest.startAt(script, "b"));
    expect(there.path).toEqual([]);
    expect(tape()).toEqual(["b?"]);
    runtime.play((playtest) => playtest.startAgain(script));
    expect(tape()).toEqual(["a?"]);
    expect(look()).toMatchObject({ values: { 1: 2 }, signals: [{ id: 1 }] });
    expect(look(restart())).toMatchObject({ values: { 1: 1 }, signals: [] });
  });

  it("puts values back without going anywhere", () => {
    choose("name");
    runtime.play((playtest) => playtest.resetValues(script));
    expect(look()).toMatchObject({ line: { id: "b" }, values: { 1: 1, 2: "calm" }, signals: [{ id: 1 }] });
  });

  it("doesn't bring back Signals that were cleared, and keeps only the latest", () => {
    choose("name", "name");
    runtime.play((playtest) => playtest.clearSignals(script));
    expect(look(back()).signals).toEqual([]);
    for (let i = 0; i < 90; i++) choose("name");
    expect(look().signals).toHaveLength(80);
    const atOnce = { ...script, start: "more" };
    restart();
    expect(look(undefined, atOnce).signals).toHaveLength(1);
    expect(look(runtime.play((playtest) => playtest.clearSignals(atOnce)), atOnce).signals).toEqual([]);
  });

  it("goes on from a line, and not from a choice", () => {
    const lines = withNodes(passage("b", "won"));
    const proceed = () => runtime.play((playtest) => playtest.proceed(lines));
    expect(look(proceed(), lines).line?.id).toBe("a");
    attempt("name", lines);
    expect(look(undefined, lines)).toMatchObject({ standing: "continue", options: undefined });
    expect(look(proceed(), lines)).toMatchObject({ standing: "ended", line: { id: "won" }, trail: [{ nodeId: "b", key: "next" }] });
    expect(look(back(), lines).standing).toBe("continue");
  });

  describe("with a Check", () => {
    it("waits for a result, which can be taken back to try the other", () => {
      const before = look();
      expect(before.choices[1].check?.id).toBe("sway");
      const waiting = look(choose("try"));
      expect(waiting).toMatchObject({ standing: "waiting", line: { id: "a" }, asked: { check: { id: "sway" }, voice: { name: "Mara" } }, choices: [], nodeId: "sway" });
      expect(Result.getFailure(attempt("name"))).toMatchObject({ value: { _tag: "CheckPending" } });
      expect(Result.getFailure(answer(true, "other"))).toMatchObject({ value: { _tag: "CheckNotAsked" } });

      expect(look(Result.getOrThrow(answer(true)))).toMatchObject({ line: { id: "won" }, results: { sway: true }, trail: [{ nodeId: "sway", key: "success" }] });
      expect(Result.getFailure(answer(false))).toMatchObject({ value: { _tag: "CheckNotAsked" } });
      expect(look(back())).toEqual(waiting);
      Result.getOrThrow(answer(false));
      expect(tape()).toEqual(["a?", "try", "sway false", "lost?"]);
      expect(look()).toMatchObject({ results: { sway: false }, options: { id: "ask" } });
      back();
      expect(look(back())).toEqual(before);
    });

    it("keeps waiting when its Voice is deleted or taken away, and is nowhere once the Check is", () => {
      const waiting = choose("try");
      const deleted = { ...script, voices: [{ ...script.voices[0], deleted: true }] };
      expect(look(waiting, deleted)).toMatchObject({ standing: "waiting", asked: { voice: { name: "Mara", deleted: true } } });
      const voiceless = withNodes(check("sway", "won", "lost", { voiceId: null }));
      expect(look(waiting, voiceless)).toMatchObject({ standing: "waiting", asked: { voice: undefined } });
      const without = { ...script, nodes: script.nodes.filter(({ id }) => id !== "sway") };
      expect(look(waiting, without)).toMatchObject({ standing: "missing", asked: undefined });
      expect(look(back(), without).standing).toBe("open");
    });

    it("says when a Check Lock is all that's in the way, and when unlocking wouldn't help", () => {
      expect(look(setLocked("sway", true)).choices[1]).toMatchObject({ isAvailable: false, isLockedOnly: true, reason: "sway is locked" });
      const unmet = withNodes(options("ask", option("try", "sway", above(99))));
      expect(look(undefined, unmet).choices[0]).toMatchObject({ isAvailable: false, isLockedOnly: false });
      const once = withNodes(check("sway", "won", "lost", { onceOnly: true }));
      setLocked("sway", false, once);
      attempt("try", once);
      answer(false, "sway", once);
      for (const locked of [true, false]) {
        expect(look(setLocked("sway", locked, once), once).choices[1]).toMatchObject({ isLockedOnly: false, reason: "sway is Once Only, and was attempted before" });
      }
      expect(look(runtime.play((playtest) => playtest.startAgain(once)), once).results).toEqual({ sway: false });
      expect(look(restart(), once).results).toEqual({});
    });

    it("says what it passed over, and when it came round", () => {
      const round = { ...withNodes(check("sway", "won", "sway")), start: "sway" };
      // What's asked stays asked, until the next time.
      expect(look(setLocked("sway", true, round), round).standing).toBe("waiting");
      runtime.play((playtest) => playtest.startAgain(round));
      expect(look(undefined, round)).toMatchObject({ standing: "ended", wentRound: true });
      expect(tape(round)).toEqual(["sway can’t be attempted, so it goes the way of failure"]);
    });
  });

  it("goes another way at Branches and Sequences, and says which", () => {
    const ways: Played = {
      ...withNodes(
        { kind: "branch", id: "which", position, cases: [{ id: "c", ...above(3), next: "b" }], otherwise: "turns" },
        { kind: "sequence", id: "turns", position, turns: [{ id: "first", next: "won" }, { id: "then", next: "lost" }], after: "stay" },
      ),
      start: "which",
    };
    const again = () => look(runtime.play((playtest) => playtest.startAgain(ways)), ways);
    expect(look(undefined, ways)).toMatchObject({ line: { id: "won" }, visits: { turns: 1 } });
    expect(tape(ways)).toEqual(["otherwise", "1st time", "won?"]);
    expect(again()).toMatchObject({ line: { id: "lost" }, visits: { turns: 2 }, trail: [{ nodeId: null, key: "next" }, { nodeId: "which", key: "otherwise" }, { nodeId: "turns", key: "then" }, { nodeId: "lost", key: "next" }] });
    // That decides where it goes the next time, and doesn't move anyone.
    expect(look(set("1", 4, ways), ways).line?.id).toBe("lost");
    expect(again().line?.id).toBe("b");
    expect(tape(ways)).toEqual(["if trust > 3", "b?"]);
  });

  it("plays through Stacks and portals, and points them out", () => {
    const { kind: _, position: __, ...line } = passage("b") as GraphNode & { kind: "passage" };
    const folded: Played = {
      ...script, start: "in",
      nodes: [
        ...script.nodes.filter(({ id }) => id !== "b" && id !== "more"),
        { kind: "portal", id: "in", position, exit: "out" }, { kind: "exit", id: "out", position, color: 0, next: "stack" },
        { kind: "stack", id: "stack", position, items: [{ kind: "passage", id: "b", voiceId: line.voiceId, text: line.text }], next: "ask" },
      ],
    };
    expect(look(undefined, folded)).toMatchObject({ line: { id: "b" }, options: { id: "ask" }, nodeId: "ask" });
    for (const id of ["b", "stack", "in"]) {
      expect(look(runtime.play((playtest) => playtest.startAt(folded, id)), folded).line?.id).toBe("b");
    }
    const alone = { ...folded, nodes: folded.nodes.map((node) => (node.kind === "stack" ? { ...node, next: null } : node)) };
    expect(look(undefined, alone)).toMatchObject({ standing: "ended", nodeId: "stack" });
  });

  describe("while the Conversation changes", () => {
    it("follows what's there now, but not what was said", () => {
      choose("name");
      const edited = withNodes({ ...passage("b", "ask"), text: "New" } as GraphNode, options("ask", option("other", null)));
      expect(look(undefined, edited)).toMatchObject({ line: { text: "New" }, choices: [{ option: { id: "other" } }] });
      expect(tape(edited).at(-1)).toBe("b?");
      expect(Result.isFailure(attempt("name", edited))).toBe(true);
    });

    it("follows how it begins until something depends on that", () => {
      restart();
      expect(look(undefined, { ...script, start: "b" }).line?.id).toBe("b");
      expect(look(undefined, { ...script, start: null }).standing).toBe("ended");
      // A value that makes no difference to how it begins.
      set("1", 4);
      expect(look(undefined, { ...script, start: "b" })).toMatchObject({ line: { id: "b" }, values: { 1: 4 } });
      // The Effect has happened by now, and would change it once more.
      const atOnce = { ...script, start: "more" };
      set("1", 7, atOnce);
      expect(look(undefined, atOnce)).toMatchObject({ values: { 1: 7 }, line: { id: "b" } });
      expect(look(undefined, script).line?.id).toBe("b");
    });

    it("says so when what it's at is deleted, and can still go back", () => {
      choose("name");
      const without = { ...script, nodes: script.nodes.filter(({ id }) => id !== "b") };
      expect(look(undefined, without)).toMatchObject({ standing: "missing", nodeId: "b", choices: [] });
      expect(look(back(), without)).toMatchObject({ standing: "open", line: { id: "a" } });
    });

    it("keeps the values that still fit their State Variable", () => {
      set("1", 7);
      const play = set("2", "tense");
      const values = (stateVariables: StateVariable[]) => look(play, { ...script, stateVariables }).values;
      const ready: StateVariable = { ...trust, id: "3", type: "boolean", defaultValue: true };
      expect(values([{ ...trust, name: "faith" }, { ...mood, enumValues: ["calm"] }, ready])).toEqual({ 1: 7, 2: "calm", 3: true });
      expect(values([{ ...trust, deleted: "itself" }, mood])).toEqual({ 2: "tense" });
    });
  });
});
