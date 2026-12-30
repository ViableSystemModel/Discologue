// @vitest-environment happy-dom
import { expect, it } from "vitest";
import type { Target } from "./input";
import { dotNear, followPointers, targetOf } from "./dom";

it("passes on what pointers do, also when the browser takes one over, until it's stopped", () => {
  const element = document.createElement("div");
  const heard: string[] = [];
  const stop = followPointers(element, {
    down: ({ id }) => heard.push(`down ${id}`), move: (id) => heard.push(`move ${id}`), up: (id) => heard.push(`up ${id}`),
    lost: (id) => heard.push(`lost ${id}`), scroll: (_at, { y }) => heard.push(`scroll ${y}`),
  });
  const send = (name: string, options = {}) => {
    const e = Object.assign(new Event(name, { cancelable: true }), { pointerId: 1, clientX: 0, clientY: 0, ...options });
    element.dispatchEvent(e);
    return e.defaultPrevented;
  };
  for (const name of ["pointerdown", "pointermove", "pointerup", "pointerdown", "pointercancel"]) send(name);
  expect(heard).toEqual(["down 1", "move 1", "up 1", "down 1", "lost 1"]);

  // Otherwise the page scrolls, or a menu opens over what someone is doing.
  expect(send("wheel", { deltaX: 0, deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_LINE })).toBe(true);
  expect(heard.at(-1)).toBe("scroll 33");
  expect(send("contextmenu")).toBe(true);

  stop();
  send("pointerdown");
  expect(heard).toHaveLength(6);
});

it("tells the dots and lines of a Skill Check's outcomes apart", () => {
  document.body.innerHTML = `
    <div data-node-id="a"><button id="won" data-dot="o"></button><button id="lost" data-dot="o" data-failure=""></button></div>
    <svg><path id="won-line" data-line="a" data-option="o" /><path id="lost-line" data-line="a" data-option="o" data-failure="" /></svg>`;
  const at = (id: string) => targetOf(document.getElementById(id));
  expect(at("won")).toEqual({ on: "dot", cardId: "a", optionId: "o", failure: false });
  expect(at("lost")).toEqual({ on: "dot", cardId: "a", optionId: "o", failure: true });
  expect(at("won-line")).toEqual({ on: "line", cardId: "a", optionId: "o", failure: false });
  expect(at("lost-line")).toEqual({ on: "line", cardId: "a", optionId: "o", failure: true });

  // A Passage's own Skill Check has no Response Option.
  document.body.innerHTML = `
    <div data-node-id="a"><button id="lost" data-dot="" data-failure=""></button></div><svg><path id="lost-line" data-line="a" data-failure="" /></svg>`;
  expect(at("lost")).toEqual({ on: "dot", cardId: "a", optionId: undefined, failure: true });
  expect(at("lost-line")).toEqual({ on: "line", cardId: "a", optionId: undefined, failure: true });
});

it("finds the closest dot to a finger, unless another Passage is under it", () => {
  document.body.innerHTML = `
    <div data-node-id="a"><i data-dot="o"></i><i data-dot="o" data-failure=""></i></div><div data-node-id="b"></div>`;
  // As small as on a phone that shows all of a Conversation.
  document.querySelectorAll("[data-dot]").forEach((dot, i) => {
    dot.getBoundingClientRect = () => new DOMRect(98, 98 + i * 13, 4, 4);
  });
  const near = (clientX: number, clientY: number, on: Target = { on: "background" }) => dotNear(document.body, on, { clientX, clientY })?.failure;
  expect([near(110, 104), near(92, 109), near(100, 130)]).toEqual([false, true, true]);
  expect([near(100, 70), near(140, 100)]).toEqual([undefined, undefined]);
  expect(near(100, 100, { on: "card", cardId: "a" })).toBe(false);
  expect(near(100, 100, { on: "card", cardId: "b" })).toBeUndefined();
});
