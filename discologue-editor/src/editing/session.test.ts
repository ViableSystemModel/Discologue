import { Cause, Effect, Layer, Logger } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Alternate, PassageNode, ResponseOption, Scene, Check } from "../domain/schema";
import { freeName, withNewOption } from "../domain/checks";
import { alsoLogTo, startRuntime } from "../errors/errors";
import { type Content, type Edit, applyEdits, placesFor, recordsOf } from "./content";
import { type EditingSession, Interrupted, Refused, createEditingSession } from "./session";
import type { TextUpdate } from "./texts";

/** The server, as far as an editing session can tell. Everyone hears of every edit at once. */
function createServer() {
  let content: Content = {
    name: "Dockside",
    entryPoint: "1",
    openings: [],
    passages: new Map(["1", "2", "3"].map((id, i) => [
      id, { title: `P${id}`, voiceId: null, position: { x: i * 100, y: 0 }, deleted: false, createdAt: i },
    ])),
    options: new Map(["11", "12", "13"].map((id, i) => [
      id, { passageId: "1", place: i, targetId: null, mutations: [], signals: [], deleted: false },
    ])),
    alternates: new Map(),
    checks: new Map(),
  };
  const texts: TextUpdate[] = [];
  const everyone: { userId: string; session: EditingSession }[] = [];
  const saves: { edits: ReadonlyArray<Edit>; texts: ReadonlyArray<TextUpdate> }[] = [];
  const server = {
    saves,
    /** How many saves were sent, whether or not they've been answered. */
    sent: 0,
    /** Set to keep every save waiting until this is done. */
    hold: undefined as Promise<void> | undefined,
    /** Set to let saves happen, but have everyone hear of them only when this is done. */
    news: undefined as Promise<void> | undefined,
    content: () => content,
    /** Set to make every save fail, or the `from`th on. `after` is when it did arrive, but nobody heard. */
    failure: undefined as { with: Error; after?: boolean; from?: number } | undefined,
    join: (userId: string, changed = () => {}) => {
      const notes: string[] = [];
      const store = {
        save: Effect.fnUntraced(function* (edits: ReadonlyArray<Edit>, updates: ReadonlyArray<TextUpdate>) {
          server.sent++;
          // Even the fastest answer takes a moment.
          yield* Effect.promise(async () => server.hold);
          const failure = server.sent >= (server.failure?.from ?? 0) ? server.failure : undefined;
          if (failure && !failure.after) yield* fail(failure.with);
          const refusal = whyRefused(content, edits, updates);
          if (refusal) yield* fail(new Refused(refusal));
          saves.push({ edits, texts: updates });
          const before = content.checks;
          content = applyEdits(content, edits);
          const checks = new Map(content.checks);
          for (const [id, check] of checks) {
            // As the server does, which also says who replaced one.
            const taken = [...checks].filter(([other, { deleted }]) => other !== id && !deleted).map(([, { name }]) => name);
            const isNamed = edits.some((edit) => edit.of === "check" && edit.id === id && (edit.field === "name" || edit.field === "deleted"));
            if (isNamed && !check.deleted) checks.set(id, { ...check, name: freeName(check.name, taken) });
            if (check.replacedBy !== before.get(id)?.replacedBy) checks.set(id, { ...check, changedBy: userId });
          }
          content = { ...content, checks };
          for (const edit of edits) {
            if (edit.of === "conversation") continue;
            const records = recordsOf(content, edit.of) as Map<string, object>;
            records.set(edit.id, { ...records.get(edit.id), changedBy: userId });
          }
          texts.push(...updates);
          if (server.news) yield* Effect.promise(async () => server.news);
          for (const { session } of everyone) {
            session.receive(content);
            for (const { of, id, update } of updates) session.receiveText(of, id, update);
          }
          if (failure) yield* fail(failure.with);
        }),
        texts: () => texts,
      };
      const session = createEditingSession(content, store, {
        changed,
        note: (message) => notes.push(message),
        nameOf: (id) => (id === userId ? undefined : id),
      });
      for (const { of, id, update } of texts) session.receiveText(of, id, update);
      session.setMayWrite(true);
      everyone.push({ userId, session });

      const passage = (id: string) => session.scene().nodes.find((node) => node.id === id)!;
      const setPassage = (id: string, change: Partial<PassageNode>) =>
        session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.id === id ? { ...node, ...change } : node)) }));
      return {
        ...session,
        notes,
        passage,
        setPassage,
        ids: () => session.scene().nodes.map((node) => node.id),
        options: (id = "1") => passage(id).options.map((option) => option.id),
        setOption: (id: string, change: Partial<ResponseOption>) =>
          setPassage("1", { options: passage("1").options.map((option) => (option.id === id ? { ...option, ...change } : option)) }),
        add: (node: Partial<PassageNode> & { id: string }) =>
          session.change((scene) => ({
            ...scene, nodes: [...scene.nodes, { title: "", voiceId: null, text: "", position: { x: 0, y: 0 }, options: [], ...node }],
          })),
        remove: (id: string) =>
          session.change((scene) => ({ ...scene, nodes: scene.nodes.filter((node) => node.id !== id) })),
      };
    },
  };
  return server;
}

/** The first thing that the server would refuse. It has more reasons, but these are what two people run into. */
function whyRefused(content: Content, edits: ReadonlyArray<Edit>, texts: ReadonlyArray<TextUpdate>): string | undefined {
  for (const edit of edits) {
    if (edit.of === "conversation") {
      if (edit.field === "entryPoint" && (content.passages.get(edit.value)?.deleted ?? true)) return "A deleted Passage can't be the Entry Point.";
      if (edit.field === "openings") {
        for (const { targetId } of edit.value) if (targetId !== null && !content.passages.has(targetId)) return `There's no passage ${targetId}.`;
      }
    } else {
      if (edit.field !== "created" && !recordsOf(content, edit.of).has(edit.id)) return `There's no ${edit.of} ${edit.id}.`;
      if (edit.field === "deleted" && edit.value && content.entryPoint === edit.id) return "This Passage is the Entry Point.";
      if (edit.field === "voiceId" && edit.value === "elsewhere") return "This Voice isn't in this Game.";
      if (edit.field === "created" && edit.of === "option" && edit.id.startsWith("full")) return "A Passage can have up to 50 Response Options.";
    }
    content = applyEdits(content, [edit]);
  }
  const lost = texts.find(({ of, id }) => !recordsOf(content, of).has(id));
  return lost && `There's no ${lost.of} ${lost.id}.`;
}

const fail = (error: Error) =>
  error instanceof Interrupted || error instanceof Refused ? Effect.fail(error) : Effect.die(error);

const option = (id: string, change: Partial<ResponseOption> = {}): ResponseOption =>
  ({ id, text: "", targetId: null, mutations: [], signals: [], ...change });

const check = (id: string, change: Partial<Check> = {}): Check => ({
  id, name: `check${id}`, voiceId: null, difficulty: 10, failureTargetId: null,
  success: { mutations: [], signals: [] }, failure: { mutations: [], signals: [] }, ...change,
});

