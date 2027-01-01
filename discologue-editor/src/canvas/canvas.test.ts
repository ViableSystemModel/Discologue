import { beforeEach, describe, expect, it } from "vitest";
import { NODE_WIDTH } from "../domain/layout";
import type { Action } from "../input/actions";
import { combine } from "../input/choices";
import { type Performed, type Point, type Target, createInput } from "../input/input";
import { type Canvas, type Card, createCanvas } from "./canvas";
import { MAX_ZOOM, MIN_ZOOM, freeSpot, overlaps, toWorld } from "./view";

const at = (x: number, y: number): Point => ({ x, y });
const onCard = (cardId: string): Target => ({ on: "card", cardId });
const background: Target = { on: "background" };
const card = (id: string, x: number, y: number, height = 200): Card => ({ id, position: { x, y }, height });

let canvas: Canvas;
let heard: unknown[][];
const everything = [card("a", 0, 0), card("b", 600, 0), card("c", 600, 400)];

type CanvasAction = Extract<Action, keyof Canvas["actions"]>;
const act = (action: CanvasAction, moment: Partial<Performed> = {}) =>
  canvas.actions[action]({ phase: "once", at: at(0, 0), from: moment.at ?? at(0, 0), by: at(0, 0), scale: 1, on: background, ...moment });
const begin = (action: CanvasAction, on: Target, from: Point, to: Point) => {
  act(action, { phase: "start", on, from, at: to });
  act(action, { phase: "move", on, from, at: to });
};
const finish = (action: CanvasAction, to: Point, phase: "end" | "cancel" = "end") => act(action, { phase, at: to });
const { selection, view, drag } = {
  selection: () => canvas.state().selection, view: () => canvas.state().view, drag: () => canvas.state().drag,
};
/** Where a point of the canvas is on screen. */
const screen = (x: number, y: number) => at(view().x + x * view().zoom, view().y + y * view().zoom);

beforeEach(() => {
  heard = [];
  const hear = (what: string) => (...args: unknown[]) => void heard.push([what, ...args]);
  canvas = createCanvas({
    changed: () => {}, opened: hear("opened"), linked: hear("linked"), wanted: hear("wanted"),
    fits: (id, into) => into === "c" && id !== "c", putInto: hear("putInto"), droppedLink: hear("droppedLink"),
    moved: (positions) => heard.push(["moved", Object.fromEntries(positions)]),
  });
  canvas.setMayEdit(true);
  canvas.resize({ width: 1000, height: 800 });
  canvas.show(everything);
});

describe("the view", () => {
  it("zooms with whatever scrolling someone chose for it", () => {
    const { scroll } = createInput(combine({ scrollZoom: ["Shift+Scroll", "ScrollSideways"] }), (action, moment) =>
      canvas.actions[action as CanvasAction](moment));
    const none = { mod: false, shift: false, alt: false };
    const shift = { ...none, shift: true };
    // With Shift, some browsers scroll sideways and others don't.
    for (const [by, held] of [[at(0, -50), shift], [at(-50, 0), shift], [at(-50, 3), none]] as const) {
      const { zoom } = view();
      scroll(at(100, 100), by, held);
      expect(view().zoom).toBeGreaterThan(zoom);
      scroll(at(100, 100), at(-by.x, -by.y), held);
      expect(view().zoom).toBeCloseTo(zoom);
    }
  });

  it("starts with everything in it once it's drawn, and then stays where it is", () => {
    const corners = [screen(0, 0), screen(600 + NODE_WIDTH, 600)];
    for (const { x, y } of corners) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(1000);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(800);
    }
    const before = view();
    canvas.show([...everything, card("far", 5000, 0)]);
    expect(view()).toEqual(before);

    canvas.reset();
    canvas.show([{ id: "a", position: { x: 9000, y: 0 } }]);
    const waiting = view();
    canvas.show([card("a", 9000, 0)]);
    expect(view()).not.toEqual(waiting);
    // One small Node isn't blown up.
    expect(view().zoom).toBe(1);
  });

  it("fits a scene of twenty columns", () => {
    canvas.show(Array.from({ length: 20 }, (_, i) => card(String(i), i * 400, 0)));
    act("fitView");
    expect(screen(20 * 400, 0).x).toBeLessThan(1000);
  });

  it("keeps what's under the pointer there while zooming, within its limits", () => {
    const pointer = at(300, 200);
    const before = toWorld(view(), pointer);
    act("scrollZoom", { at: pointer, by: at(0, -100) });
    act("pinchView", { phase: "move", at: pointer, scale: 1.3 });
    expect(toWorld(view(), pointer).x).toBeCloseTo(before.x);
    expect(toWorld(view(), pointer).y).toBeCloseTo(before.y);
    for (let i = 0; i < 40; i++) act("zoomIn");
    expect(view().zoom).toBe(MAX_ZOOM);
    for (let i = 0; i < 40; i++) act("zoomOut");
    expect(view().zoom).toBe(MIN_ZOOM);
  });

  it("moves by dragging and scrolling, and stays there when the drag is cancelled", () => {
    const { x, y } = view();
    begin("moveView", background, at(10, 10), at(40, 30));
    finish("moveView", at(40, 30), "cancel");
    act("scrollView", { by: at(5, 0) });
    expect(view()).toMatchObject({ x: x + 25, y: y + 20 });
  });

  it("glides only to a Node, and not along with the pointer", () => {
    act("focusCard", { on: onCard("b") });
    expect(canvas.state().smooth).toBe(true);
    expect(screen(600 + NODE_WIDTH / 2, 100)).toEqual(at(500, 400));
    act("scrollZoom", { by: at(0, 10) });
    expect(canvas.state().smooth).toBe(false);
  });

  it("shows a Node without moving more than it has to", () => {
    canvas.resize({ width: 500, height: 400 });
    act("zoomIn");
    canvas.reveal("a");
    const before = view();
    canvas.reveal("a");
    expect(view()).toEqual(before);
    canvas.reveal("c");
    expect(canvas.state().smooth).toBe(true);
    expect(view().zoom).toBe(before.zoom);
    expect(screen(600, 400).x).toBeGreaterThanOrEqual(0);
    expect(screen(600 + NODE_WIDTH, 600).x).toBeLessThanOrEqual(500);
    expect(screen(600, 600).y).toBeLessThanOrEqual(400);
  });
});

