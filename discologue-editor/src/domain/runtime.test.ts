import { afterEach, describe, expect, it } from "vitest";
import { createDialogueRuntime } from "./runtime";
import type { StateVariableDef } from "./schema";

const defs: StateVariableDef[] = [
  { key: "trust", type: "number", scope: "global", defaultValue: 1 },
  { key: "ready", type: "boolean", scope: "conversation", defaultValue: false },
];

describe("dialogue runtime", () => {
  let dispose: (() => Promise<void>) | undefined;
  afterEach(async () => { await dispose?.(); dispose = undefined; });

  it("applies mutations and logs parsed signal payloads", async () => {
    const runtime = createDialogueRuntime(defs);
    dispose = runtime.dispose;
    const result = await runtime.executeOption("n1", {
      id: "o1", text: "Agree", targetId: "n2", mutations: [
        { id: "m1", key: "trust", op: "increment", value: 2 },
        { id: "m2", key: "ready", op: "toggle", value: false },
      ], signals: [{ id: "s1", name: " quest_started ", payload: '{"id":4}' }],
    });

    expect(result.nextState).toEqual({ trust: 3, ready: true });
    expect(result.nextNodeId).toBe("n2");
    expect(result.emittedSignals[0]).toMatchObject({
      signalName: "quest_started", payload: { id: 4 }, sourceNodeId: "n1", sourceOptionId: "o1",
    });
    expect(result.nextLog).toHaveLength(1);
  });

  it("preserves compatible state across schema sync and resets to defaults", async () => {
    const runtime = createDialogueRuntime(defs);
    dispose = runtime.dispose;
    await runtime.setKv("trust", 7);
    const synced = await runtime.syncSchema([...defs, { key: "new", type: "string", scope: "global", defaultValue: "x" }]);
    expect(synced).toEqual({ trust: 7, ready: false, new: "x" });
    await runtime.setKv("ready", true);
    expect(await runtime.resetSession(defs)).toMatchObject({ state: { trust: 1, ready: false }, log: [] });
  });
});
