import { describe, expect, it } from "vitest";
import { arrange } from "./layout";
import { type Flow, type FlowNode, addNode, copyNodes, link, nodeIn, outletsOf, removeNodes } from "./model";
import { type Playthrough, FRESH, answer, begin, choose, forAnotherTime, look, proceed, setLocked } from "./play";
import { findProblems } from "./problems";
import { EMPTY, SAMPLE } from "./sample";
import { createSketch, readFlow } from "./sketch";

const position = { x: 0, y: 0 };
const flowOf = (start: string | null, ...nodes: FlowNode[]): Flow => ({ ...EMPTY, start, nodes });
const passage = (id: string, next: string | null = null): FlowNode => ({ kind: "passage", id, position, voiceId: null, text: id, next });
const check = (id: string, success: string | null, failure: string | null, more = {}): FlowNode =>
  ({ kind: "check", id, code: id, position, voiceId: null, difficulty: 1, success, failure, ...more });
const options = (id: string, ...targets: (string | null)[]): FlowNode =>
  ({ kind: "options", id, position, options: targets.map((next, index) => ({ id: `${id}${index}`, text: `${next}`, next })) });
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
