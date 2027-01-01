import { Cause, Effect, Layer, Logger } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freeName } from "../domain/checks";
import { type Source, addNode, link, removeNodes } from "../domain/nodes";
import { addPortal } from "../domain/portals";
import type { BranchNode, CheckNode, GraphNode, NodeOf, PassageNode, ResponseOption, Scene, Target } from "../domain/schema";
import { stackOnto, takeApart } from "../domain/stacks";
import { branch, check, effect, itemsOf, line, option, options as optionsNode, passage as passageNode, sequence, stack } from "../domain/testing";
import { alsoLogTo, startRuntime } from "../errors/errors";
import { type Content, type Edit, type NodeRecord, applyEdits, placesFor, recordsOf } from "./content";
import { type EditingSession, Interrupted, Refused, createEditingSession } from "./session";
import type { TextUpdate } from "./texts";

/** The server, as far as an editing session can tell. Everyone hears of every edit at once. */
function createServer() {
  let content: Content = {
    name: "Dockside",
    start: "1",
    startPosition: { x: -200, y: 0 },
    nodes: new Map<string, NodeRecord>([
      ...["1", "2", "3"].map((id, i): [string, NodeRecord] => [
        id, { kind: "passage", name: `P${id}`, voiceId: null, next: null, position: { x: i * 100, y: 0 }, deleted: false, createdAt: i },
      ]),
      ["o", { kind: "options", name: "Pick", position: { x: 300, y: 0 }, deleted: false, createdAt: 3 }],
    ]),
    options: new Map(["11", "12", "13"].map((id, i) => [id, { nodeId: "o", place: i, next: null, deleted: false }])),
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
    /** Something it doesn't let anyone delete. */
    kept: undefined as string | undefined,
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
          const refusal = whyRefused(content, edits, updates, server.kept);
          if (refusal) yield* fail(new Refused(refusal));
          saves.push({ edits, texts: updates });
          content = applyEdits(content, edits);
          const nodes = new Map(content.nodes);
          for (const [id, node] of nodes) {
            if (node.kind !== "check" || node.deleted) continue;
            // As the server does.
            const taken = [...nodes].flatMap(([other, each]) => (other !== id && each.kind === "check" && !each.deleted ? [each.code] : []));
            const isNamed = edits.some((edit) => edit.of === "node" && edit.id === id && (edit.field === "code" || edit.field === "created" || edit.field === "deleted"));
            if (isNamed) nodes.set(id, { ...node, code: freeName(node.code, taken) });
          }
          content = { ...content, nodes };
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

      const node = (id: string) => session.scene().nodes.find((node) => node.id === id)!;
      const passage = (id: string) => node(id) as PassageNode;
      const set = <N extends GraphNode>(id: string, change: Partial<N>) =>
        session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.id === id ? { ...node, ...change } : node)) }));
      const options = () => (node("o") as NodeOf<"options">).options;
      return {
        ...session,
        notes,
        node,
        passage,
        set,
        setPassage: (id: string, change: Partial<PassageNode>) => set(id, change),
        ids: () => session.scene().nodes.map((node) => node.id),
        option: (id: string) => options().find((option) => option.id === id)!,
        options: () => options().map((option) => option.id),
        /** In this order. */
        setOptions: (...list: Array<string | ResponseOption>) =>
          set<NodeOf<"options">>("o", { options: list.map((each) => (typeof each === "string" ? options().find(({ id }) => id === each)! : each)) }),
        setOption: (id: string, change: Partial<ResponseOption>) =>
          set<NodeOf<"options">>("o", { options: options().map((option) => (option.id === id ? { ...option, ...change } : option)) }),
        link: (nodeId: string | null, target: Target, key = "next") => session.change((scene) => link(scene, { nodeId, key } satisfies Source, target)),
        add: (...nodes: GraphNode[]) => session.change((scene) => ({ ...scene, nodes: [...scene.nodes, ...nodes] })),
        remove: (...ids: string[]) => session.change((scene) => removeNodes(scene, new Set(ids))),
      };
    },
  };
  return server;
}

