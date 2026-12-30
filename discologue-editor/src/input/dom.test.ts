// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { followPointers, targetOf } from "./dom";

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
});