/** Long enough for typing to be saved, and for the next to count as another step. */
const pause = () => vi.advanceTimersByTimeAsync(1100);

let server: ReturnType<typeof createServer>;
let ola: ReturnType<typeof server.join>;
let ana: ReturnType<typeof server.join>;
const scenes = (): Scene[] => [ola.scene(), ana.scene()].map(({ deletedPassages, ...scene }) => ({
  ...scene, deletedPassages: deletedPassages.map(({ id, title }) => ({ id, title })),
}));

beforeEach(() => {
  vi.useFakeTimers();
  server = createServer();
  [ola, ana] = [server.join("Ola"), server.join("Ana")];
});
afterEach(() => {
  // Whatever happened, both see the same in the end.
  const [one, other] = scenes();
  expect(one).toEqual(other);
  vi.useRealTimers();
});

describe("saving", () => {
  it("shows a change at once, saves clicks right away and typing after a pause", async () => {
    ola.setPassage("1", { voiceId: "7" });
    expect(ola.status().saving).toBe("saving");
    await vi.advanceTimersByTimeAsync(0);
    expect(ana.passage("1").voiceId).toBe("7");
    expect(ola.status().saving).toBe("saved");

    for (const title of ["H", "Ha", "Har"]) {
      ola.setPassage("1", { title });
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(ola.passage("1").title).toBe("Har");
    expect(ana.passage("1").title).toBe("P1");
    await vi.advanceTimersByTimeAsync(100);
    expect(ana.passage("1").title).toBe("Har");
    expect(server.saves).toHaveLength(2);
    expect(server.saves[1].edits).toHaveLength(1);
  });

  it("keeps every kind of change, also in something new", async () => {
    const mutations = [{ id: "m", variableId: "5", op: "increment" as const, value: 2 }];
    const signals = [{ id: "s", name: "horn", fields: [{ name: "loud", value: true }] }];
    const condition = { kind: "compare" as const, variableId: "5", op: "gte" as const, value: 1 };
    const attempt = check("91", {
      name: "sway", voiceId: "7", difficulty: 12.5, failureTargetId: "4", success: { mutations, signals: [] }, failure: { mutations: [], signals },
    });
    ola.add({
      id: "4", title: "New", text: "Hello", voiceId: "7", position: { x: 5, y: 6 },
      options: [option("41", { text: "Go", targetId: "2", toneTag: "Calm", mutations, signals, condition, hideWhenUnmet: true }), option("42", { check: attempt })],
    });
    ola.setOption("11", { targetId: "4" });
    ola.change((scene) => ({ ...scene, title: "Pier", startNodeId: "4" }));
    await pause();
    expect(ana.scene()).toMatchObject({ title: "Pier", startNodeId: "4" });
    expect(ana.passage("4")).toEqual(ola.passage("4"));
    expect(ana.passage("4")).toMatchObject({ text: "Hello", options: [{ text: "Go", mutations, signals, condition, hideWhenUnmet: true }, { check: attempt }] });
    expect(ana.passage("1").options[0].targetId).toBe("4");
  });

  it("keeps both sides of what two people do at once", async () => {
    ola.setPassage("1", { title: "Ola's" });
    ana.setPassage("1", { position: { x: 9, y: 9 } });
    ola.setPassage("1", { text: "The harbor sleeps." });
    await pause();
    ola.setPassage("1", { text: "Tonight, the harbor sleeps." });
    ana.setPassage("1", { text: "The harbor sleeps. 🌊" });
    ola.setOption("11", { text: "Wait" });
    await pause();
    expect(ola.passage("1")).toMatchObject({ title: "Ola's", position: { x: 9, y: 9 }, text: "Tonight, the harbor sleeps. 🌊" });
    expect(ana.passage("1").options[0].text).toBe("Wait");
  });

  it("puts Response Options in the same order for everyone", async () => {
    const reorder = (who: typeof ola, ids: string[]) =>
      who.setPassage("1", { options: ids.map((id) => who.passage("1").options.find((each) => each.id === id)!) });
    reorder(ola, ["13", "11", "12"]);
    ana.setPassage("1", { options: [...ana.passage("1").options, option("14")] });
    await pause();
    expect(ola.options()).toEqual(["13", "11", "12", "14"]);
    ola.undo();
    await pause();
    expect(ana.options()).toEqual(["11", "12", "13", "14"]);
  });

  it("leads a Passage on to one that's made together with it, and still does once a new Response Option is undone", async () => {
    ola.change((scene) => ({
      ...scene,
      nodes: [
        ...scene.nodes.map((node) => (node.id === "2" ? { ...node, targetId: "4" } : node)),
        { id: "4", title: "", voiceId: null, text: "", position: { x: 0, y: 0 }, targetId: "2", options: [] },
      ],
    }));
    await pause();
    expect([ana.passage("2").targetId, ana.passage("4").targetId]).toEqual(["4", "2"]);
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.id === "2" ? withNewOption(node) : node)) }));
    await pause();
    const links = () => [ana.passage("2").targetId, ana.passage("2").options.map(({ targetId }) => targetId)];
    expect(links()).toEqual(["4", ["4"]]);
    ola.undo();
    await pause();
    expect(links()).toEqual(["4", []]);
  });

  it("goes back to what the server has when it refuses", async () => {
    ola.setPassage("1", { text: "Kept" });
    await pause();
    server.failure = { with: new Refused("You can read this Conversation, but not change it.") };
    ola.setPassage("1", { title: "Refused", text: "Refused" });
    ola.add({ id: "4" });
    await pause();
    expect(ola.passage("1")).toMatchObject({ title: "P1", text: "Kept" });
    expect(ola.ids()).toEqual(["1", "2", "3"]);
    expect(ola.notes).toEqual(["This couldn't be saved: You can read this Conversation, but not change it. Some of your other changes couldn't be saved either."]);
    expect(ola.status()).toMatchObject({ saving: "saved", canUndo: false });
  });

  it("still sends what was typed before losing Write", async () => {
    ola.setPassage("1", { title: "Typed" });
    ola.setMayWrite(false);
    expect(ola.status()).toMatchObject({ saving: "saving", canEdit: false });
    await pause();
    expect(ana.passage("1").title).toBe("Typed");
  });

  it("changes nothing without Write", () => {
    ola.setMayWrite(false);
    ola.setPassage("1", { title: "No" });
    expect(ola.passage("1").title).toBe("P1");
    expect(ola.status().saving).toBe("saved");
  });
});

