import { afterEach, expect, it, vi } from "vitest";
import { now, recorded } from "../../../discologue-rules/web/built-from.mjs";
import { createEditorRuntime } from "../domain/runtime";
import { EMPTY_GRAPH } from "../domain/seed";
import { BEGINNING } from "./rules";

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
  expect(look(BEGINNING, EMPTY_GRAPH).passageId).toBe(EMPTY_GRAPH.startNodeId);
  await runtime.dispose();
});
