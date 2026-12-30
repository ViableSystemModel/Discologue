import { Cause, Logger } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo } from "../errors/errors";
import { createTexts } from "./texts";

it.each([
  ["replaced by one that begins alike", "hi 😀", "hi 😁"],
  ["replaced by one that ends alike", "😀!", "🨀!"],
  ["added before one that begins alike", "😀", "😂😀"],
  ["added after one that begins alike", "😀", "😀😂"],
  ["added between", "😀😁", "😀😂😁"],
  ["removed before one that begins alike", "😀😁", "😁"],
  ["removed next to the same", "😀😀", "😀"],
])("keeps emoji whole: %s", (_, before, after) => {
  const texts = createTexts(() => {});
  texts.start("passage", "1", before);
  texts.type("passage", "1", after, false);
  expect(texts.read("passage", "1")).toBe(after);
  texts.undo("passage", "1");
  expect(texts.read("passage", "1")).toBe(before);
});

describe("a text of which part can't be read", () => {
  afterEach(() => {
    alsoLogTo(undefined);
    vi.restoreAllMocks();
  });

  /** What each of these made of the text, as someone else sent it. */
  const typed = (...stages: string[]) => {
    const theirs = createTexts(() => {});
    return stages.map((stage) => {
      theirs.type("passage", "1", stage, false);
      return theirs.takeUnsent()[0].update;
    });
  };
  const listen = () => {
    const reported: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    alsoLogTo(Logger.make<unknown, void>(({ cause }) => { reported.push(Cause.pretty(cause)); }));
    return reported;
  };
  const isDamaged = [{ of: "passage", id: "1" }];
  const garbage = new Uint8Array([9, 9, 9]);

  it.each([["can't be read", garbage], ["is empty", new Uint8Array()]])("is damaged when an update %s, until someone edits it", (_, damage) => {
    const reported = listen();
    const changed = vi.fn();
    const texts = createTexts(changed);
    const [fog, more] = typed("Fog", "Fog and rain");
    texts.receive("passage", "1", fog);
    texts.receive("option", "1", fog);
    changed.mockClear();
    texts.receive("passage", "1", damage);
    texts.receive("passage", "1", damage);
    expect(texts.damaged()).toEqual(isDamaged);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(texts.read("passage", "1")).toBe("Fog");
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("The text of passage 1 is damaged: an update can't be read.");

    texts.receive("passage", "1", more);
    expect(texts.damaged()).toEqual([]);
    expect(texts.read("passage", "1")).toBe("Fog and rain");
  });

  it("is damaged when an update is missing, also after what builds on it", () => {
    const reported = listen();
    const texts = createTexts(() => {});
    const [fog, , rain, less] = typed("Fog", "Fog and", "Fog and secret rain", "Fog and");
    texts.receive("passage", "1", fog);
    texts.receive("passage", "1", rain);
    texts.receive("passage", "1", less);
    expect(texts.damaged()).toEqual(isDamaged);
    expect(texts.read("passage", "1")).toBe("Fog");
    expect(reported).toHaveLength(1);
    expect(reported[0]).not.toContain("secret");

    // Also when all there is to do is to take something away.
    texts.type("passage", "1", "", false);
    const [{ update }] = texts.takeUnsent();
    const later = createTexts(() => {});
    for (const each of [fog, rain, less, update]) later.receive("passage", "1", each);
    expect(later.damaged()).toEqual([]);
    expect(later.read("passage", "1")).toBe("");
  });
});