describe("Openings and Alternates", () => {
  const condition = (checkId: string) => ({ kind: "check" as const, checkId, result: "succeeded" as const });
  const alternates = (who = ola, id = "1") => who.passage(id).alternates ?? [];
  const setAlternate = (who: typeof ola, id: string, change: Partial<Alternate>) =>
    who.setPassage("1", { alternates: alternates(who).map((each) => (each.id === id ? { ...each, ...change } : each)) });

  it("can refer to what's made together with them", async () => {
    ola.change((scene) => ({
      ...scene,
      openings: [{ id: "a", condition: condition("91"), targetId: "4" }, { id: "b", targetId: null }],
      startPosition: { x: -5, y: 7 },
      nodes: [...scene.nodes, {
        id: "4", title: "", voiceId: null, text: "Hm.", position: { x: 0, y: 0 }, check: check("91", { passive: true, failureTargetId: undefined }),
        alternates: [{ id: "71", text: "You again.", condition: condition("91") }, { id: "72", text: "" }], options: [],
      }],
    }));
    await pause();
    expect(ana.scene()).toMatchObject({ openings: [{ id: "a", condition: condition("91"), targetId: "4" }, { id: "b", targetId: null }], startPosition: { x: -5, y: 7 } });
    expect(alternates(ana, "4")).toEqual([{ id: "71", text: "You again.", condition: condition("91") }, { id: "72", text: "" }]);
    ola.undo();
    ola.undo();
    await pause();
    expect(ana.ids()).toEqual(["1", "2", "3"]);
    expect(ana.scene()).toMatchObject({ openings: [], startPosition: undefined });
  });

  it("keep both sides when two people work on the Alternates of one Passage", async () => {
    ola.setPassage("1", { alternates: [{ id: "71", text: "Wet." }, { id: "72", text: "Dry." }] });
    await pause();
    ola.setPassage("1", { alternates: alternates().toReversed() });
    setAlternate(ana, "71", { text: "Very wet." });
    setAlternate(ana, "71", { condition: condition("5") });
    ana.setPassage("1", { text: "The Passage itself." });
    await pause();
    expect(alternates()).toEqual([{ id: "72", text: "Dry." }, { id: "71", text: "Very wet.", condition: condition("5") }]);

    ana.undo();
    ana.undo();
    ana.undo();
    await pause();
    expect(alternates()).toEqual([{ id: "72", text: "Dry." }, { id: "71", text: "Wet." }]);
  });

  it("can be taken away, brought back, and not once their Passage is gone", async () => {
    ola.setPassage("2", { alternates: [{ id: "71", text: "Wet." }] });
    await pause();
    ola.setPassage("2", { alternates: undefined });
    await pause();
    expect(ana.passage("2").alternates).toBeUndefined();
    ola.undo();
    await pause();
    expect(alternates(ana, "2")).toEqual([{ id: "71", text: "Wet." }]);
    ola.redo();
    ana.remove("2");
    await pause();
    ola.undo();
    expect(ola.notes).toEqual(["Nothing was undone. The Passage it's in was deleted."]);
  });

  it("leave a new Alternate alone once someone else has written in it", async () => {
    ola.setPassage("1", { alternates: [{ id: "71", text: "" }] });
    await pause();
    setAlternate(ana, "71", { text: "Mine." });
    await pause();
    ola.undo();
    expect(ola.notes).toEqual(["Nothing was undone. Someone else has worked on that new Alternate. You can still delete it."]);
    expect(alternates()).toEqual([{ id: "71", text: "Mine." }]);
  });

  it("don't undo Openings that someone else has changed since", async () => {
    ola.change((scene) => ({ ...scene, openings: [{ id: "a", targetId: "2" }] }));
    await pause();
    ana.change((scene) => ({ ...scene, openings: [...scene.openings ?? [], { id: "b", targetId: "3" }] }));
    await pause();
    ola.undo();
    expect(ola.notes).toEqual(["Nothing was undone. Someone has changed this list of Openings since."]);
  });
});

