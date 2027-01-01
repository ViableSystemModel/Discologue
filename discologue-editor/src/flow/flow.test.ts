import { describe, expect, it } from "vitest";
import { arrange } from "./layout";
import { type Flow, type FlowNode, addNode, copyNodes, link, newItem, nodeIn, outletsOf, removeNodes, unfolded } from "./model";
import { addPortal, alongPortals, closePortals, linkToPortal } from "./portal";
import { type Playthrough, FRESH, answer, begin, choose, forAnotherTime, look, proceed, setLocked } from "./play";
import { findProblems } from "./problems";
import { EMPTY, SAMPLE } from "./sample";
import { createSketch, readFlow } from "./sketch";
import { cut, runAround, stackMore, stackOnto, stackRuns, takeApart } from "./stack";

const position = { x: 0, y: 0 };
const flowOf = (start: string | null, ...nodes: FlowNode[]): Flow => ({ ...EMPTY, start, nodes });
const passage = (id: string, next: string | null = null): FlowNode => ({ kind: "passage", id, position, voiceId: null, text: id, next });
const check = (id: string, success: string | null, failure: string | null, more = {}): FlowNode =>
  ({ kind: "check", id, code: id, position, voiceId: null, difficulty: 1, success, failure, ...more });
const options = (id: string, ...targets: (string | null)[]): FlowNode =>
  ({ kind: "options", id, position, options: targets.map((next, index) => ({ id: `${id}${index}`, text: `${next}`, next })) });
const effect = (id: string, next: string | null): FlowNode => ({ kind: "effect", id, position, mutations: [], signals: [], next });
const lines = (play: Playthrough) => play.log.flatMap((entry) => (entry.is === "line" ? [entry.text] : []));

/** Goes on until there's something to choose or answer. */
const read = (flow: Flow, play: Playthrough): Playthrough => (look(flow, play).standing === "continue" ? read(flow, proceed(flow, play)) : play);

describe("the sample", () => {
  const start = () => read(SAMPLE, begin(SAMPLE, FRESH));

  it("comes back to the same options with another line each time", () => {
    let play = start();
    const said: string[] = [];
    for (let i = 0; i < 4; i++) {
      play = read(SAMPLE, choose(SAMPLE, play, "o-duty"));
      expect(look(SAMPLE, play).list?.id).toBe("desk");
      said.push(look(SAMPLE, play).line!.id);
    }
    expect(said).toEqual(["back1", "back2", "back3", "back3"]);
  });

  it("waits for the game at a Check, and takes what it leads to into account", () => {
    let play = choose(SAMPLE, start(), "o-log");
    expect(look(SAMPLE, play)).toMatchObject({ standing: "check", check: { code: "read_logbook" } });
    expect(look(SAMPLE, start()).choices.find(({ option }) => option.id === "o-page")).toMatchObject({ isAvailable: false, isHidden: true });
    play = read(SAMPLE, answer(SAMPLE, play, true));
    expect(look(SAMPLE, play).choices.find(({ option }) => option.id === "o-page")).toMatchObject({ isAvailable: true, isHidden: false });
  });

  it("begins differently the next time, and keeps what happened", () => {
    const again = begin(SAMPLE, forAnotherTime(SAMPLE, start().state));
    expect(look(SAMPLE, again)).toMatchObject({ standing: "choose", line: { id: "again" } });
  });

  it("has nothing to fix, and nothing on top of anything else", () => {
    expect(findProblems(SAMPLE)).toEqual([]);
    expect(new Set(SAMPLE.nodes.map((node) => JSON.stringify(node.position))).size).toBe(SAMPLE.nodes.length);
  });
});