/** The first thing that the server would refuse. It has more reasons, but these are what two people run into. */
function whyRefused(content: Content, edits: ReadonlyArray<Edit>, texts: ReadonlyArray<TextUpdate>, kept?: string): string | undefined {
  const linksOf = (edit: Edit): unknown[] => {
    if (edit.field === "start" || edit.field === "link" || edit.field === "next") return [edit.value];
    if (edit.field === "within") return [edit.value?.stackId];
    return edit.field === "cases" || edit.field === "turns" ? edit.value.map(({ next }) => next) : [];
  };
  for (const edit of edits) {
    for (const id of linksOf(edit)) if (typeof id === "string" && !content.nodes.has(id)) return `There's no Node ${id}.`;
    if (edit.of !== "conversation") {
      if (edit.field !== "created" && !recordsOf(content, edit.of).has(edit.id)) return `There's no ${edit.of} ${edit.id}.`;
      if (edit.field === "deleted" && edit.value && edit.id === kept) return "It has to stay.";
      if (edit.field === "voiceId" && edit.value === "elsewhere") return "This Voice isn't in this Game.";
      if (edit.field === "created" && edit.of === "option" && edit.id.startsWith("full")) return "Options can have up to 50 Response Options.";
    }
    content = applyEdits(content, [edit]);
  }
  const lost = texts.find(({ of, id }) => !(of === "passage" ? content.nodes : content.options).has(id));
  return lost && `There's no ${lost.of} ${lost.id}.`;
}

const fail = (error: Error) =>
  error instanceof Interrupted || error instanceof Refused ? Effect.fail(error) : Effect.die(error);

/** A new Passage, which nobody gave a name or anything else. */
const blank = (id: string, change: Partial<PassageNode> = {}) => passageNode(id, null, { text: "", ...change });
const isSway = { kind: "check" as const, checkId: "91", result: "succeeded" as const };

/** Long enough for typing to be saved, and for the next to count as another step. */
const pause = () => vi.advanceTimersByTimeAsync(1100);