describe("a lost connection", () => {
  it("sends everything again, whether or not it had arrived", async () => {
    for (const after of [false, true]) {
      server.failure = { with: new Interrupted(), after };
      const id = after ? "5" : "4";
      ola.add({ id, title: "Pier", text: "Fog", options: [option(`${id}1`)] });
      ola.setConnected(false);
      ola.setPassage(id, { text: "Thick fog" });
      await vi.advanceTimersByTimeAsync(500);
      expect(ola.status()).toMatchObject({ saving: "reconnecting", canEdit: true });
      server.failure = undefined;
      ola.setConnected(true);
      await pause();
      expect(ana.passage(id)).toMatchObject({ title: "Pier", text: "Thick fog", options: [{ id: `${id}1` }] });
      expect(ola.status().saving).toBe("saved");
    }
  });

  it("sends again by itself when it hears late that a call was lost", async () => {
    server.failure = { with: new Interrupted() };
    ola.setPassage("1", { voiceId: "7" });
    ola.setConnected(false);
    ola.setConnected(true); // Before the failure is known.
    await vi.advanceTimersByTimeAsync(0);
    server.failure = undefined;
    await pause();
    expect(ana.passage("1").voiceId).toBe("7");
    expect(ola.status().saving).toBe("saved");
  });

  it("stops taking changes after ten seconds, and keeps what was there", async () => {
    ola.setConnected(false);
    ola.setPassage("1", { title: "In time" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ola.status()).toMatchObject({ saving: "paused", canEdit: false });
    ola.setPassage("1", { title: "Too late" });
    ola.setConnected(true);
    await pause();
    expect(ana.passage("1").title).toBe("In time");
    expect(ola.status()).toMatchObject({ saving: "saved", canEdit: true });
  });

  it("starts over with the ten seconds each time", async () => {
    for (let i = 0; i < 2; i++) {
      ola.setConnected(false);
      await vi.advanceTimersByTimeAsync(9_900);
      expect(ola.status()).toMatchObject({ saving: "reconnecting", canEdit: true });
      ola.setConnected(true);
      expect(ola.status()).toMatchObject({ saving: "saved", canEdit: true });
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ola.status()).toMatchObject({ saving: "saved", canEdit: true });
  });

  it("can wait until all is saved", async () => {
    ola.setPassage("1", { title: "Last words" });
    await ola.flush();
    expect(ana.passage("1").title).toBe("Last words");
  });
});

describe("something the server refuses", () => {
  const other = "Some of your other changes couldn't be saved either.";

  it("is all that's lost, and what came before can still be undone", async () => {
    ola.setPassage("2", { title: "Before" });
    await pause();
    // At the same moment, before either hears of the other.
    ola.setConnected(false);
    ola.setPassage("1", { title: "Typed", text: "Typed" });
    ola.remove("3");
    ola.setPassage("2", { position: { x: 7, y: 7 }, text: "Also typed" });
    ana.change((scene) => ({ ...scene, startNodeId: "3" }));
    await pause();
    ola.setConnected(true);
    await pause();
    expect(ana.passage("1")).toMatchObject({ title: "Typed", text: "Typed" });
    expect(ana.passage("2")).toMatchObject({ title: "Before", position: { x: 7, y: 7 }, text: "Also typed" });
    expect(ola.ids()).toEqual(["1", "2", "3"]);
    expect(ola.notes).toEqual(["This couldn't be saved: This Passage is the Entry Point."]);

    for (let i = 0; i < 10; i++) ola.undo();
    expect(ola.status().canUndo).toBe(false);
    await pause();
    expect(ana.passage("1")).toMatchObject({ title: "P1", text: "" });
    expect(ana.passage("2")).toMatchObject({ title: "P2", position: { x: 100, y: 0 }, text: "" });
    expect(ola.notes).toHaveLength(1);
    for (let i = 0; i < 10; i++) ola.redo();
    await pause();
    expect(ana.passage("2")).toMatchObject({ title: "Before", text: "Also typed" });
  });

  it("takes along what builds on it, and says so", async () => {
    const full = option("full1", { text: "One too many", targetId: "2" });
    ola.setPassage("1", { options: [...ola.passage("1").options, full], title: "Kept" });
    ola.setPassage("1", { options: ola.passage("1").options.map((each) => (each.id === "full1" ? { ...each, text: "Even more" } : each)) });
    await pause();
    expect(ana.passage("1")).toMatchObject({ title: "Kept" });
    expect(ola.options()).toEqual(["11", "12", "13"]);
    expect(ola.notes).toEqual([`This couldn't be saved: A Passage can have up to 50 Response Options. ${other}`]);
    ola.undo();
    expect(ola.passage("1").title).toBe("P1");
    expect(ola.status().canUndo).toBe(false);
    ola.redo();
    await pause();
    expect([ana.passage("1").title, ola.notes.length]).toEqual(["Kept", 1]);
  });

  it("goes back only as far as what's saved", async () => {
    for (const voiceId of ["7", "8", "elsewhere"]) {
      ola.setPassage("1", { voiceId });
      if (voiceId === "7") await pause();
      if (voiceId === "7") ola.setConnected(false);
    }
    ola.setConnected(true);
    await pause();
    // 8 was never sent, as the other took its place.
    expect(ola.passage("1").voiceId).toBe("7");
    ola.undo();
    await pause();
    expect([ana.passage("1").voiceId, ola.status().canUndo, ola.notes.length]).toEqual([null, false, 1]);
  });

  it("can be the undoing of something, which then can't be redone", async () => {
    ola.setPassage("2", { title: "Before" });
    ola.add({ id: "4" });
    await pause();
    ola.setConnected(false);
    ola.undo();
    ana.change((scene) => ({ ...scene, startNodeId: "4" }));
    await pause();
    ola.setConnected(true);
    await pause();
    expect(ola.ids()).toEqual(["1", "2", "3", "4"]);
    expect(ola.status()).toMatchObject({ canRedo: false, canUndo: true });
    ola.undo();
    await pause();
    expect(ana.passage("2").title).toBe("P2");
  });

  it("doesn't keep the rest from being saved when the connection is lost halfway", async () => {
    ola.setConnected(false);
    ola.setPassage("1", { voiceId: "elsewhere" });
    ola.setPassage("2", { title: "Typed", text: "Typed" });
    server.failure = { with: new Interrupted(), from: 3 };
    ola.setConnected(true); // All of it is refused, then the Voice, and then the connection is gone.
    await vi.advanceTimersByTimeAsync(0);
    ola.setConnected(false);
    await pause();
    expect(ola.status().saving).toBe("reconnecting");
    server.failure = undefined;
    ola.setConnected(true);
    await pause();
    expect(ana.passage("2")).toMatchObject({ title: "Typed", text: "Typed" });
    expect(ola.passage("1").voiceId).toBe(null);
    expect(ola.notes).toEqual(["This couldn't be saved: This Voice isn't in this Game."]);
  });

  it("ends when it's everything", async () => {
    server.failure = { with: new Refused("No.") };
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.concat(Array.from({ length: 100 }, (_, i): PassageNode =>
      ({ id: `9${i}`, title: `New ${i}`, voiceId: null, text: "Fog", position: { x: 0, y: 0 }, options: [] }))) }));
    await pause();
    expect(server.sent).toBeLessThan(150);
    expect(ola.ids()).toEqual(["1", "2", "3"]);
    expect(ola.status()).toMatchObject({ saving: "saved", canUndo: false });
    expect(ola.notes).toEqual([`This couldn't be saved: No. ${other}`]);
  });
});

