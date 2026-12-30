// @vitest-environment happy-dom
import { configureClientErrors } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alsoLogTo } from "./errors";
import { startReporting } from "./setup";

const send = vi.fn(() => Promise.resolve(new Response()));
beforeEach(() => {
  send.mockClear();
  vi.stubGlobal("fetch", send);
  for (const method of ["log", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  alsoLogTo(undefined);
  configureClientErrors({});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const breakSomething = (message: string) =>
  window.dispatchEvent(Object.assign(new Event("error"), { error: new Error(message) }));

it("lets the editor start when it can't be set up, and still logs", () => {
  expect(() => startReporting({ key: "phc_key", host: "no address" })).not.toThrow();
  breakSomething("the original");
  expect(vi.mocked(console.log).mock.calls.join()).toContain("the original");
  expect(send).not.toHaveBeenCalled();
});

it("sends nothing without both settings", () => {
  startReporting({ key: "phc_key" });
  startReporting({ host: "https://posthog.example" });
  breakSomething("the original");
  expect(send).not.toHaveBeenCalled();
});