let server: ReturnType<typeof createServer>;
let ola: ReturnType<typeof server.join>;
let ana: ReturnType<typeof server.join>;
const scenes = (): Scene[] => [ola.scene(), ana.scene()].map(({ deletedNodes, ...scene }) => ({
  ...scene, deletedNodes: deletedNodes.map(({ node }) => ({ node })),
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

    for (const name of ["H", "Ha", "Har"]) {
      ola.setPassage("1", { name });
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(ola.passage("1").name).toBe("Har");
    expect(ana.passage("1").name).toBe("P1");
    await vi.advanceTimersByTimeAsync(100);
    expect(ana.passage("1").name).toBe("Har");
    expect(server.saves).toHaveLength(2);
    expect(server.saves[1].edits).toHaveLength(1);
  });

  it("keeps every kind of Node, also one that's new, and every change to it", async () => {
    const mutations = [{ id: "m", variableId: "5", op: "increment" as const, value: 2 }, { id: "n", checkId: "91", op: "lock" as const }];
    const signals = [{ id: "s", name: "horn", fields: [{ name: "loud", value: true }] }];
    const condition = { kind: "compare" as const, variableId: "5", op: "gte" as const, value: 1 };
    const made: GraphNode[] = [
      passageNode("4", "91", { name: "New", text: "Hello", voiceId: "7", position: { x: 5, y: 6 } }),
      optionsNode("40", option("41", "4", { text: "Go", toneTag: "Calm", condition, hideWhenUnmet: true }), option("42", null, { condition: isSway })),
      check("91", "40", "50", { code: "sway", voiceId: "7", difficulty: 12.5, onceOnly: true, secret: true }),
      branch("50", "60", { id: "51", condition: isSway, next: "4" }, { id: "52", next: "70" }),
      { ...sequence("60", "70", null, "4"), after: "loop" },
      { ...effect("70", "80", ...mutations), signals },
      stack("80", "40", { ...line("81"), name: "Inside" }, { kind: "effect", id: "82", mutations, signals }),
    ];
    ola.add(...made);
    ola.change((scene) => ({ ...scene, title: "Pier", start: "4", startPosition: { x: -5, y: 7 } }));
    await pause();
    expect(ana.scene()).toMatchObject({ title: "Pier", start: "4", startPosition: { x: -5, y: 7 } });
    expect(made.map(({ id }) => ana.node(id))).toEqual(made);

    const change: Record<string, Partial<GraphNode>> = {
      50: { cases: [{ id: "52", condition, next: "4" }], otherwise: null }, 60: { turns: [], after: "stay" }, 70: { mutations: [], signals: [], next: null },
      91: { difficulty: 3, onceOnly: undefined, secret: undefined, success: null, failure: "4" },
    };
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, ...change[node.id] }) as GraphNode) }));
    await pause();
    for (const [id, changed] of Object.entries(change)) expect(ana.node(id)).toMatchObject(changed);
    ola.undo();
    await pause();
    expect(made.map(({ id }) => ana.node(id))).toEqual(made);
  });

  it("keeps both sides of what two people do at once", async () => {
    ola.setPassage("1", { name: "Ola's" });
    ana.setPassage("1", { position: { x: 9, y: 9 } });
    ola.setPassage("1", { text: "The harbor sleeps." });
    await pause();
    ola.setPassage("1", { text: "Tonight, the harbor sleeps." });
    ana.setPassage("1", { text: "The harbor sleeps. 🌊" });
    ola.setOption("11", { text: "Wait" });
    await pause();
    expect(ola.passage("1")).toMatchObject({ name: "Ola's", position: { x: 9, y: 9 }, text: "Tonight, the harbor sleeps. 🌊" });
    expect(ana.option("11").text).toBe("Wait");
  });

  it("puts Response Options in the same order for everyone", async () => {
    ola.setOptions("13", "11", "12");
    ana.setOptions("11", "12", "13", option("14"));
    await pause();
    expect(ola.options()).toEqual(["13", "11", "12", "14"]);
    ola.undo();
    await pause();
    expect(ana.options()).toEqual(["11", "12", "13", "14"]);
  });

  it("keeps both outcomes of a Check when two people link one each", async () => {
    ola.add(check("91"));
    await pause();
    ola.link("91", "1", "success");
    ana.link("91", "2", "failure");
    await pause();
    expect(ola.node("91")).toMatchObject({ success: "1", failure: "2" });
    ola.undo();
    await pause();
    expect(ana.node("91")).toMatchObject({ success: null, failure: "2" });
  });

  it("puts something new between two others as one step", async () => {
    ola.link("1", "2");
    ola.change((scene) => addNode(scene, "check", { x: 50, y: 0 }, { nodeId: "1", key: "next" }).graph);
    await pause();
    const added = ana.passage("1").next!;
    expect(ana.node(added)).toMatchObject({ kind: "check", success: "2", failure: "2" });
    ola.undo();
    await pause();
    expect([ana.passage("1").next, ana.ids()]).toEqual(["2", ["1", "2", "3", "o"]]);
    ola.redo();
    await pause();
    expect(ana.passage("1").next).toBe(added);
  });

  it("goes back to what the server has when it refuses", async () => {
    ola.setPassage("1", { text: "Kept" });
    await pause();
    server.failure = { with: new Refused("You can read this Conversation, but not change it.") };
    ola.setPassage("1", { name: "Refused", text: "Refused" });
    ola.add(blank("4"));
    await pause();
    expect(ola.passage("1")).toMatchObject({ name: "P1", text: "Kept" });
    expect(ola.ids()).toEqual(["1", "2", "3", "o"]);
    expect(ola.notes).toEqual(["This couldn't be saved: You can read this Conversation, but not change it. Some of your other changes couldn't be saved either."]);
    expect(ola.status()).toMatchObject({ saving: "saved", canUndo: false });
  });

  it("still sends what was typed before losing Write", async () => {
    ola.setPassage("1", { name: "Typed" });
    ola.setMayWrite(false);
    expect(ola.status()).toMatchObject({ saving: "saving", canEdit: false });
    await pause();
    expect(ana.passage("1").name).toBe("Typed");
  });

  it("changes nothing without Write", () => {
    ola.setMayWrite(false);
    ola.setPassage("1", { name: "No" });
    expect(ola.passage("1").name).toBe("P1");
    expect(ola.status().saving).toBe("saved");
  });
});

