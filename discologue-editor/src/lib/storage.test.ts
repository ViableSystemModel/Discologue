import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readRecentConversations, recordRecentConversation } from "./recents";
import { keepStored, readStored } from "./storage";

beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "localStorage");
});

it("does without storage where someone has blocked it, which throws as soon as it's looked at", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("Access is denied."); } });
  expect(readStored("a")).toBeNull();
  expect(keepStored("a", "b")).toBe(false);
  expect(keepStored("a", null)).toBe(false);
  recordRecentConversation({ conversationId: "1", name: "Harbor", gameId: "1" });
  expect(readRecentConversations()).toEqual([]);
});
