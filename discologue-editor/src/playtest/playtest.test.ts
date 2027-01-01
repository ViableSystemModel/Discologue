import { Result } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type OpenPlaytest, createEditorRuntime } from "../domain/runtime";
import type { PassageNode, ResponseOption, Check, StateVariable } from "../domain/schema";
import type { Script } from "./rules";

const option = (id: string, targetId: string | null, change: Partial<ResponseOption> = {}): ResponseOption =>
  ({ id, text: id, targetId, mutations: [], signals: [], ...change });
const passage = (id: string, options: ResponseOption[] = []): PassageNode =>
  ({ id, title: id, voiceId: "7", text: `${id}?`, position: { x: 0, y: 0 }, options });
const trust: StateVariable = { id: "1", name: "trust", type: "number", scope: "global", defaultValue: 1 };
const mood: StateVariable = { id: "2", name: "mood", type: "enum", scope: "global", defaultValue: "calm", enumValues: ["calm", "tense"] };

const more = { mutations: [{ id: "m", variableId: "1", op: "increment" as const, value: 1 }], signals: [{ id: "s", name: "trusted", fields: [] }] };
const locked = { condition: { kind: "compare" as const, variableId: "1", op: "gt" as const, value: 9 } };
const script: Script = {
  startNodeId: "a",
  nodes: [passage("a", [option("to-b", "b", more), option("locked", "b", locked)]), passage("b", [option("to-a", "a", more), option("end", null)])],
  voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#5cb0d6" }],
  stateVariables: [trust, mood],
};
const withNodes = (update: (nodes: Script["nodes"]) => Script["nodes"]): Script => ({ ...script, nodes: update(script.nodes) });