describe("Stacks and portals", () => {
  const into = (who: typeof ola, id: string, onto: string, index: number) => {
    let made = "";
    who.change((scene) => { const { graph, id: stackId } = stackOnto(scene, id, onto, index); made = stackId; return graph; });
    return made;
  };
  const inside = (who: typeof ola, id: string) => itemsOf(who.node(id));

  it("keep what's in them the same Nodes, whoever works on those meanwhile", async () => {
    ola.link("1", "2");
    ola.setPassage("2", { text: "Fog." });
    await pause();
    const id = into(ola, "2", "1", 1);
    ana.setPassage("2", { text: "Thick fog." });
    await pause();
    expect(inside(ana, id)).toEqual(["1", "2"]);
    expect(ana.node(id)).toMatchObject({ items: [{}, { text: "Thick fog." }] });
    expect(ana.scene().start).toBe(id);
    ola.undo();
    await pause();
    expect(ana.ids()).toEqual(["1", "2", "3", "o"]);
    expect(ana.scene().start).toBe("1");
    expect([ana.passage("1").next, ana.passage("2").text]).toEqual(["2", "Thick fog."]);
  });

  it("can be taken apart and put back", async () => {
    const id = into(ola, "2", "1", 1);
    ola.link(id, "3");
    ola.change((scene) => takeApart(scene, id).graph);
    await pause();
    expect([ana.passage("1").next, ana.passage("2").next, ana.scene().start]).toEqual(["2", "3", "1"]);
    ola.undo();
    await pause();
    expect(inside(ana, id)).toEqual(["1", "2"]);
    expect(ana.node(id)).toMatchObject({ next: "3" });
  });

  it("take what's in them along when they're deleted, and bring it back", async () => {
    const id = into(ola, "2", "1", 1);
    await pause();
    ola.setPassage("3", { next: id });
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) =>
      (node.kind === "stack" ? { ...node, items: node.items.map((item) => ({ ...item, name: "Renamed" })) } : node)) }));
    await pause();
    ana.remove(id);
    await pause();
    expect(ola.ids()).toEqual(["3", "o"]);
    expect([ola.passage("3").next, ola.scene().start]).toEqual([null, null]);
    ola.undo();
    expect(ola.notes).toEqual([expect.stringMatching(/^2 things weren't undone/)]);
    ola.restoreNode(id);
    await pause();
    expect(ana.node(id)).toMatchObject({ items: [{ id: "1", name: "Renamed" }, { id: "2", name: "Renamed" }] });
    expect([ana.passage("3").next, ana.scene().start]).toEqual([id, id]);
  });

  it("don't bring something back into a Stack that's gone", async () => {
    const id = into(ola, "2", "1", 1);
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.kind === "stack" ? { ...node, items: node.items.slice(0, 1) } : node)) }));
    await pause();
    ana.remove(id);
    await pause();
    ola.undo();
    expect(ola.notes).toEqual(["Nothing was undone. The Stack it's in was deleted."]);
  });

  it("come and go in pairs", async () => {
    ola.link("1", "2");
    let id = "";
    ola.change((scene) => { const added = addPortal(scene, { x: 1, y: 1 }, { nodeId: "1", key: "next" }); id = added.id; return added.graph; });
    await pause();
    const kinds = () => ana.scene().nodes.map(({ kind }) => kind).filter((kind) => kind === "portal" || kind === "exit").sort();
    expect([ana.passage("1").next, kinds()]).toEqual([id, ["exit", "portal"]]);
    ana.remove(id);
    await pause();
    expect(kinds()).toEqual([]);
    ola.restoreNode(id);
    await pause();
    expect([ana.passage("1").next, kinds()]).toEqual([id, ["exit", "portal"]]);
    ola.undo();
    ola.undo();
    await pause();
    expect([ana.passage("1").next, kinds()]).toEqual(["2", []]);
  });
});

describe("Branches", () => {
  const cases = (who: typeof ola) => (who.node("50") as BranchNode).cases;

  it("don't undo cases that someone else has changed since", async () => {
    ola.add(branch("50", null));
    ola.set<BranchNode>("50", { cases: [{ id: "a", next: "2" }] });
    await pause();
    ana.set<BranchNode>("50", { cases: [...cases(ana), { id: "b", next: "3" }] });
    await pause();
    ola.undo();
    expect(ola.notes).toEqual(["Nothing was undone. Ana has changed this list of cases since."]);
    expect(cases(ola)).toHaveLength(2);
  });

  it("keep where someone else linked a case while they're put in another order", async () => {
    ola.add(branch("50", null, { id: "a", next: "1" }, { id: "b", next: null }));
    await pause();
    const [a, b] = cases(ola);
    ana.set<BranchNode>("50", { cases: [{ ...a, next: "2" }, b] });
    ola.set<BranchNode>("50", { cases: [b, a] });
    await pause();
    const both = [{ id: "b", next: null }, { id: "a", next: "2" }];
    for (const who of [ola, ana]) expect(cases(who)).toMatchObject(both);
    ola.undo();
    await pause();
    for (const who of [ola, ana]) expect(cases(who)).toMatchObject(both.toReversed());
    ana.undo();
    await pause();
    expect([cases(ola), ola.notes, ana.notes]).toMatchObject([[{ id: "a", next: "1" }, { id: "b" }], [], []]);
  });
});