describe("playing", () => {
  it("offers options together with the line right before them, and keeps the last line for others", () => {
    const flow = flowOf("a", passage("a", "o"), options("o", "p"), options("p", null));
    const first = begin(flow, FRESH);
    expect(look(flow, first)).toMatchObject({ standing: "choose", line: { id: "a" }, list: { id: "o" } });
    expect(look(flow, choose(flow, first, "o0"))).toMatchObject({ standing: "choose", line: { id: "a" }, list: { id: "p" } });
  });

  it("makes an option unavailable while the Check behind it can't be attempted", () => {
    const flow = flowOf("o", options("o", "k"), check("k", "o", "o", { onceOnly: true }));
    const at = begin(flow, FRESH);
    expect(look(flow, at)).toMatchObject({ standing: "choose", choices: [{ check: { id: "k" } }] });
    expect(look(flow, { ...at, state: setLocked(at.state, "k", true) })).toMatchObject({ standing: "stuck", choices: [{ reason: "k is locked" }] });
    expect(look(flow, answer(flow, choose(flow, at, "o0"), true)).standing).toBe("stuck");
  });

  it("goes the way of failure when a Check that nobody chose is locked", () => {
    const flow = flowOf("k", check("k", "won", "lost"), passage("won"), passage("lost"));
    expect(lines(begin(flow, { ...FRESH, locked: ["k"] }))).toEqual(["lost"]);
  });

  it("ends when it would go round for ever, also by way of the game", () => {
    const flow = flowOf("k", check("k", null, "k"));
    expect(answer(flow, begin(flow, FRESH), false)).toMatchObject({ at: null, wentRound: true });
    expect(findProblems(flow).map(({ id }) => id)).toEqual(["k-loop"]);
    // A player who chooses it again and again is fine.
    expect(findProblems(flowOf("o", options("o", "k"), check("k", null, "o")))).toEqual([]);
  });

  it("starts a Sequence over when it's meant to", () => {
    const flow = flowOf("s", { kind: "sequence", id: "s", position, after: "loop", turns: [{ id: "1", next: "a" }, { id: "2", next: "b" }] }, passage("a", "s"), passage("b", "s"));
    let play = begin(flow, FRESH);
    for (let i = 0; i < 3; i++) play = proceed(flow, play);
    expect(lines(play)).toEqual(["a", "b", "a", "b"]);
  });

  it("takes back a step with everything it did", () => {
    const first = read(SAMPLE, begin(SAMPLE, FRESH));
    const after = choose(SAMPLE, first, "o-tea");
    expect(after.state.values).toMatchObject({ "v-trust": 1 });
    expect(after.previous).toBe(first);
  });
});