describe("while a save is under way", () => {
  /** Keeps saves waiting, and gives what lets go of them. */
  const hold = () => {
    let release!: () => void;
    server.hold = new Promise((resolve) => { release = resolve; });
    return async () => {
      server.hold = undefined;
      release();
      await vi.advanceTimersByTimeAsync(0);
    };
  };

  it("sends a click as soon as it can, and typing after its own pause", async () => {
    let answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    expect(server.sent).toBe(1); // Not a moment later, as the page may be closing.
    ola.setPassage("1", { voiceId: "8" });
    ola.setPassage("2", { position: { x: 1, y: 1 } });
    expect([server.sent, ola.passage("1").voiceId, ola.status().saving]).toEqual([1, "8", "saving"]);
    await answer();
    expect(server.sent).toBe(2);
    expect(ana.passage("1").voiceId).toBe("8");

    answer = hold();
    ola.setPassage("1", { voiceId: "9" });
    ola.setPassage("1", { text: "Fog" });
    await vi.advanceTimersByTimeAsync(200);
    await answer();
    expect([server.sent, ana.passage("1").text, ola.status().saving]).toEqual([3, "", "saving"]);
    await vi.advanceTimersByTimeAsync(100);
    expect([server.sent, ana.passage("1").text, ola.status().saving]).toEqual([4, "Fog", "saved"]);

    // The pause is over before the answer comes.
    answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    ola.setPassage("1", { text: "Fog." });
    await pause();
    expect(server.sent).toBe(5);
    await answer();
    expect([server.sent, ana.passage("1").text, ola.status().saving]).toEqual([6, "Fog.", "saved"]);
  });

  it("still saves what waits when the rest is refused", async () => {
    const answer = hold();
    ola.setPassage("1", { voiceId: "elsewhere" });
    ola.setPassage("1", { title: "Waiting" });
    ola.setPassage("1", { text: "Waiting" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await answer();
    await pause();
    expect(ana.passage("1")).toMatchObject({ title: "Waiting", text: "Waiting", voiceId: null });
    expect(ola.notes).toEqual(["This couldn't be saved: This Voice isn't in this Game."]);
    expect(flushed).toHaveBeenCalledWith(false);
    expect(server.sent).toBe(2);
    expect(await ola.flush()).toBe(true);
  });

  it("drops what waits when Write is gone, and asks only once", async () => {
    const answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    ola.setPassage("1", { title: "Waiting", text: "Waiting" });
    ola.setMayWrite(false);
    server.failure = { with: new Refused("No.") };
    await answer();
    await pause();
    expect(ola.passage("1")).toMatchObject({ title: "P1", text: "", voiceId: null });
    expect(ola.notes).toEqual(["This couldn't be saved: No. Some of your other changes couldn't be saved either."]);
    expect([server.sent, ola.status().saving]).toEqual([1, "saved"]);
  });

  it("sends it all again when the connection is lost, with what was typed since", async () => {
    const answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    ola.setPassage("1", { voiceId: "8", text: "Fog" });
    ola.setConnected(false);
    server.failure = { with: new Interrupted() };
    await answer();
    server.failure = undefined;
    await pause();
    expect([server.sent, ola.status().saving]).toEqual([1, "reconnecting"]);
    ola.setConnected(true);
    expect(server.sent).toBe(2);
    await pause();
    expect(ana.passage("1")).toMatchObject({ voiceId: "8", text: "Fog" });
  });

  it("saves the rest right after when flushed, and says when all is saved", async () => {
    const answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    ola.setPassage("1", { title: "Typed" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await vi.advanceTimersByTimeAsync(0);
    expect([server.sent, flushed.mock.calls.length]).toEqual([1, 0]);
    await answer();
    expect(ana.passage("1").title).toBe("Typed");
    expect(flushed).toHaveBeenCalled();
  });
});

describe("saving everything now", () => {
  it("starts at once, and has nothing to do when all is saved", async () => {
    await ola.flush();
    expect(server.sent).toBe(0);
    ola.setPassage("1", { title: "Typed" });
    expect(server.sent).toBe(0);
    const flushed = ola.flush();
    expect(server.sent).toBe(1);
    await flushed;
    await pause();
    expect([server.sent, vi.getTimerCount()]).toEqual([1, 0]);
  });

  it("waits for the connection", async () => {
    ola.setConnected(false);
    expect(ola.status()).toMatchObject({ saving: "reconnecting", unsaved: false });
    ola.setPassage("1", { title: "Typed" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await pause();
    expect([server.sent, flushed.mock.calls.length, ola.status().unsaved]).toEqual([0, 0, true]);
    ola.setConnected(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ana.passage("1").title).toBe("Typed");
    expect(flushed).toHaveBeenCalled();
  });
});

describe("reporting", () => {
  let reported: unknown[];
  beforeEach(() => {
    reported = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    alsoLogTo(Logger.make(({ cause, logLevel }) => { if (logLevel === "Error") reported.push(Cause.squash(cause)); }));
  });
  afterEach(() => {
    alsoLogTo(undefined);
    vi.restoreAllMocks();
  });

  it("hears once of a save that breaks, which starts over like when it's refused", async () => {
    const crash = new TypeError("Broken.");
    server.failure = { with: crash };
    ola.setPassage("1", { title: "Typed" });
    await pause();
    expect(reported).toEqual([crash]);
    expect(ola.notes).toEqual(["This couldn't be saved: Broken."]);
    expect(ola.passage("1").title).toBe("P1");
    expect(ola.status().saving).toBe("saved");
  });

  it("hears of a save that can't even begin after typing", async () => {
    const crash = new TypeError("Not yet.");
    const store = { save: () => { throw crash; }, texts: () => [] };
    const session = createEditingSession(server.content(), store, { changed: () => {}, note: () => {}, nameOf: () => undefined });
    session.setMayWrite(true);
    session.change((scene) => ({ ...scene, title: "Typed" }));
    expect(reported).toEqual([]);
    await pause();
    expect(reported).toEqual([crash]);
    session.close();
  });

  it("hears of a save that breaks after closing", async () => {
    const who = server.join("Eli");
    const crash = new TypeError("Broken too.");
    server.failure = { with: crash };
    who.setPassage("1", { voiceId: "7" });
    who.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(reported).toEqual([crash]);
    expect(who.notes).toEqual([]);
  });

  it("never hears of a save that's lost or refused, whatever becomes of it", async () => {
    const runtime = startRuntime(Layer.empty);
    for (const error of [new Interrupted(), new Refused("No.")]) {
      runtime.runFork(Effect.fail(error));
      runtime.runFork(Effect.die(error));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(reported).toEqual([]);
  });
});

describe("a closed session", () => {
  /** Someone who closes theirs, which the others don't notice. */
  const eli = () => {
    const changed = vi.fn();
    return { ...server.join("Eli", changed), changed };
  };
  /** Nothing is left to happen, and nothing did. */
  const expectQuiet = async (who: ReturnType<typeof eli>, sent: number) => {
    expect(vi.getTimerCount()).toBe(0);
    who.changed.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.sent).toBe(sent);
    expect(who.changed).not.toHaveBeenCalled();
    expect(who.notes).toEqual([]);
    expect(who.status()).toMatchObject({ canEdit: false, canUndo: false });
  };

  it("doesn't save what was being typed", async () => {
    const who = eli();
    who.setPassage("1", { title: "Typed" });
    who.close();
    await expectQuiet(who, 0);
    expect(ana.passage("1").title).toBe("P1");
  });

  it.each([["saved", undefined], ["refused", new Refused("No.")], ["lost", new Interrupted()]])("doesn't act on a save that's %s afterwards", async (_how, failure) => {
    const who = eli();
    let answer!: () => void;
    server.hold = new Promise((resolve) => { answer = resolve; });
    who.setPassage("1", { voiceId: "7" });
    who.setPassage("1", { title: "Typed" });
    who.close();
    if (failure) server.failure = { with: failure };
    answer();
    await expectQuiet(who, 1);
    expect(ana.passage("1")).toMatchObject({ voiceId: failure ? null : "7", title: "P1" });
  });

  it("doesn't go on waiting for the connection", async () => {
    const who = eli();
    who.setConnected(false);
    who.setPassage("1", { title: "Typed" });
    await vi.advanceTimersByTimeAsync(5000);
    who.close();
    await expectQuiet(who, 0);
    expect(who.status().saving).toBe("reconnecting");
  });
});

describe("undo", () => {
  it("takes back one thing at a time, and a burst of typing as one", async () => {
    ola.setPassage("1", { voiceId: "7" });
    for (const text of ["F", "Fo", "Fog"]) ola.setPassage("1", { text });
    for (const title of ["A", "AB"]) ola.setPassage("1", { title });
    ola.setPassage("1", { text: "Fog!" });
    const seen = () => [ola.passage("1").voiceId, ola.passage("1").text, ola.passage("1").title];
    const states = [[null, "", "P1"], ["7", "", "P1"], ["7", "Fog", "P1"], ["7", "Fog", "AB"], ["7", "Fog!", "AB"]];
    expect(seen()).toEqual(states[4]);
    for (const state of states.slice(0, 4).reverse()) {
      ola.undo();
      expect(seen()).toEqual(state);
    }
    expect(ola.status().canUndo).toBe(false);
    for (const state of states.slice(1)) {
      ola.redo();
      expect(seen()).toEqual(state);
    }
    expect(ola.status().canRedo).toBe(false);
    await pause();
    expect(ana.passage("1")).toEqual(ola.passage("1"));
    expect(ola.notes).toEqual([]);
  });

  it("separates typing with a pause in between", async () => {
    ola.setPassage("1", { title: "One", text: "One" });
    await pause();
    ola.setPassage("1", { title: "One two" });
    await pause();
    ola.setPassage("1", { text: "One two" });
    ola.undo();
    expect(ola.passage("1")).toMatchObject({ title: "One two", text: "One" });
    ola.undo();
    expect(ola.passage("1").title).toBe("One");
    await pause();
  });

  it("never touches what others did", async () => {
    ola.setPassage("1", { title: "Ola's", text: "Mine." });
    await pause();
    ana.setPassage("1", { text: "Mine. And hers." });
    ana.setPassage("2", { title: "Ana's" });
    await pause();
    ola.undo();
    expect(ola.passage("1").title).toBe("P1");
    ola.undo();
    expect(ola.passage("1").text).toBe(" And hers.");
    expect(ola.passage("2").title).toBe("Ana's");
    expect(ola.status().canUndo).toBe(false);
    await pause();
  });

  it("skips what someone else has changed since, and says who", async () => {
    ola.setPassage("1", { title: "Ola's" });
    await pause();
    ana.setPassage("1", { title: "Ana's" });
    await pause();
    ola.undo();
    expect(ola.passage("1").title).toBe("Ana's");
    expect(ola.notes).toEqual(["Nothing was undone. Ana has changed this title since."]);
    expect(ola.status()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("undoes the rest of a step that others changed part of", async () => {
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, position: { x: 1, y: 1 } })) }));
    await pause();
    ana.setPassage("2", { position: { x: 50, y: 50 } });
    await pause();
    ola.undo();
    expect(ola.scene().nodes.map((node) => node.position.x)).toEqual([0, 50, 200]);
    expect(ola.notes).toEqual(["Part of this wasn't undone. Ana has changed this position since."]);
    ola.redo();
    expect(ola.scene().nodes.map((node) => node.position.x)).toEqual([1, 50, 1]);
    await pause();
  });

  it("brings back something deleted, and takes away something new", async () => {
    ola.add({ id: "4", title: "New", text: "Hello", options: [option("41", { text: "Go" })] });
    ola.setPassage("4", { title: "Newer" });
    ola.remove("2");
    ola.setPassage("1", { options: ola.passage("1").options.slice(1) });
    await pause();
    expect(ana.ids()).toEqual(["1", "3", "4"]);
    for (let i = 0; i < 4; i++) ola.undo();
    expect(ola.notes).toEqual([]);
    expect(ola.ids()).toEqual(["1", "2", "3"]);
    expect(ola.options()).toEqual(["11", "12", "13"]);
    for (let i = 0; i < 4; i++) ola.redo();
    await pause();
    expect(ana.passage("4")).toMatchObject({ title: "Newer", text: "Hello", options: [{ text: "Go" }] });
    expect([ana.ids(), ana.options()]).toEqual([["1", "3", "4"], ["12", "13"]]);
  });

  it("leaves something new alone once someone else has worked on it", async () => {
    const works: ((id: string) => void)[] = [
      (id) => ana.setPassage(id, { text: "Hers" }),
      (id) => ana.setPassage(id, { voiceId: "8" }),
      (id) => ana.setPassage(id, { options: [option(`${id}9`)] }),
      (id) => ana.change((scene) => ({ ...scene, startNodeId: id })),
    ];
    for (const [i, work] of works.entries()) {
      const id = `4${i}`;
      ola.add({ id });
      await pause();
      work(id);
      await pause();
      ola.undo();
      await pause();
      expect(ola.ids()).toContain(id);
      expect(ola.notes).toHaveLength(i + 1);
    }
  });

  it("skips typing in something that was deleted, or that someone replaced", async () => {
    ola.setPassage("2", { text: "Typed" });
    ola.setPassage("3", { text: "Typed" });
    await pause();
    ana.setPassage("3", { text: "" });
    ana.remove("2");
    await pause();
    ola.undo();
    ola.undo();
    expect(ola.notes).toEqual([
      "Nothing was undone. Someone has replaced what you typed there.",
      "Nothing was undone. What you typed that in was deleted.",
    ]);
    await pause();
  });

  it("can't go back to an Entry Point that's gone", async () => {
    ola.change((scene) => ({ ...scene, startNodeId: "2" }));
    await pause();
    ana.remove("1");
    await pause();
    ola.undo();
    expect(ola.scene().startNodeId).toBe("2");
    expect(ola.notes).toEqual(["Nothing was undone. The previous Entry Point was deleted."]);
  });

  it("can't set an Entry Point again that was deleted meanwhile", async () => {
    ola.change((scene) => ({ ...scene, startNodeId: "2" }));
    ola.undo();
    await pause();
    ana.remove("2");
    await pause();
    ola.redo();
    expect(ola.scene().startNodeId).toBe("1");
    expect(ola.notes).toEqual(["Nothing was redone. That Passage was deleted."]);
  });
});

describe("deleting", () => {
  it("keeps links to a deleted Passage, says who deleted it, and restores it whole", async () => {
    ola.setOption("11", { targetId: "2" });
    ola.setPassage("2", { text: "Still here" });
    await pause();
    ana.remove("2");
    await pause();
    expect(ola.scene().deletedPassages).toEqual([{ id: "2", title: "P2", deletedBy: "Ana" }]);
    expect(ana.scene().deletedPassages).toEqual([{ id: "2", title: "P2", deletedBy: undefined }]);
    expect(ola.passage("1").options[0].targetId).toBe("2");
    ola.restorePassage("2");
    await pause();
    expect(ana.passage("2").text).toBe("Still here");
    ola.undo();
    await pause();
    expect(ana.ids()).toEqual(["1", "3"]);
  });
});

describe("Checks", () => {
  const checkOf = (who: typeof ola, id = "11") => who.passage("1").options.find((each) => each.id === id)?.check;
  const setCheck = (who: typeof ola, change: Partial<Check>) => who.setOption("11", { check: { ...checkOf(who)!, ...change } });

  it("can be undone and redone one step at a time", async () => {
    const mutations = [{ id: "m", variableId: "5", op: "set" as const, value: 2 }];
    const seen = [checkOf(ana)];
    const steps = [
      () => ola.setOption("11", { check: check("91") }),
      () => setCheck(ola, { voiceId: "7" }),
      () => setCheck(ola, { difficulty: 14 }),
      () => setCheck(ola, { name: "sway" }),
      () => setCheck(ola, { failureTargetId: "2" }),
      () => setCheck(ola, { passive: true }),
      () => setCheck(ola, { onceOnly: true }),
      () => setCheck(ola, { success: { mutations, signals: [] } }),
      () => setCheck(ola, { failure: { mutations: [], signals: [{ id: "s", name: "laugh", fields: [] }] } }),
      () => ola.setOption("11", { check: undefined }),
    ];
    for (const step of steps) {
      step();
      await pause();
      expect(checkOf(ana)).toEqual(checkOf(ola));
      expect(checkOf(ana)).not.toEqual(seen.at(-1));
      seen.push(checkOf(ana));
    }
    // Making it Passive keeps the rest for when it's Active again.
    expect(seen[6]).toEqual({ ...seen[5], passive: true });
    for (const before of seen.slice(0, -1).toReversed()) {
      ola.undo();
      await pause();
      expect(checkOf(ana)).toEqual(before);
    }
    for (const after of seen.slice(1)) {
      ola.redo();
      await pause();
      expect(checkOf(ana)).toEqual(after);
    }
    expect(ola.notes).toEqual([]);
  });

  it("can be referred to by what's made together with them", async () => {
    const lock = [{ id: "m", checkId: "92", op: "lock" as const }];
    const failed = { kind: "check" as const, checkId: "92", result: "failed" as const };
    ola.change((scene) => ({
      ...scene, nodes: [
        { ...scene.nodes[0], check: check("91", { failure: { mutations: lock, signals: [] } }) },
        ...scene.nodes.slice(1),
        { id: "4", title: "", voiceId: null, text: "", position: { x: 0, y: 0 }, options: [
          option("41", { condition: failed, mutations: lock }), option("42", { check: check("92", { success: { mutations: lock, signals: [] } }) }),
        ] },
      ],
    }));
    await pause();
    const [{ edits }] = server.saves;
    const created = edits.findIndex((edit) => edit.of === "check" && edit.id === "92" && edit.field === "created");
    // The server refuses what refers to one that doesn't exist yet.
    const referring = edits.flatMap((edit, index) => (JSON.stringify(edit.value)?.includes('"92"') ? [index] : []));
    expect(referring).toHaveLength(4);
    expect(Math.min(...referring)).toBeGreaterThan(created);
    expect(ana.passage("4").options).toMatchObject([{ condition: failed, mutations: lock }, { check: { success: { mutations: lock } } }]);
  });

  it("are still known by name after they're deleted, also with what they were on", async () => {
    const deleted = () => ola.scene().deletedChecks;
    ola.add({ id: "4", options: [option("41", { check: check("91") })] });
    ola.setOption("11", { check: check("92") });
    ola.setPassage("2", { check: check("93") });
    await pause();
    expect(deleted()).toEqual([]);
    ola.setOption("11", { check: undefined });
    expect(deleted()).toEqual([{ id: "92", name: "check92" }]);
    ola.setPassage("4", { options: [] });
    ola.remove("2");
    await pause();
    expect(new Set(ana.scene().deletedChecks.map(({ id }) => id))).toEqual(new Set(["91", "92", "93"]));
    ola.undo();
    expect(deleted().map(({ id }) => id)).not.toContain("93");
  });

  it("only sends what changed", async () => {
    ola.setOption("11", { check: check("91") });
    await pause();
    setCheck(ola, { voiceId: "7" });
    await pause();
    expect(server.saves.at(-1)!.edits).toEqual([{ of: "check", id: "91", field: "voiceId", value: "7" }]);
  });

  it("keeps both sides when two people change one at once", async () => {
    ola.setOption("11", { check: check("91") });
    await pause();
    setCheck(ola, { difficulty: 3 });
    setCheck(ana, { failureTargetId: "2" });
    await pause();
    expect(checkOf(ola)).toMatchObject({ difficulty: 3, failureTargetId: "2" });
  });

  it("come and go with their Response Option and Passage", async () => {
    ola.add({ id: "4", options: [option("41", { check: check("91") })] });
    await pause();
    const has = () => ana.passage("4")?.options[0]?.check?.id;
    ola.setPassage("4", { options: [] });
    await pause();
    expect(has()).toBeUndefined();
    ola.undo();
    await pause();
    expect(has()).toBe("91");
    ola.undo();
    await pause();
    expect(ana.ids()).toEqual(["1", "2", "3"]);
    ola.redo();
    await pause();
    expect(has()).toBe("91");
  });

  it("never number more than one, whoever adds or restores another", async () => {
    ola.setOption("11", { check: check("91") });
    ana.setOption("11", { check: check("92") });
    await pause();
    expect(checkOf(ola)?.id).toBe(checkOf(ana)?.id);
    ola.notes.length = 0;

    ola.setOption("11", { check: undefined });
    await pause();
    ana.setOption("11", { check: check("93") });
    await pause();
    ola.undo();
    await pause();
    expect(ola.notes).toEqual(["Nothing was undone. There's another Check now."]);
    expect(checkOf(ana)?.id).toBe("93");
  });

  it("can be on a Passage itself, beside those of its Response Options", async () => {
    const own = (who: typeof ola, id = "1") => who.passage(id)?.check;
    // Nobody has chosen yet where failure leads.
    const unchosen = check("91", { passive: true, failureTargetId: undefined });
    const steps = [
      () => ola.setPassage("1", { check: unchosen }),
      () => ola.setPassage("1", { check: { ...own(ola)!, failureTargetId: "2" } }),
      () => ola.setPassage("1", { check: { ...own(ola)!, failureTargetId: null } }),
      () => ola.setPassage("1", { check: { ...own(ola)!, failureTargetId: undefined } }),
      () => ola.setPassage("1", { check: undefined }),
    ];
    ola.setOption("11", { check: check("90") });
    await pause();
    const seen = [own(ana)];
    for (const step of steps) {
      step();
      await pause();
      seen.push(own(ana));
    }
    expect(seen.map((each) => each && each.failureTargetId)).toEqual([undefined, undefined, "2", null, undefined, undefined]);
    expect(seen[1]).toEqual(unchosen);
    for (const before of seen.slice(0, -1).toReversed()) {
      ola.undo();
      await pause();
      expect(own(ana)).toEqual(before);
    }
    expect(checkOf(ana)?.id).toBe("90");

    ola.add({ id: "4", check: { ...unchosen, id: "92" } });
    await pause();
    for (const [step, isThere] of [["undo", false], ["redo", true]] as const) {
      ola[step]();
      await pause();
      expect(own(ana, "4")?.id).toBe(isThere ? "92" : undefined);
    }
    expect(ola.notes).toEqual([]);
  });

  it("make way on a Passage too when two people add one at once", async () => {
    ola.setPassage("1", { title: "Gate", check: check("91", { passive: true }) });
    ana.setPassage("1", { check: check("92", { passive: true }) });
    await pause();
    expect(ola.passage("1").check?.id).toBe("92");
    expect(ola.notes).toEqual(["Ana added a Check to “Gate” at the same time, which replaced yours. It comes back if they undo that."]);
    ana.undo();
    await pause();
    expect(ola.passage("1").check?.id).toBe("91");
    ana.setPassage("1", { check: undefined });
    await pause();
    ana.setPassage("1", { check: check("93", { passive: true }) });
    await pause();
    ola.undo();
    expect(ola.passage("1").check?.id).toBe("93");
  });

  it("that make way for another one come back, and nobody loses theirs without being told", async () => {
    ola.setOption("11", { text: "Talk him round", check: check("91", { difficulty: 3 }) });
    ana.setOption("11", { check: check("92") });
    await pause();
    // Hers arrived last.
    expect([checkOf(ola)?.id, checkOf(ana)?.id]).toEqual(["92", "92"]);
    expect(ola.notes).toEqual([
      "Ana added a Check to “Talk him round” at the same time, which replaced yours. It comes back if they undo that.",
    ]);
    expect(ana.notes).toEqual([]);

    setCheck(ana, { voiceId: "7" });
    await pause();
    ana.undo();
    ana.undo();
    await pause();
    expect(checkOf(ola)).toEqual(check("91", { difficulty: 3 }));
    expect(checkOf(ana)).toEqual(checkOf(ola));

    // It doesn't make way a second time, now that Ana can see it.
    ana.redo();
    expect(ana.notes).toEqual(["Nothing was redone. There's another Check now."]);
    expect(checkOf(ana)?.id).toBe("91");
  });

  it("say who replaced them when someone tries to undo adding them", async () => {
    ola.setOption("11", { check: check("91") });
    ana.setOption("11", { check: check("92") });
    await pause();
    ola.undo();
    expect(ola.notes.at(-1)).toBe("Nothing was undone. Ana has replaced that Check.");
    expect(checkOf(ola)?.id).toBe("92");
  });

  it("that someone removed on purpose stay away when what came after is undone", async () => {
    ola.setOption("11", { check: check("91") });
    await pause();
    ana.setOption("11", { check: undefined });
    await pause();
    ana.setOption("11", { check: check("92") });
    await pause();
    ana.undo();
    await pause();
    expect(checkOf(ola)).toBeUndefined();
    expect(ola.notes).toEqual([]);
  });

  it("can be undone when the server had to number their name", async () => {
    ola.setOption("11", { check: check("91", { name: "sway" }) });
    ana.setOption("12", { check: check("92", { name: "sway" }) });
    await pause();
    expect(checkOf(ola, "12")?.name).toBe("sway2");
    ana.setOption("12", { check: { ...checkOf(ana, "12")!, name: "charm" } });
    setCheck(ola, { name: "charm" });
    await pause();
    expect([checkOf(ana)?.name, checkOf(ana, "12")?.name]).toEqual(["charm2", "charm"]);

    ola.undo();
    await pause();
    expect(checkOf(ola)?.name).toBe("sway");
    ola.redo();
    await pause();
    expect(checkOf(ola)?.name).toBe("charm2");
    for (const who of [ola, ola, ana, ana]) {
      who.undo();
      await pause();
    }
    expect([checkOf(ana), checkOf(ana, "12")]).toEqual([undefined, undefined]);
    expect([ola.notes, ana.notes]).toEqual([[], []]);
  });

  it("can be undone when they were numbered and replaced before the person heard of either", async () => {
    ola.setOption("12", { check: check("90", { name: "sway" }) });
    await pause();
    let tellEveryone = () => {};
    server.news = new Promise((resolve) => { tellEveryone = resolve; });
    ola.setOption("11", { check: check("91", { name: "sway" }) });
    ana.setOption("11", { check: check("92", { name: "sway" }) });
    await pause();
    tellEveryone();
    await pause();
    ana.undo();
    await pause();
    expect(checkOf(ola)).toMatchObject({ id: "91", name: "sway2" });
    ola.undo();
    await pause();
    expect(checkOf(ana)).toBeUndefined();
  });

  it("keep a name that someone else gave them, also one with a number", async () => {
    ola.setOption("11", { check: check("91") });
    await pause();
    setCheck(ola, { name: "door" });
    await pause();
    setCheck(ana, { name: "door2" });
    await pause();
    ola.undo();
    expect(checkOf(ola)?.name).toBe("door2");
    expect(ola.notes).toEqual(["Nothing was undone. Ana has changed this name since."]);
  });

  it("stay as they are when what they're on was deleted since", async () => {
    ola.add({ id: "4", check: check("91"), options: [option("41", { check: check("92") })] });
    ola.setOption("11", { check: check("93") });
    await pause();
    const change = (of: PassageNode) => ({
      check: { ...of.check!, difficulty: 3 }, options: of.options.map((each) => ({ ...each, check: { ...each.check!, difficulty: 3 } })),
    });
    ola.setPassage("4", change(ola.passage("4")));
    setCheck(ola, { difficulty: 3 });
    await pause();
    const { saves } = server;
    const before = saves.length;
    ana.remove("4");
    ana.setPassage("1", { options: [] });
    await pause();
    ola.undo();
    ola.undo();
    await pause();
    expect(ola.notes).toEqual([
      "Nothing was undone. What had this difficulty was deleted.",
      "2 things weren't undone, because they have changed since.",
    ]);
    expect(saves.slice(before).flatMap(({ edits }) => edits).filter((edit) => edit.of === "check" && edit.field === "difficulty")).toEqual([]);
    ana.restorePassage("4");
    await pause();
    expect(ola.passage("4")).toMatchObject({ check: { difficulty: 3 }, options: [{ check: { difficulty: 3 } }] });
  });

  it("only go away with a new Passage, and come back with it when someone else restores that", async () => {
    ola.add({ id: "4", check: check("91"), options: [option("41", { check: check("92") })] });
    await pause();
    ola.undo();
    await pause();
    expect(server.saves.at(-1)!.edits).toEqual([{ of: "passage", id: "4", field: "deleted", value: true }]);
    ana.restorePassage("4");
    await pause();
    expect(ola.passage("4")).toMatchObject({ check: { id: "91" }, options: [{ check: { id: "92" } }] });
  });

  it("keep their new Passage from being taken away once someone else has worked on them", async () => {
    ola.add({ id: "4", check: check("91") });
    await pause();
    ana.setPassage("4", { check: { ...ana.passage("4").check!, difficulty: 3 } });
    await pause();
    ola.undo();
    await pause();
    expect(ana.passage("4")?.check?.difficulty).toBe(3);
    expect(ola.notes).toEqual(["Nothing was undone. Someone else has worked on that new Passage. You can still delete it."]);
  });

  it("aren't taken away again once someone else has worked on them", async () => {
    ola.setOption("11", { check: check("91") });
    await pause();
    setCheck(ana, { voiceId: "7" });
    await pause();
    ola.undo();
    await pause();
    expect(checkOf(ana)?.voiceId).toBe("7");
    expect(ola.notes).toEqual(["Nothing was undone. Someone else has worked on that new Check. You can still delete it."]);
  });
});

describe("places", () => {
  it("moves as few as it can, and always ends up in the right order", () => {
    const old = new Map([["a", 0], ["b", 1], ["c", 2], ["d", 2]]);
    const cases: [string[], number][] = [
      [["a", "b", "c"], 0], [["c", "a", "b"], 1], [["b", "a", "c"], 1], [["c", "b", "a"], 2],
      [["a", "new", "b", "c"], 1], [["new", "a"], 1], [["x", "y"], 2], [["a", "c", "d"], 1],
    ];
    for (const [ids, moved] of cases) {
      const places = placesFor(ids, (id) => old.get(id));
      expect(places.size, ids.join()).toBe(moved);
      const result = ids.map((id) => places.get(id) ?? old.get(id)!);
      expect(result, ids.join()).toEqual([...new Set(result)].sort((a, b) => a - b));
    }
  });

  it("never runs out of room between two others", () => {
    const places = new Map([["a", 0], ["b", 1]]);
    let ids = ["a", "b"];
    for (let i = 0; i < 200; i++) {
      ids = [ids[0], `n${i}`, ...ids.slice(1)];
      for (const [id, place] of placesFor(ids, (each) => places.get(each))) places.set(id, place);
      const result = ids.map((id) => places.get(id)!);
      expect(result).toEqual([...new Set(result)].sort((a, b) => a - b));
    }
  });
});