describe("a lost connection", () => {
  it("sends everything again, whether or not it had arrived", async () => {
    for (const after of [false, true]) {
      server.failure = { with: new Interrupted(), after };
      const id = after ? "5" : "4";
      ola.add(passageNode(id, null, { name: "Pier", text: "Fog" }), optionsNode(`${id}0`, option(`${id}1`)));
      ola.setConnected(false);
      ola.setPassage(id, { text: "Thick fog" });
      await vi.advanceTimersByTimeAsync(500);
      expect(ola.status()).toMatchObject({ saving: "reconnecting", canEdit: true });
      server.failure = undefined;
      ola.setConnected(true);
      await pause();
      expect(ana.passage(id)).toMatchObject({ name: "Pier", text: "Thick fog" });
      expect(ana.node(`${id}0`)).toMatchObject({ options: [{ id: `${id}1` }] });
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
    ola.setPassage("1", { name: "In time" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ola.status()).toMatchObject({ saving: "paused", canEdit: false });
    ola.setPassage("1", { name: "Too late" });
    ola.setConnected(true);
    await pause();
    expect(ana.passage("1").name).toBe("In time");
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
    ola.setPassage("1", { name: "Last words" });
    await ola.flush();
    expect(ana.passage("1").name).toBe("Last words");
  });
});

describe("something the server refuses", () => {
  const other = "Some of your other changes couldn't be saved either.";

  it("is all that's lost, and what came before can still be undone", async () => {
    ola.setPassage("2", { name: "Before" });
    await pause();
    // At the same moment, before either hears of the other.
    ola.setConnected(false);
    ola.setPassage("1", { name: "Typed", text: "Typed" });
    ola.setPassage("3", { voiceId: "elsewhere" });
    ola.setPassage("2", { position: { x: 7, y: 7 }, text: "Also typed" });
    await pause();
    ola.setConnected(true);
    await pause();
    expect(ana.passage("1")).toMatchObject({ name: "Typed", text: "Typed" });
    expect(ana.passage("2")).toMatchObject({ name: "Before", position: { x: 7, y: 7 }, text: "Also typed" });
    expect(ola.passage("3").voiceId).toBe(null);
    expect(ola.notes).toEqual(["This couldn't be saved: This Voice isn't in this Game."]);

    for (let i = 0; i < 10; i++) ola.undo();
    expect(ola.status().canUndo).toBe(false);
    await pause();
    expect(ana.passage("1")).toMatchObject({ name: "P1", text: "" });
    expect(ana.passage("2")).toMatchObject({ name: "P2", position: { x: 100, y: 0 }, text: "" });
    expect(ola.notes).toHaveLength(1);
    for (let i = 0; i < 10; i++) ola.redo();
    await pause();
    expect(ana.passage("2")).toMatchObject({ name: "Before", text: "Also typed" });
  });

  it("takes along what builds on it, and says so", async () => {
    ola.setPassage("1", { name: "Kept" });
    ola.setOptions("11", "12", "13", option("full1", "2", { text: "One too many" }));
    ola.setOption("full1", { text: "Even more" });
    await pause();
    expect(ana.passage("1")).toMatchObject({ name: "Kept" });
    expect(ola.options()).toEqual(["11", "12", "13"]);
    expect(ola.notes).toEqual([`This couldn't be saved: Options can have up to 50 Response Options. ${other}`]);
    ola.undo();
    expect(ola.passage("1").name).toBe("P1");
    expect(ola.status().canUndo).toBe(false);
    ola.redo();
    await pause();
    expect([ana.passage("1").name, ola.notes.length]).toEqual(["Kept", 1]);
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
    ola.setPassage("2", { name: "Before" });
    ola.add(blank("4"));
    await pause();
    ola.setConnected(false);
    ola.undo();
    server.kept = "4";
    await pause();
    ola.setConnected(true);
    await pause();
    expect(ola.ids()).toEqual(["1", "2", "3", "o", "4"]);
    expect(ola.status()).toMatchObject({ canRedo: false, canUndo: true });
    ola.undo();
    await pause();
    expect(ana.passage("2").name).toBe("P2");
  });

  it("doesn't keep the rest from being saved when the connection is lost halfway", async () => {
    ola.setConnected(false);
    ola.setPassage("1", { voiceId: "elsewhere" });
    ola.setPassage("2", { name: "Typed", text: "Typed" });
    server.failure = { with: new Interrupted(), from: 3 };
    ola.setConnected(true); // All of it is refused, then the Voice, and then the connection is gone.
    await vi.advanceTimersByTimeAsync(0);
    ola.setConnected(false);
    await pause();
    expect(ola.status().saving).toBe("reconnecting");
    server.failure = undefined;
    ola.setConnected(true);
    await pause();
    expect(ana.passage("2")).toMatchObject({ name: "Typed", text: "Typed" });
    expect(ola.passage("1").voiceId).toBe(null);
    expect(ola.notes).toEqual(["This couldn't be saved: This Voice isn't in this Game."]);
  });

  it("ends when it's everything", async () => {
    server.failure = { with: new Refused("No.") };
    ola.add(...Array.from({ length: 100 }, (_, i) => blank(`9${i}`, { text: "Fog" })));
    await pause();
    expect(server.sent).toBeLessThan(150);
    expect(ola.ids()).toEqual(["1", "2", "3", "o"]);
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
    ola.setPassage("1", { name: "Waiting" });
    ola.setPassage("1", { text: "Waiting" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await answer();
    await pause();
    expect(ana.passage("1")).toMatchObject({ name: "Waiting", text: "Waiting", voiceId: null });
    expect(ola.notes).toEqual(["This couldn't be saved: This Voice isn't in this Game."]);
    expect(flushed).toHaveBeenCalledWith(false);
    expect(server.sent).toBe(2);
    expect(await ola.flush()).toBe(true);
  });

  it("drops what waits when Write is gone, and asks only once", async () => {
    const answer = hold();
    ola.setPassage("1", { voiceId: "7" });
    ola.setPassage("1", { name: "Waiting", text: "Waiting" });
    ola.setMayWrite(false);
    server.failure = { with: new Refused("No.") };
    await answer();
    await pause();
    expect(ola.passage("1")).toMatchObject({ name: "P1", text: "", voiceId: null });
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
    ola.setPassage("1", { name: "Typed" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await vi.advanceTimersByTimeAsync(0);
    expect([server.sent, flushed.mock.calls.length]).toEqual([1, 0]);
    await answer();
    expect(ana.passage("1").name).toBe("Typed");
    expect(flushed).toHaveBeenCalled();
  });
});

describe("saving everything now", () => {
  it("starts at once, and has nothing to do when all is saved", async () => {
    await ola.flush();
    expect(server.sent).toBe(0);
    ola.setPassage("1", { name: "Typed" });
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
    ola.setPassage("1", { name: "Typed" });
    const flushed = vi.fn();
    void ola.flush().then(flushed);
    await pause();
    expect([server.sent, flushed.mock.calls.length, ola.status().unsaved]).toEqual([0, 0, true]);
    ola.setConnected(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ana.passage("1").name).toBe("Typed");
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
    ola.setPassage("1", { name: "Typed" });
    await pause();
    expect(reported).toEqual([crash]);
    expect(ola.notes).toEqual(["This couldn't be saved: Broken."]);
    expect(ola.passage("1").name).toBe("P1");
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
    who.setPassage("1", { name: "Typed" });
    who.close();
    await expectQuiet(who, 0);
    expect(ana.passage("1").name).toBe("P1");
  });

  it.each([["saved", undefined], ["refused", new Refused("No.")], ["lost", new Interrupted()]])("doesn't act on a save that's %s afterwards", async (_how, failure) => {
    const who = eli();
    let answer!: () => void;
    server.hold = new Promise((resolve) => { answer = resolve; });
    who.setPassage("1", { voiceId: "7" });
    who.setPassage("1", { name: "Typed" });
    who.close();
    if (failure) server.failure = { with: failure };
    answer();
    await expectQuiet(who, 1);
    expect(ana.passage("1")).toMatchObject({ voiceId: failure ? null : "7", name: "P1" });
  });

  it("doesn't go on waiting for the connection", async () => {
    const who = eli();
    who.setConnected(false);
    who.setPassage("1", { name: "Typed" });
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
    for (const name of ["A", "AB"]) ola.setPassage("1", { name });
    ola.setPassage("1", { text: "Fog!" });
    const seen = () => [ola.passage("1").voiceId, ola.passage("1").text, ola.passage("1").name];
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
    ola.setPassage("1", { name: "One", text: "One" });
    await pause();
    ola.setPassage("1", { name: "One two" });
    await pause();
    ola.setPassage("1", { text: "One two" });
    ola.undo();
    expect(ola.passage("1")).toMatchObject({ name: "One two", text: "One" });
    ola.undo();
    expect(ola.passage("1").name).toBe("One");
    await pause();
  });

  it("never touches what others did", async () => {
    ola.setPassage("1", { name: "Ola's", text: "Mine." });
    await pause();
    ana.setPassage("1", { text: "Mine. And hers." });
    ana.setPassage("2", { name: "Ana's" });
    await pause();
    ola.undo();
    expect(ola.passage("1").name).toBe("P1");
    ola.undo();
    expect(ola.passage("1").text).toBe(" And hers.");
    expect(ola.passage("2").name).toBe("Ana's");
    expect(ola.status().canUndo).toBe(false);
    await pause();
  });

  it("skips what someone else has changed since, and says who", async () => {
    ola.setPassage("1", { name: "Ola's" });
    await pause();
    ana.setPassage("1", { name: "Ana's" });
    await pause();
    ola.undo();
    expect(ola.passage("1").name).toBe("Ana's");
    expect(ola.notes).toEqual(["Nothing was undone. Ana has changed this name since."]);
    expect(ola.status()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("undoes the rest of a step that others changed part of", async () => {
    ola.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, position: { x: 1, y: 1 } })) }));
    await pause();
    ana.setPassage("2", { position: { x: 50, y: 50 } });
    await pause();
    ola.undo();
    expect(ola.scene().nodes.map((node) => node.position.x)).toEqual([0, 50, 200, 300]);
    expect(ola.notes).toEqual(["Part of this wasn't undone. Ana has changed this position since."]);
    ola.redo();
    expect(ola.scene().nodes.map((node) => node.position.x)).toEqual([1, 50, 1, 1]);
    await pause();
  });

  it("brings back something deleted, and takes away something new", async () => {
    ola.add(blank("4", { name: "New", text: "Hello" }), optionsNode("40", option("41", null, { text: "Go" })));
    ola.setPassage("4", { name: "Newer" });
    ola.remove("2");
    ola.setOptions("12", "13");
    await pause();
    expect(ana.ids()).toEqual(["1", "3", "o", "4", "40"]);
    for (let i = 0; i < 4; i++) ola.undo();
    expect(ola.notes).toEqual([]);
    expect(ola.ids()).toEqual(["1", "2", "3", "o"]);
    expect(ola.options()).toEqual(["11", "12", "13"]);
    for (let i = 0; i < 4; i++) ola.redo();
    await pause();
    expect(ana.passage("4")).toMatchObject({ name: "Newer", text: "Hello" });
    expect(ana.node("40")).toMatchObject({ options: [{ text: "Go" }] });
    expect([ana.ids(), ana.options()]).toEqual([["1", "3", "o", "4", "40"], ["12", "13"]]);
  });

  it("leaves something new alone once someone else has worked on it", async () => {
    const works: ((id: string) => void)[] = [
      (id) => ana.setPassage(id, { text: "Hers" }),
      (id) => ana.setPassage(id, { voiceId: "8" }),
      (id) => ana.link(id, "2"),
      (id) => ana.set<NodeOf<"options">>(`${id}0`, { options: [option(`${id}9`)] }),
    ];
    for (const [i, work] of works.entries()) {
      const id = `4${i}`;
      ola.add(blank(id), optionsNode(`${id}0`));
      await pause();
      work(id);
      await pause();
      ola.undo();
      await pause();
      expect(ola.ids()).toContain(i === 3 ? `${id}0` : id);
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

  it("goes back to a start that's gone by now, which then leads nowhere until it's restored", async () => {
    ola.link(null, "2");
    await pause();
    ana.remove("1");
    await pause();
    ola.undo();
    await pause();
    expect(ana.scene().start).toBe(null);
    ana.restoreNode("1");
    await pause();
    expect(ola.scene().start).toBe("1");
    expect(ola.notes).toEqual([]);
  });
});

describe("deleting", () => {
  it("keeps links to something deleted, says who deleted it, and restores it whole", async () => {
    ola.setOption("11", { next: "2" });
    ola.setPassage("2", { text: "Still here" });
    await pause();
    ana.remove("2");
    await pause();
    expect(ola.scene().deletedNodes).toMatchObject([{ node: { id: "2", name: "P2", text: "Still here" }, deletedBy: "Ana" }]);
    expect(ana.scene().deletedNodes[0].deletedBy).toBeUndefined();
    // Until it's back, the link ends the Conversation.
    expect(ola.option("11").next).toBe(null);
    ola.restoreNode("2");
    await pause();
    expect([ana.passage("2").text, ana.option("11").next]).toEqual(["Still here", "2"]);
    ola.undo();
    await pause();
    expect(ana.ids()).toEqual(["1", "3", "o"]);
  });

  it("lets others link what led there to something else", async () => {
    ola.link("1", "2");
    await pause();
    ana.remove("2");
    await pause();
    ola.link("1", "3");
    await pause();
    ana.undo();
    await pause();
    expect([ana.ids(), ana.passage("1").next]).toEqual([["1", "2", "3", "o"], "3"]);
  });
});

describe("Checks", () => {
  const set = (who: typeof ola, change: Partial<CheckNode>, id = "91") => who.set<CheckNode>(id, change);
  const code = (who: typeof ola, id = "91") => (who.node(id) as CheckNode | undefined)?.code;

  it("can be undone and redone one step at a time", async () => {
    const seen = [ana.node("91")];
    const steps = [
      () => ola.add(check("91")),
      () => set(ola, { voiceId: "7" }),
      () => set(ola, { difficulty: 14 }),
      () => set(ola, { code: "sway" }),
      () => set(ola, { failure: "2" }),
      () => set(ola, { success: "2" }),
      () => set(ola, { onceOnly: true }),
      () => ola.remove("91"),
    ];
    for (const step of steps) {
      step();
      await pause();
      expect(ana.node("91")).toEqual(ola.node("91"));
      expect(ana.node("91")).not.toEqual(seen.at(-1));
      seen.push(ana.node("91"));
    }
    for (const before of seen.slice(0, -1).toReversed()) {
      ola.undo();
      await pause();
      expect(ana.node("91")).toEqual(before);
    }
    for (const after of seen.slice(1)) {
      ola.redo();
      await pause();
      expect(ana.node("91")).toEqual(after);
    }
    expect(ola.notes).toEqual([]);
  });

  it("can be referred to by what's made together with them, in any order", async () => {
    ola.add(
      optionsNode("40", option("41", "91", { condition: isSway })), effect("70", "91", { id: "m", checkId: "91", op: "lock" }),
      branch("50", "91", { id: "51", condition: isSway, next: "91" }), check("91", "40", "50", { code: "sway" }),
    );
    await pause();
    const [{ edits }] = server.saves;
    const created = edits.findIndex((edit) => edit.of === "node" && edit.id === "91" && edit.field === "created");
    // The server refuses what refers to one that doesn't exist yet.
    const referring = edits.flatMap((edit, index) => (JSON.stringify(edit.value)?.includes('"91"') ? [index] : []));
    expect(referring.length).toBeGreaterThan(4);
    expect(Math.min(...referring)).toBeGreaterThan(created);
    expect(ana.node("70")).toMatchObject({ mutations: [{ checkId: "91" }], next: "91" });
  });

  it("only send what changed", async () => {
    ola.add(check("91"));
    await pause();
    set(ola, { voiceId: "7" });
    await pause();
    expect(server.saves.at(-1)!.edits).toEqual([{ of: "node", id: "91", field: "voiceId", value: "7" }]);
  });

  it("can be undone when the server had to number their code", async () => {
    ola.add(check("91", null, null, { code: "sway" }));
    ana.add(check("92", null, null, { code: "sway" }));
    await pause();
    expect(code(ola, "92")).toBe("sway2");
    set(ana, { code: "charm" }, "92");
    set(ola, { code: "charm" });
    await pause();
    expect([code(ana), code(ana, "92")]).toEqual(["charm2", "charm"]);

    ola.undo();
    await pause();
    expect(code(ola)).toBe("sway");
    ola.redo();
    await pause();
    expect(code(ola)).toBe("charm2");
    for (const who of [ola, ola, ana, ana]) {
      who.undo();
      await pause();
    }
    expect([code(ana), code(ana, "92")]).toEqual([undefined, undefined]);
    expect([ola.notes, ana.notes]).toEqual([[], []]);
  });

  it("keep a code that someone else gave them, also one with a number", async () => {
    ola.add(check("91"));
    await pause();
    set(ola, { code: "door" });
    await pause();
    set(ana, { code: "door2" });
    await pause();
    ola.undo();
    expect(code(ola)).toBe("door2");
    expect(ola.notes).toEqual(["Nothing was undone. Ana has changed this name in code since."]);
  });

  it("stay as they are once they're deleted", async () => {
    ola.add(check("91"));
    await pause();
    set(ola, { difficulty: 3 });
    await pause();
    ana.remove("91");
    await pause();
    const before = server.saves.length;
    ola.undo();
    await pause();
    expect(ola.notes).toEqual(["Nothing was undone. What had this difficulty was deleted."]);
    expect(server.saves).toHaveLength(before);
    ana.restoreNode("91");
    await pause();
    expect(ola.node("91")).toMatchObject({ difficulty: 3 });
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