describe("selecting", () => {
  it("opens one, and takes others in and out", () => {
    act("selectCard", { on: onCard("a") });
    expect(heard).toEqual([["opened", "a"]]);
    act("toggleCard", { on: onCard("b") });
    act("toggleCard", { on: onCard("a") });
    expect(selection()).toEqual(["b"]);
    act("clearSelection");
    expect(selection()).toEqual([]);
    expect(heard).toHaveLength(1);
  });

  it("takes what a box touches, with or without what was selected", () => {
    act("selectCard", { on: onCard("a") });
    begin("selectBox", background, screen(500, 100), screen(700, 450));
    expect(selection()).toEqual(["b", "c"]);
    finish("selectBox", screen(500, 100), "cancel");
    expect(selection()).toEqual(["a"]);
    begin("addSelectBox", background, screen(500, 100), screen(700, 150));
    finish("addSelectBox", screen(700, 150));
    expect(selection()).toEqual(["a", "b"]);
    expect(drag()).toBeUndefined();
  });

  it("goes on adding after a long press, until nothing is selected", () => {
    act("selectCard", { on: onCard("a") });
    act("pickCards", { on: onCard("b") });
    act("selectCard", { on: onCard("c") });
    expect(selection()).toEqual(["b", "c"]);
    act("clearSelection");
    act("selectCard", { on: onCard("a") });
    act("selectCard", { on: onCard("b") });
    expect(selection()).toEqual(["b"]);
  });

  it("selects a link with the Node it comes from", () => {
    act("selectLine", { on: { on: "line", cardId: "a", key: "success" } });
    expect(canvas.state()).toMatchObject({ selection: ["a"], line: { cardId: "a", key: "success" } });
    act("selectLine", { on: { on: "line", cardId: "a", key: "failure" } });
    expect(canvas.state().line).toEqual({ cardId: "a", key: "failure" });
    act("selectCard", { on: onCard("a") });
    expect(canvas.state().line).toBeUndefined();
  });
});

describe("moving Nodes", () => {
  it("moves all that are selected, or else the one that's grabbed", () => {
    act("selectCard", { on: onCard("b") });
    act("toggleCard", { on: onCard("c") });
    begin("moveCards", onCard("b"), screen(610, 10), screen(660, 30));
    expect(drag()).toMatchObject({ kind: "cards" });
    finish("moveCards", screen(660, 30));
    expect(heard.at(-1)).toEqual(["moved", { b: { x: 650, y: 20 }, c: { x: 650, y: 420 } }]);
    begin("moveCards", onCard("a"), screen(0, 0), screen(-100, 0));
    finish("moveCards", screen(-100, 0));
    expect(heard.at(-1)).toEqual(["moved", { a: { x: -100, y: 0 } }]);
    expect(selection()).toEqual(["a"]);
  });

  it("keeps them under the pointer while zooming", () => {
    const pointer = screen(20, 30);
    begin("moveCards", onCard("a"), screen(10, 10), pointer);
    act("scrollZoom", { at: at(900, 700), by: at(0, -100) });
    const world = toWorld(view(), pointer);
    finish("moveCards", pointer);
    expect(heard).toEqual([["moved", { a: { x: Math.round(world.x - 10), y: Math.round(world.y - 10) } }]]);
  });

  it("puts them back when cancelled, or when the person may no longer edit", () => {
    begin("moveCards", onCard("a"), at(0, 0), at(90, 90));
    finish("moveCards", at(0, 0), "cancel");
    expect(drag()).toBeUndefined();
    begin("moveCards", onCard("a"), at(0, 0), at(90, 90));
    canvas.setMayEdit(false);
    expect(drag()).toBeUndefined();
    finish("moveCards", at(90, 90));
    expect(heard).toEqual([]);
  });

  it("goes on when someone else moves or deletes them", () => {
    act("selectCard", { on: onCard("b") });
    act("toggleCard", { on: onCard("c") });
    begin("moveCards", onCard("b"), screen(600, 0), screen(700, 0));
    canvas.show([everything[0], card("b", 0, 900)]);
    expect(drag()).toEqual({ kind: "cards", positions: new Map([["b", { x: 700, y: 0 }]]) });
    canvas.show([everything[0]]);
    expect(drag()).toBeUndefined();
    finish("moveCards", screen(700, 0));
    expect(heard).toEqual([["opened", "b"]]);
  });

  it("puts a single one into another that takes it, and moves several", () => {
    begin("moveCards", onCard("a"), at(0, 0), screen(700, 450));
    expect(drag()).toMatchObject({ kind: "cards", onto: { cardId: "c", y: 50 } });
    finish("moveCards", screen(700, 450));
    expect(heard).toEqual([["opened", "a"], ["putInto", "a", { cardId: "c", y: 50 }]].slice(heard[0][0] === "opened" ? 0 : 1));
    heard = [];
    canvas.selectAll(["a", "b"]);
    begin("moveCards", onCard("a"), at(0, 0), screen(700, 450));
    expect(drag()).toMatchObject({ kind: "cards", onto: undefined });
    finish("moveCards", screen(700, 450));
    expect(heard.map(([what]) => what)).toEqual(["moved"]);
  });

  it("moves the view for someone who can only look", () => {
    canvas.setMayEdit(false);
    const { x } = view();
    begin("moveCards", onCard("a"), at(0, 0), at(30, 0));
    finish("moveCards", at(30, 0));
    act("createHere");
    expect(view().x).toBe(x + 30);
    expect(heard).toEqual([]);
  });
});

