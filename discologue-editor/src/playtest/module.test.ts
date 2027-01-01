import { afterEach, expect, it, vi } from "vitest";
import { now, recorded } from "../../../discologue-rules/web/built-from.mjs";
import { createEditorRuntime } from "../domain/runtime";
import { EMPTY_GRAPH } from "../domain/seed";
import { type Played, beginning } from "./rules";
import { loadRules } from "./testing";

afterEach(() => { vi.restoreAllMocks(); });

it("is built from the rules as they are now", () => {
  expect(now(), "discologue-rules changed. Run ./discocli build-rules, and commit what it builds.").toBe(recorded());
});

it("can be tried again after it couldn't be loaded, and says so", async () => {
  const logged = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("", { status: 404 }));
  const runtime = createEditorRuntime();
  await expect(runtime.openPlaytest()).rejects.toMatchObject({ _tag: "RulesNotLoaded" });
  await vi.waitFor(() => expect(logged.mock.calls.flat().join()).toContain("gave 404"));
  const { look } = await runtime.openPlaytest();
  expect(look(beginning(0), EMPTY_GRAPH).standing).toBe("ended");
  await runtime.dispose();
});

it("reads a Conversation again when something changed that it plays by, and not for what's said", async () => {
  const loads = vi.fn();
  const { instantiate } = WebAssembly;
  vi.spyOn(WebAssembly, "instantiate").mockImplementation(async (...args: unknown[]) => {
    const { instance } = await (instantiate as (...args: unknown[]) => Promise<WebAssembly.WebAssemblyInstantiatedSource>)(...args);
    const load = instance.exports.load as (at: number, length: number) => number;
    return { instance: { exports: { ...instance.exports, load: (at: number, length: number) => { loads(); return load(at, length); } } } } as never;
  });
  const { look } = await loadRules();
  const saying = (text: string, next: string | null = null): Played => ({
    ...EMPTY_GRAPH, start: "a",
    nodes: [
      { kind: "passage", id: "a", voiceId: null, text, position: { x: 0, y: 0 }, next: "o" },
      { kind: "options", id: "o", position: { x: 0, y: 0 }, options: [{ id: "go", text, next }] },
    ],
  });
  look(beginning(0), saying("hi"));
  // Half an emoji, which JSON for Rust can't have.
  const { line, choices } = look(beginning(0), saying("hi \ud83d"));
  expect([line!.text, choices[0].option.text]).toEqual(["hi \ud83d", "hi \ud83d"]);
  expect(loads).toHaveBeenCalledTimes(1);
  look(beginning(0), saying("hi", "a"));
  expect(loads).toHaveBeenCalledTimes(2);
});

it("keeps the fields of a Signal in the writer's order", async () => {
  const { look } = await loadRules();
  const fields = ["zeta", "alpha", "mid", "beta", "omega"].map((name, value) => ({ name, value }));
  const { signals } = look(beginning(0), {
    ...EMPTY_GRAPH, start: "a",
    nodes: [{ kind: "effect", id: "a", position: { x: 0, y: 0 }, mutations: [], signals: [{ id: "s", name: "hit", fields }], next: null }],
  });
  expect(Object.keys(signals[0].payload)).toEqual(fields.map(({ name }) => name));
});