describe("the playtest", () => {
  const editor = createEditorRuntime();
  afterAll(() => editor.dispose());
  let runtime: OpenPlaytest;
  beforeEach(async () => { runtime = await editor.openPlaytest(); });
  const look: OpenPlaytest["look"] = (play, on) => runtime.look(play, on);

  const attempt = (optionId: string, on = script) => runtime.tryPlay((playtest) => playtest.choose(on, optionId));
  const choose = (...optionIds: string[]) => optionIds.map((id) => Result.getOrThrow(attempt(id))).at(-1)!;
  const set = (id: string, value: string | number) => Result.getOrThrow(runtime.tryPlay((playtest) => playtest.setValue(script, id, value)));
  const back = (index?: number) => runtime.play((playtest) => playtest.goBack(index));

  it("keeps what was said, and what each choice emitted", () => {
    const { path, signals } = choose("to-b", "to-a");
    expect(path.map((beat) => beat.kind === "choice" && [beat.voiceName, beat.text, beat.chosenText])).toEqual([["Mara", "a?", "to-b"], ["Mara", "b?", "to-a"]]);
    expect(path[1].emitted).toMatchObject([{ name: "trusted", from: "to-a" }]);
    expect(signals.map(({ id }) => id)).toEqual([2, 1]);
    expect(Math.abs(Date.now() - signals[0].time)).toBeLessThan(5000);
  });

  it("says why a choice is refused, and changes nothing", () => {
    choose("to-b", "to-a");
    expect(Result.getFailure(attempt("locked"))).toMatchObject({ value: { _tag: "OptionUnavailable", optionId: "locked", reason: "trust is 3 (need > 9)" } });
    // Such as when a second click arrives after the first one was handled.
    expect(Result.getFailure(attempt("to-a"))).toMatchObject({ value: { _tag: "OptionAbsent" } });
    expect(Result.getFailure(runtime.tryPlay((playtest) => playtest.setValue(script, "2", "furious")))).toMatchObject({ value: { _tag: "ValueRefused" } });
    expect(choose("to-b").path).toHaveLength(3);
  });

  it("takes back the last choice, with what it changed and emitted", () => {
    const before = set("1", 5);
    choose("to-b");
    expect(back()).toEqual(before);
    // There's nothing left to take back.
    expect(back()).toEqual(before);
  });

  it("goes back to an earlier point, also from the end", () => {
    const first = choose("to-b");
    choose("to-a", "to-b", "end");
    expect(back(1)).toEqual(first);
    choose("end");
    expect(look(back(), script).passageId).toBe("b");
  });

  it("doesn't bring back Signals that were cleared", () => {
    choose("to-b", "to-a");
    runtime.play((playtest) => playtest.clearSignals);
    expect(back().signals).toEqual([]);
  });

  it("puts values back without going anywhere", () => {
    choose("to-b");
    const reset = runtime.play((playtest) => playtest.resetValues(script));
    expect(look(reset, script)).toMatchObject({ passageId: "b", values: { 1: 1, 2: "calm" } });
    expect(reset.path).toHaveLength(1);
    expect(reset.signals).toHaveLength(1);
  });

  it("clears the transcript when it goes elsewhere", () => {
    choose("to-b");
    expect(runtime.play((playtest) => playtest.startAt(script, "b")).path).toEqual([]);
    choose("to-a");
    const again = runtime.play((playtest) => playtest.startAgain(script));
    expect(again).toMatchObject({ path: [], values: { 1: 3 } });
    expect(again.signals).toHaveLength(2);
    expect(runtime.play((playtest) => playtest.restart)).toEqual({ at: { kind: "start" }, path: [], signals: [], values: {}, results: {}, locked: [] });
  });

  it("keeps only the latest Signals", () => {
    const many = withNodes(() => [passage("a", [option("loop", "a", more)])]);
    for (let i = 0; i < 90; i++) attempt("loop", many);
    const { signals } = back();
    expect(signals).toHaveLength(80);
    expect(signals[0].id).toBe(89);
  });

  describe("with a Check", () => {
    const outcome = (name: string) => ({ mutations: more.mutations, signals: [{ id: name, name, fields: [] }] });
    const check = { id: "c", name: "convince", voiceId: "7", difficulty: 12, success: outcome("won"), failure: outcome("lost"), failureTargetId: "a" };
    const checked = withNodes(([a, b]) => [{ ...a, options: [option("try", "b", { ...more, check }), a.options[0]] }, b]);
    const answer = (succeeded: boolean, checkId = "c", on = checked) =>
      runtime.tryPlay((playtest) => playtest.answer(on, checkId, succeeded));

    it("waits for a result, and keeps it in the transcript", () => {
      const waiting = Result.getOrThrow(attempt("try", checked));
      expect(look(waiting, checked)).toMatchObject({ standing: "waiting", asked: { check, voice: { name: "Mara" } }, choices: [] });
      expect(Result.getFailure(attempt("to-b", checked))).toMatchObject({ value: { _tag: "CheckPending" } });
      expect(Result.getFailure(answer(true, "other"))).toMatchObject({ value: { _tag: "CheckNotAsked" } });

      const { path } = Result.getOrThrow(answer(true));
      expect(path).toMatchObject([
        { kind: "choice", emitted: [{ name: "trusted" }] },
        { kind: "check", name: "convince", voiceName: "Mara", difficulty: 12, succeeded: true, emitted: [{ name: "won" }] },
      ]);
      expect(Result.getFailure(answer(false))).toMatchObject({ value: { _tag: "CheckNotAsked" } });
    });

    it("takes back a result to try the other, and then the choice", () => {
      const before = runtime.play((playtest) => playtest.restart);
      const waiting = Result.getOrThrow(attempt("try", checked));
      Result.getOrThrow(answer(true));
      expect(back()).toEqual(waiting);
      const failed = Result.getOrThrow(answer(false));
      expect(look(failed, checked)).toMatchObject({ passageId: "a", values: { 1: 3 } });
      expect(failed.results).toEqual({ c: false });
      back();
      expect(back()).toEqual(before);
    });

    it("lets the player choose again when the check is deleted meanwhile", () => {
      const waiting = Result.getOrThrow(attempt("try", checked));
      expect(Result.isFailure(answer(true, "c", script))).toBe(true);
      expect(look(waiting, script)).toMatchObject({ standing: "open", passageId: "a" });
    });

    it("keeps waiting when its Voice is deleted or taken away meanwhile", () => {
      const waiting = Result.getOrThrow(attempt("try", checked));
      const deleted = { ...checked, voices: [{ ...script.voices[0], deleted: true }] };
      expect(look(waiting, deleted)).toMatchObject({ standing: "waiting", asked: { voice: { name: "Mara", deleted: true } } });
      const voiceless = withNodes(([a, b]) => [{ ...a, options: [option("try", "b", { check: { ...check, voiceId: null } })] }, b]);
      expect(look(waiting, voiceless)).toMatchObject({ standing: "waiting", asked: { check: { name: "convince" }, voice: undefined } });
      const { path } = Result.getOrThrow(answer(true, "c", voiceless));
      expect(path.at(-1)).toMatchObject({ kind: "check", name: "convince", voiceName: undefined });
    });
  });

  describe("with Passive Checks", () => {
    const outcome = (name: string) => ({ mutations: [], signals: [{ id: name, name, fields: [] }] });
    const passive = (id: string, change: Partial<Check> = {}): Check =>
      ({ id, name: id, passive: true, voiceId: "7", difficulty: 3, success: outcome("won"), failure: outcome("lost"), failureTargetId: "c", ...change });
    const guarded: Script = {
      ...script,
      nodes: [
        passage("a", [option("on", "b"), option("seen", null, { check: passive("see") })]),
        { ...passage("b", [option("end", null)]), check: passive("enter") },
        passage("c"),
      ],
    };
    const change = (id: string, to: Partial<PassageNode>) => ({ ...guarded, nodes: guarded.nodes.map((node) => (node.id === id ? { ...node, ...to } : node)) });
    const answer = (checkId: string, succeeded: boolean, on = guarded) =>
      Result.getOrThrow(runtime.tryPlay((playtest) => playtest.answer(on, checkId, succeeded)));

    it("keeps each result in the transcript, and says which Passage or Response Option it's for", () => {
      const start = runtime.play((playtest) => playtest.restart);
      expect(look(start, guarded)).toMatchObject({ standing: "waiting", passageId: null, asked: { passage: { id: "a" }, option: { id: "seen" } } });
      const open = answer("see", false);
      expect(open.path).toMatchObject([{ kind: "check", passive: true, passageId: "a", optionId: "seen", emitted: [{ name: "lost", from: "seen" }] }]);
      expect(look(open, guarded).choices.map(({ availability }) => availability))
        .toMatchObject([{ passed: true }, { passed: false, reason: "its Check failed" }]);

      const { asked, passageId } = look(Result.getOrThrow(attempt("on", guarded)), guarded);
      expect(passageId).toBe("a");
      expect(asked).toMatchObject({ passage: { id: "b" }, option: undefined });
      const arrived = answer("enter", true);
      expect(look(arrived, guarded).passageId).toBe("b");
      expect(arrived.path.at(-1)).toMatchObject({ passageId: "b", optionId: undefined, succeeded: true, emitted: [{ name: "won", from: "b" }] });
      // One at a time.
      expect(look(back(), guarded).asked?.check.id).toBe("enter");
      expect(look(back(), guarded)).toMatchObject({ standing: "open", passageId: "a" });
      expect(back()).toEqual(start);
    });

    it("follows the Entry Point until something is asked or changes", () => {
      const elsewhere = { ...guarded, startNodeId: "c" };
      expect(look(runtime.play((playtest) => playtest.restart), elsewhere).passageId).toBe("c");
      runtime.play((playtest) => playtest.restart);
      const play = Result.getOrThrow(runtime.tryPlay((playtest) => playtest.setValue(elsewhere, "1", 4)));
      expect(look(play, { ...elsewhere, startNodeId: "nowhere" }).standing).toBe("missing");
    });

    it("goes on when someone removes or changes a Check meanwhile", () => {
      const start = runtime.play((playtest) => playtest.restart);
      const seen = guarded.nodes[0].options[1];
      const [on] = guarded.nodes[0].options;
      expect(look(start, change("a", { options: [on, { ...seen, check: undefined }] }))).toMatchObject({ standing: "open", passageId: "a" });
      expect(look(start, change("a", { options: [on, { ...seen, check: passive("see", { passive: undefined }) }] }))).toMatchObject({ standing: "open", passageId: "a" });

      answer("see", true);
      const waiting = Result.getOrThrow(attempt("on", guarded));
      expect(look(waiting, change("b", { check: undefined }))).toMatchObject({ standing: "open", passageId: "b" });
    });

    it("only waits for one that was chosen while it's Active, and for others while they're Passive", () => {
      const unmet = { condition: { kind: "compare" as const, variableId: "1", op: "gt" as const, value: 4 } };
      const [on, seen] = guarded.nodes[0].options;
      const asPassive = change("a", { options: [on, { ...seen, ...unmet }] });
      const asActive = change("a", { options: [on, { ...seen, ...unmet, check: passive("see", { passive: undefined }) }] });
      const set = (value: number, script: Script) => Result.getOrThrow(runtime.tryPlay((playtest) => playtest.setValue(script, "1", value)));
      const waiting = set(5, asPassive);
      expect(look(waiting, asPassive).standing).toBe("waiting");
      expect(look(waiting, asActive)).toMatchObject({ standing: "open", choices: [{}, { availability: { passed: true } }] });

      runtime.play((playtest) => playtest.restart);
      set(5, asActive);
      Result.getOrThrow(attempt("seen", asActive));
      const chosen = set(0, asActive);
      expect(look(chosen, asActive).standing).toBe("waiting");
      expect(look(chosen, asPassive)).toMatchObject({ standing: "open", choices: [{}, { availability: { passed: false } }] });
    });

    it("forgets results with the values, but not what it waits for", () => {
      const trusting = (op: "gt" | "lt") => ({ condition: { kind: "compare" as const, variableId: "1", op, value: 4 } });
      const seen = (op: "gt" | "lt") => change("a", { options: [option("seen", null, { ...trusting(op), check: passive("see") }), option("end", null)] });
      const reset = (on: Script) => runtime.play((playtest) => playtest.resetValues(on));

      // Asked because of a value that it puts back.
      const above = seen("gt");
      set("1", 5);
      runtime.play((playtest) => playtest.startAgain(above));
      expect(look(reset(above), above)).toMatchObject({ standing: "waiting", asked: { check: { id: "see" } }, values: { 1: 1 } });
      const failed = answer("see", false, above);
      expect(failed.results).toEqual({ see: false });
      expect(reset(above).results).toEqual({});

      // Asked because of the default, after which it no longer follows the Entry Point.
      runtime.play((playtest) => playtest.restart);
      set("1", 5);
      const below = seen("lt");
      runtime.play((playtest) => playtest.startAgain(below));
      expect(look(reset(below), { ...below, startNodeId: "c" })).toMatchObject({ standing: "waiting", asked: { check: { id: "see" } } });
    });

    it("still says what it passed over after another one fails", () => {
      const passing = { ...guarded, nodes: [{ ...passage("d"), check: passive("shut", { failureTargetId: "b" }) }, ...guarded.nodes] };
      runtime.play((playtest) => playtest.setLocked(passing, "shut", true));
      runtime.play((playtest) => playtest.startAt(passing, "d"));
      expect(look(answer("enter", false, passing), passing)).toMatchObject({ passageId: "c", skipped: ["shut"] });
      const ending = { ...passing, nodes: passing.nodes.map((node) => (node.id === "b" ? { ...node, check: passive("enter", { failureTargetId: null }) } : node)) };
      runtime.play((playtest) => playtest.startAt(ending, "d"));
      expect(look(answer("enter", false, ending), ending)).toMatchObject({ standing: "ended", skipped: ["shut"] });
    });

    it("says why it ended when failure leads round", () => {
      const round = change("b", { check: passive("enter", { failureTargetId: "b" }) });
      runtime.play((playtest) => playtest.startAt(round, "b"));
      expect(look(answer("enter", false, round), round)).toMatchObject({ standing: "ended", passageId: null, wentRound: true });
    });
  });

  describe("with Check Locks", () => {
    const nothing = { mutations: [], signals: [] };
    const check = (id: string, change: Partial<Check> = {}): Check =>
      ({ id, name: id, voiceId: "7", difficulty: 3, success: nothing, failure: nothing, failureTargetId: "b", ...change });
    const guarded: Script = {
      ...script,
      nodes: [
        { ...passage("a", [option("try", "b", { check: check("sway") }), option("on", "b")]), check: check("enter", { passive: true }) },
        passage("b", [option("back", "a")]),
      ],
    };
    const setLocked = (checkId: string, locked: boolean, on = guarded) => runtime.play((playtest) => playtest.setLocked(on, checkId, locked));
    const answer = (checkId: string, succeeded: boolean) =>
      Result.getOrThrow(runtime.tryPlay((playtest) => playtest.answer(guarded, checkId, succeeded)));

    it("says which are in the way, and why", () => {
      runtime.play((playtest) => playtest.startAt(guarded, "a"));
      answer("enter", true);
      const play = setLocked("sway", true);
      expect(look(play, guarded)).toMatchObject({
        locked: ["sway"],
        choices: [{ availability: { passed: false, reason: "its Check is locked" }, lockedCheck: { id: "sway" } }, { availability: { passed: true } }],
      });
      expect(look(play, guarded).choices[1].lockedCheck).toBeUndefined();
      expect(Result.getFailure(attempt("try", guarded))).toMatchObject({ value: { _tag: "OptionUnavailable", reason: "its Check is locked" } });
      // Unlocking wouldn't help.
      const unmet = { condition: { kind: "compare" as const, variableId: "1", op: "gt" as const, value: 99 } };
      const unavailable = { ...guarded, nodes: [{ ...guarded.nodes[0], options: [option("try", "b", { ...unmet, check: check("sway") })] }, guarded.nodes[1]] };
      expect(look(play, unavailable).choices[0]).toMatchObject({ availability: { passed: false }, lockedCheck: undefined });

      setLocked("enter", true);
      const passed = runtime.play((playtest) => playtest.startAt(guarded, "a"));
      expect(look(passed, guarded)).toMatchObject({ passageId: "b", skipped: ["enter"] });
    });

    it("doesn't offer to unlock a Once Only one that was attempted, as that wouldn't help", () => {
      const once = { ...guarded, startNodeId: "a", nodes: [passage("a", [option("try", "a", { check: check("sway", { onceOnly: true, failureTargetId: "a" }) })])] };
      const at = runtime.play((playtest) => playtest.startAt(once, "a"));
      expect(look(at, once).choices[0].availability.passed).toBe(true);
      attempt("try", once);
      runtime.tryPlay((playtest) => playtest.answer(once, "sway", false));
      const reason = "its Check is Once Only, and was attempted before";
      for (const locked of [true, false]) {
        expect(look(setLocked("sway", locked, once), once).choices[0]).toMatchObject({ availability: { passed: false, reason }, lockedCheck: undefined });
      }
    });

    it("takes them back with a choice, and forgets them with the values", () => {
      runtime.play((playtest) => playtest.startAt(guarded, "a"));
      const once = { ...guarded, nodes: [passage("a", [option("try", "b", { check: check("sway", { onceOnly: true }) })]), guarded.nodes[1]] };
      runtime.play((playtest) => playtest.startAt(once, "a"));
      attempt("try", once);
      const usedUp = Result.getOrThrow(runtime.tryPlay((playtest) => playtest.answer(once, "sway", false)));
      expect([usedUp.results, back().results]).toEqual([{ sway: false }, {}]);

      setLocked("sway", true);
      expect(runtime.play((playtest) => playtest.startAgain(once)).locked).toEqual(["sway"]);
      expect(runtime.play((playtest) => playtest.resetValues(once)).locked).toEqual([]);
      setLocked("sway", true);
      expect(runtime.play((playtest) => playtest.restart).locked).toEqual([]);
    });

    it("stays where it is when what led there is unlocked, but follows the Entry Point until then", () => {
      const waiting = runtime.play((playtest) => playtest.restart);
      expect(look(waiting, guarded).asked?.check.id).toBe("enter");
      // What's asked stays asked.
      expect(look(setLocked("enter", true), guarded).asked?.check.id).toBe("enter");

      const passed = runtime.play((playtest) => playtest.startAgain(guarded));
      expect(look(passed, guarded).passageId).toBe("b");
      const elsewhere = { ...guarded, startNodeId: "c", nodes: [...guarded.nodes, passage("c")] };
      expect(look(setLocked("sway", true), elsewhere).passageId).toBe("c");
      const stays = setLocked("enter", false);
      expect([look(stays, guarded).passageId, look(stays, elsewhere).passageId]).toEqual(["b", "b"]);
    });
  });

  describe("while the Conversation changes", () => {
    it("follows the current Passage, but not what was said", () => {
      const play = choose("to-b");
      const edited = withNodes((nodes) => nodes.map((node) => ({ ...node, text: "New", options: [option("other", null)] })));
      expect(look(play, edited)).toMatchObject({ passage: { text: "New" }, choices: [{ option: { id: "other" } }] });
      expect(play.path[0]).toMatchObject({ text: "a?" });
      expect(Result.isFailure(attempt("to-a", edited))).toBe(true);
    });

    it("starts at the Entry Point as it is now", () => {
      const play = runtime.play((playtest) => playtest.restart);
      expect(look(play, { ...script, startNodeId: "b" }).passageId).toBe("b");
    });

    it("begins with the first Opening whose Condition is met, until something changes", () => {
      const openings = [{ id: "trusted", condition: { kind: "compare" as const, variableId: "1", op: "gt" as const, value: 3 }, targetId: "b" }];
      const play = runtime.play((playtest) => playtest.restart);
      expect(look(play, { ...script, openings }).passageId).toBe("a");
      const sooner = [{ ...openings[0], condition: { ...openings[0].condition, value: 0 } }];
      expect(look(play, { ...script, openings: sooner }).passageId).toBe("b");

      // Values that change later don't move the player, but decide how it begins the next time.
      const changed = Result.getOrThrow(runtime.tryPlay((playtest) => playtest.setValue({ ...script, openings }, "1", 5)));
      expect(look(changed, { ...script, openings }).passageId).toBe("a");
      const again = runtime.play((playtest) => playtest.startAgain({ ...script, openings }));
      expect(look(again, { ...script, openings }).passageId).toBe("b");
    });

    it("says so when the current Passage is deleted, and can still go back", () => {
      const play = choose("to-b");
      const without = withNodes((nodes) => nodes.filter(({ id }) => id !== "b"));
      expect(look(play, without)).toMatchObject({ standing: "missing", passageId: "b", choices: [] });
      expect(look(back(), without)).toMatchObject({ standing: "open", passageId: "a" });
    });

    it("keeps the values that still fit their State Variable", () => {
      set("1", 7);
      const play = set("2", "tense");
      const values = (stateVariables: StateVariable[]) => look(play, { ...script, stateVariables }).values;
      const ready: StateVariable = { ...trust, id: "3", type: "boolean", defaultValue: true };
      expect(values([{ ...trust, name: "faith" }, { ...mood, enumValues: ["calm"] }, ready])).toEqual({ 1: 7, 2: "calm", 3: true });
      expect(values([{ ...trust, deleted: "itself" }, mood])).toEqual({ 2: "tense" });
    });

    it("doesn't change a State Variable that's deleted, not even for when it's restored", () => {
      const deleted: Script = { ...script, stateVariables: [{ ...trust, deleted: "itself" }, mood] };
      const set = { mutations: [{ id: "m", variableId: "1", op: "set" as const, value: 5 }] };
      const play = Result.getOrThrow(attempt("to-b", { ...deleted, nodes: [passage("a", [option("to-b", "b", set)])] }));
      expect(look(play, script).values).toMatchObject({ 1: 1 });
    });
  });
});