it("leads no links to the start, but to what's under it", () => {
  const start = { ...card("start", 0, 0), width: 300, takesNoLinks: true };
  canvas.show([start, card("under", 100, 0), card("b", 1000, 0)]);
  const dot: Target = { on: "dot", cardId: "b", key: "o" };
  for (const [point, target] of [[screen(50, 100), undefined], [screen(200, 100), "under"]] as const) {
    begin("drawLink", dot, screen(1000 + NODE_WIDTH, 100), point);
    expect(drag()).toMatchObject({ kind: "link", target });
    finish("drawLink", point, "cancel");
  }
  // It's narrower than a Node.
  begin("selectBox", background, screen(320, 250), screen(310, 150));
  expect(selection()).toEqual(["under"]);
});

it("links to the Node under the pointer, also to the one it's on, but not to nothing", () => {
  const cases = [
    [screen(700, 500), "c"], [screen(200, 100), "a"], [screen(10, 10), "a"], [screen(500, 300), undefined],
    // Barely pulled, the pointer is still on the Node that the dot sticks out of.
    [screen(NODE_WIDTH - 15, 100), undefined],
  ] as const;
  for (const [index, [point, target]] of cases.entries()) {
    const end = { cardId: "a", key: "o" };
    heard = [];
    begin("drawLink", { on: "dot", ...end }, screen(NODE_WIDTH, 100), point);
    expect(drag()).toMatchObject({ kind: "link", target });
    finish("drawLink", point);
    // Over nothing, others decide what comes of it. Barely pulling it does nothing.
    const isSlip = index === cases.length - 1;
    expect(heard.map((each) => each.slice(0, 2))).toEqual(isSlip ? [] : [[target ? "linked" : "droppedLink", end]]);
  }
});

describe("a new Node", () => {
  const size = { width: NODE_WIDTH, height: 260 };
  const rects = everything.map(({ position, height }) => ({ ...position, width: NODE_WIDTH, height: height! }));

  it("gets a free place near the middle, which comes into view", () => {
    canvas.actions.focusCard({ phase: "once", at: at(0, 0), from: at(0, 0), by: at(0, 0), scale: 1, on: onCard("b") });
    const spot = { ...canvas.makeRoom(), ...size };
    expect(rects.some((rect) => overlaps(rect, spot))).toBe(false);
    const shown = screen(spot.x, spot.y);
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.y).toBeGreaterThanOrEqual(0);
  });

  it("takes the wanted place when it's free, and otherwise the nearest", () => {
    expect(freeSpot(rects, { x: 2000, y: 0, ...size }, 40)).toEqual({ x: 2000, y: 0 });
    // Compared with trying everywhere.
    const wanted = { x: 500, y: 150, ...size };
    const spot = freeSpot(rects, wanted, 40);
    const away = (point: Point) => Math.hypot(point.x - wanted.x, point.y - wanted.y);
    let nearest = Infinity;
    for (let x = -700; x < 1700; x += 10) for (let y = -700; y < 1500; y += 10) {
      const free = !rects.some((rect) => overlaps(rect, { x: x - 40, y: y - 40, width: size.width + 80, height: size.height + 80 }));
      if (free) nearest = Math.min(nearest, away({ x, y }));
    }
    expect(away(spot)).toBeLessThanOrEqual(nearest);
  });
});