describe("editing", () => {
  it("puts a new node between an outlet and what it led to", () => {
    const flow = flowOf("a", passage("a", "b"), passage("b"));
    const { flow: after, id } = addNode(flow, "check", position, { nodeId: "a", key: "next" });
    expect(nodeIn(after, "a")).toMatchObject({ next: id });
    expect(outletsOf(nodeIn(after, id)!).map(({ target }) => target)).toEqual(["b", "b"]);
  });

  it("leaves no link to what was deleted", () => {
    const after = removeNodes(flowOf("a", passage("a", "b"), passage("b", "a")), new Set(["a"]));
    expect(after).toMatchObject({ start: null, nodes: [{ id: "b", next: null }] });
  });

  it("copies links and Conditions between what's copied", () => {
    const branch: FlowNode = { kind: "branch", id: "r", position, cases: [{ id: "c", condition: { kind: "check", checkId: "k", result: "failed" }, next: "k" }], otherwise: "a" };
    const flow = flowOf("r", branch, check("k", null, null), passage("a"));
    const [copy, copiedCheck] = copyNodes(flow.nodes.slice(0, 2), flow, position);
    expect(copy).toMatchObject({ cases: [{ condition: { checkId: copiedCheck.id }, next: copiedCheck.id }], otherwise: "a" });
    expect(copiedCheck).toMatchObject({ code: "k2" });
  });

  it("links one outlet and no other", () => {
    expect(link(flowOf(null, options("o", "x", "y")), { nodeId: "o", key: "o1" }, "o").nodes[0]).toMatchObject({ options: [{ next: "x" }, { next: "o" }] });
  });

  it("undoes typing in one go, and comes back from storage the same", () => {
    let shown = EMPTY;
    const sketch = createSketch(EMPTY, (flow) => { shown = flow; });
    for (const title of ["a", "ab"]) sketch.change((flow) => ({ ...flow, title }), "title");
    sketch.undo();
    expect(shown).toBe(EMPTY);
    sketch.redo();
    expect(shown.title).toBe("ab");
    expect(readFlow(JSON.stringify(SAMPLE))).toEqual(SAMPLE);
    expect(readFlow("{}")).toBeUndefined();
  });

  it("arranges what leads nowhere and what nothing leads to", () => {
    const { nodes } = arrange(flowOf("a", passage("a", "b"), passage("b", "a"), passage("stray")));
    expect(nodes[1].position.x).toBeGreaterThan(nodes[0].position.x);
    expect(nodes.every(({ position: { x, y } }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  });
});

describe("Stacks", () => {
  const all = (flow: Flow) => new Set(flow.nodes.map(({ id }) => id));
  const inside = (flow: Flow, id: string) => { const node = nodeIn(flow, id); return node?.kind === "stack" ? node.items.map((item) => item.id) : undefined; };
  /** Everything that's said from the start, and whether it ends. */
  const whole = (flow: Flow) => { const play = read(flow, begin(flow, FRESH)); return [lines(play), look(flow, play).standing]; };
  const row = flowOf("a", passage("a", "b"), passage("b", "c"), passage("c", "o"), options("o", "a", null));

  it("takes in what follows each other, but nothing that's led to from elsewhere", () => {
    const { flow, made } = stackRuns(row, all(row));
    // Options lead back to the first one, which is where the Stack begins. Here they come from both.
    expect(made).toHaveLength(1);
    expect(inside(flow, made[0])).toEqual(["a", "b", "c"]);
    expect(flow).toMatchObject({ start: made[0], nodes: [{ next: "o" }, { options: [{ next: made[0] }, { next: null }] }] });
    const hub = flowOf("a", passage("a", "b"), passage("b", "c"), passage("c"), options("o", "b"));
    const cutShort = stackRuns(hub, all(hub));
    expect(inside(cutShort.flow, cutShort.made[0])).toEqual(["b", "c"]);
    expect(nodeIn(cutShort.flow, "a")).toMatchObject({ next: cutShort.made[0] });
    const round = flowOf(null, passage("a", "b"), passage("b", "a"));
    expect(stackRuns(round, all(round)).made).toEqual([]);
    expect([...runAround(hub, "c")].sort()).toEqual(["a", "b", "c"]);
  });

  it("plays like what's in it, and can be taken apart again", () => {
    const { flow, made: [id] } = stackRuns(row, all(row));
    expect(whole(flow)).toEqual(whole(row));
    expect(whole(flow)).toEqual([["a", "b", "c"], "choose"]);
    const apart = takeApart(flow, id).flow;
    expect(apart.nodes.map(({ id, kind }) => [id, kind])).toEqual(row.nodes.map(({ id, kind }) => [id, kind]));
    expect(whole(apart)).toEqual(whole(row));
    const { flow: halves, ids } = cut(flow, id, [1]);
    expect(ids[0]).toBe("a");
    expect(inside(halves, ids[1])).toEqual(["b", "c"]);
    expect(whole(halves)).toEqual(whole(row));
    expect(look(halves, choose(halves, read(halves, begin(halves, FRESH)), "o0")).line?.id).toBe("a");
  });

  it("keeps the order of linked nodes when one is dropped on the other", () => {
    for (const [dragged, onto] of [["a", "b"], ["b", "a"]]) {
      for (const index of [0, 1]) {
        const { flow, id } = stackOnto(row, dragged, onto, index);
        expect(inside(flow, id)).toEqual(["a", "b"]);
        expect(whole(flow)).toEqual(whole(row));
      }
    }
  });

  it("closes the gap that a node leaves, and puts others where they're dropped", () => {
    const { flow, id } = stackOnto(flowOf("a", passage("a", "b"), passage("b", "c"), passage("c"), passage("x")), "b", "x", 0);
    expect(inside(flow, id)).toEqual(["b", "x"]);
    expect(nodeIn(flow, "a")).toMatchObject({ next: "c" });
  });

  it("goes straight through an empty one, and survives those that lead to each other", () => {
    const empty = (id: string, next: string | null): FlowNode => ({ kind: "stack", id, position, items: [], next });
    expect(whole(flowOf("s", empty("s", "t"), empty("t", "a"), passage("a")))).toEqual([["a"], "ended"]);
    expect(whole(flowOf("s", empty("s", "t"), empty("t", "s")))).toEqual([[], "ended"]);
  });

  it("shows the Check behind an Effect in one, and blames the Stack for what's wrong in it", () => {
    const made = stackRuns(flowOf("o", options("o", "e"), effect("e", "f"), effect("f", "k"), check("k", "o", "o")), new Set(["e", "f"]));
    expect(look(made.flow, begin(made.flow, FRESH)).choices[0].check?.id).toBe("k");
    const { flow, id } = stackMore(flowOf("a", passage("a")), "a", newItem("passage", EMPTY));
    expect(findProblems(flow).map(({ nodeId, severity }) => [nodeId, severity])).toEqual([[id, "warning"], [id, "warning"]]);
    expect(findProblems({ ...flow, start: null }).filter(({ severity }) => severity === "info")).toHaveLength(0);
  });

  it("gives copies ids of their own", () => {
    const { flow, made: [id] } = stackRuns(row, all(row));
    const copies = copyNodes([nodeIn(flow, id)!], flow, position);
    const both = unfolded({ ...flow, nodes: [...flow.nodes, ...copies] }).flow.nodes.map((node) => node.id);
    expect(new Set(both).size).toBe(both.length);
  });
});

describe("portals", () => {
  const next = (nodeId: string) => ({ nodeId, key: "next" });
  const isPlace = (kind: string) => (node: FlowNode) => node.kind === kind;
  const row = flowOf("a", passage("a", "o"), passage("b", "o"), options("o", "a", "b", null));
  const whole = (flow: Flow) => { const play = begin(flow, FRESH); const at = look(flow, play); return [at.standing, lines(play), at.choices.length]; };

  it("comes as a pair, between a link and what it led to, or on its own", () => {
    const { flow, id } = addPortal(row, position, next("a"));
    const [portal, exit] = flow.nodes.slice(-2);
    expect([portal.kind, exit.kind, id]).toEqual(["portal", "exit", portal.id]);
    expect(nodeIn(flow, "a")).toMatchObject({ next: portal.id });
    expect(portal).toMatchObject({ exit: exit.id });
    expect(exit).toMatchObject({ next: "o" });
    const alone = addPortal(row, position);
    expect(alone.flow.nodes.slice(-2).map(({ kind }) => kind)).toEqual(["portal", "exit"]);
    expect(nodeIn(alone.flow, alone.id)).toMatchObject({ kind: "exit", next: null });
  });

  it("plays like links, also right from a line to its options, and turns back into them", () => {
    const first = linkToPortal(row, next("a"))!;
    const { flow, id } = linkToPortal(first.flow, next("b"))!;
    expect(flow.nodes.filter(isPlace("portal"))).toHaveLength(2);
    expect(flow.nodes.filter(isPlace("exit"))).toHaveLength(1);
    expect(whole(flow)).toEqual(whole(row));
    expect(whole(flow)).toEqual(["choose", ["a"], 3]);
    expect(linkToPortal(flow, next("a"))).toBeUndefined();
    expect(alongPortals(flow, next("b"))).toEqual([next("b"), next(flow.nodes.find(isPlace("exit"))!.id)]);
    const one = closePortals(flow, new Set([id]));
    expect(nodeIn(one, "b")).toMatchObject({ next: "o" });
    expect(one.nodes.filter(isPlace("exit"))).toHaveLength(1);
    expect(closePortals(flow, new Set([flow.nodes.find(isPlace("exit"))!.id])).nodes).toEqual(row.nodes);
  });

  it("never leaves one end without the other", () => {
    const { flow, id } = linkToPortal(row, next("a"))!;
    const exit = flow.nodes.find(isPlace("exit"))!;
    for (const gone of [id, exit.id]) expect(removeNodes(flow, new Set([gone])).nodes.map(({ kind }) => kind)).toEqual(["passage", "passage", "options"]);
    // Copied alone, it leads to the same exit. Together, they're a pair of their own.
    expect(copyNodes([nodeIn(flow, id)!], flow, position)).toMatchObject([{ kind: "portal", exit: exit.id }]);
    expect(copyNodes([exit], flow, position)).toEqual([]);
    const [portal, other] = copyNodes([nodeIn(flow, id)!, exit], flow, position);
    expect(portal).toMatchObject({ exit: other.id });
    expect(other).toMatchObject({ kind: "exit", color: 1, next: "o" });
  });

  it("ends when portals only lead to each other, and says so", () => {
    const flow = flowOf("p", { kind: "portal", id: "p", position, exit: "x" }, { kind: "exit", id: "x", position, color: 0, next: "p" });
    expect(look(flow, begin(flow, FRESH)).standing).toBe("ended");
    expect(findProblems(flow).map(({ id }) => id)).toContain("x-nowhere");
    expect(closePortals(flow, new Set(["x"]))).toMatchObject({ start: null, nodes: [] });
  });

  it("arranges an exit right before what it leads to, on top of nothing", () => {
    const { nodes } = arrange(linkToPortal(row, next("b"))!.flow);
    const [exit, target] = [nodes.find(isPlace("exit"))!, nodes.find(({ id }) => id === "o")!];
    expect(exit.position.x).toBeLessThan(target.position.x);
    expect(nodes.find(isPlace("portal"))!.position.x).toBeGreaterThan(nodes.find(({ id }) => id === "b")!.position.x);
    expect(new Set(nodes.map((node) => JSON.stringify(node.position))).size).toBe(nodes.length);
  });
});
