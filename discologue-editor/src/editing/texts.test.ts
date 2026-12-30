import { expect, it } from "vitest";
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
