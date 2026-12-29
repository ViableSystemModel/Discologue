import { expect, it } from "vitest";
import { moveCaret } from "./follow-text";

it("keeps the caret between the same words when others type", () => {
  // Written with | as the caret.
  for (const [before, after] of [
    ["The harbor| sleeps", "Tonight, The harbor| sleeps"],
    ["The harbor| sleeps", "The harbor| sleeps deeply"],
    ["The harbor| sleeps", "harbor| sleeps"],
    ["The harbor| sleeps", "The |sleeps"],
    ["The| harbor", "The| old harbor"],
    ["All of it|", "|"],
    ["|", "|Something"],
  ]) {
    const [old, next] = [before.replace("|", ""), after.replace("|", "")];
    expect(moveCaret(before.indexOf("|"), old, next), before).toBe(after.indexOf("|"));
  }
});
