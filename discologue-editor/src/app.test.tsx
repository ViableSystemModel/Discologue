// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const drawing = new TypeError("The harbor sleeps.");
vi.mock("./env", () => ({ env: { VITE_POSTHOG_KEY: "phc_key", VITE_POSTHOG_HOST: "https://posthog.example" } }));
// Its thousands of files take seconds to load, and no icon is drawn here.
vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));
vi.mock("clerk-solidjs", async (original) => ({
  ...await original<typeof import("clerk-solidjs")>(),
  ClerkProvider: () => { throw drawing; },
}));

const send = vi.fn((_url: URL, _request: RequestInit) => Promise.resolve(new Response()));
const types = () => send.mock.calls.splice(0)
  .map(([, request]) => JSON.parse(request.body as string).properties.$exception_list[0].type);
beforeAll(() => {
  vi.stubGlobal("fetch", send);
  for (const method of ["log", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reports what goes wrong while drawing and what nothing else caught, and shows a way to go on", async () => {
  const { default: App } = await import("./app");
  const dispose = render(() => <App />, document.body);
  flush();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("Something went wrong");
  expect(types()).toEqual(["TypeError"]);

  window.dispatchEvent(Object.assign(new Event("error"), { error: new RangeError() }));
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new SyntaxError() }));
  expect(types()).toEqual(["RangeError", "SyntaxError"]);
  dispose();
});
