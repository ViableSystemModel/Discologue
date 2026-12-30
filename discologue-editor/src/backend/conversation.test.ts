import { Cause, Logger } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { alsoLogTo } from "../errors/errors";
import type { PassageText } from "../spacetime_bindings/types";
import { type ConversationState, openConversation } from "./conversation";

/** A connection that holds what a test puts in it, and announces it the way the SDK does. */
const fake = vi.hoisted(() => {
  const table = () => {
    const rows: any[] = [];
    let inserted = (_ctx: unknown, _row: any) => {};
    return {
      rows,
      iter: () => rows.values(),
      onInsert: (callback: typeof inserted) => { inserted = callback; },
      onDelete: () => {},
      /** Every row of a message is there before the first is announced. */
      insert: (...added: any[]) => {
        rows.push(...added);
        for (const row of added) inserted({}, row);
      },
    };
  };
  const connect = () => {
    const db = {
      openConversation: table(), conversationPassages: table(), conversationPassageOptions: table(),
      conversationEditors: table(), conversationVoices: table(), conversationStateVariables: table(),
      conversationPresence: table(), passageText: table(),
    };
    let applied = () => {};
    const connection = {
      db,
      /** What the server sends once a subscription to texts applies. */
      texts: [] as any[],
      connected: (_conn: any) => {},
      connectionId: { toHexString: () => "me" },
      reducers: {
        setProfile: async () => {},
        publishPresence: async () => {},
        editConversation: async () => {},
      },
      subscriptionBuilder: () => {
        const builder = {
          onApplied: (callback: () => void) => { applied = callback; return builder; },
          onError: () => builder,
          subscribe: (queries: string[]) => {
            const done = applied;
            queueMicrotask(() => {
              done();
              if (queries[0].includes("passage_text")) db.passageText.insert(...connection.texts.splice(0));
            });
          },
        };
        return builder;
      },
      disconnect: () => {},
    };
    return connection;
  };
  return { connect, current: undefined as unknown as ReturnType<typeof connect>, applied: [] as Uint8Array[] };
});

vi.mock("../spacetime_bindings", () => ({
  DbConnection: {
    builder: () => {
      const connection = fake.current = fake.connect();
      const builder: Record<string, unknown> = new Proxy({}, {
        get: (_target, name) => name === "build" ? () => connection : (value: any) => {
          if (name === "onConnect") connection.connected = value;
          return builder;
        },
      });
      return builder;
    },
  },
}));

vi.mock("yjs", async (original) => {
  const actual = await original<typeof Y>();
  return {
    ...actual,
    applyUpdate: (doc: Y.Doc, update: Uint8Array, origin?: unknown) => {
      fake.applied.push(update);
      actual.applyUpdate(doc, update, origin);
    },
  };
});

const made = { by: 1n, at: { microsSinceUnixEpoch: 0n } };

/** Someone typing a word, one letter at a time, with each update as the server would store it. */
function typing(word: string, firstId: bigint, passageOptionId?: bigint, passageId = 1n) {
  const doc = new Y.Doc();
  const rows: PassageText[] = [];
  doc.on("update", (update: Uint8Array) =>
    rows.push({ updateId: firstId + BigInt(rows.length), passageId, passageOptionId, update }));
  for (const letter of word) doc.getText("text").insert(rows.length, letter);
  return rows;
}

/** Not the order they were made in. */
const shuffled = <T>(rows: T[]) => [...rows.filter((_, i) => i % 2), ...rows.filter((_, i) => i % 2 === 0).reverse()];

const passageRow = (passageId: bigint) =>
  ({ passageId, title: "", positionX: 0, positionY: 0, created: made });

/** Which row each update applied since the last look came from, in the order they were applied. */
const appliedOf = (rows: PassageText[]) =>
  fake.applied.splice(0).map((update) => rows.find((row) => row.update === update)!.updateId);
const inOrder = (rows: PassageText[]) => rows.map((row) => row.updateId).sort((a, b) => Number(a - b));
const settle = () => new Promise((resolve) => setTimeout(resolve));

let close: () => void;
/** What was reported. */
let errors: unknown[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  alsoLogTo(Logger.make(({ cause, logLevel }) => { if (logLevel === "Error") errors.push(Cause.squash(cause)); }));
});
afterEach(() => {
  close();
  alsoLogTo(undefined);
  vi.restoreAllMocks();
});

it("applies each text's updates in the order they were made, however they're held", async () => {
  let state = { phase: "loading" } as ConversationState;
  const session = openConversation(
    { uri: "http://fake", database: "fake", token: "", conversationId: 1n, profile: {} },
    { changed: (next) => { state = next; }, presence: () => {}, note: () => {}, error: () => {} },
  );
  close = session.close;
  const texts = () => {
    if (state.phase !== "open") throw new Error(state.phase);
    return state.graph.nodes.map((node) => [node.text, ...node.options.map((option) => option.text)]);
  };
  const connection = fake.current;
  const rows = [...typing("harbor", 1n), ...typing("wait", 7n, 11n)];

  connection.db.openConversation.rows.push({
    conversationId: 1n, name: "Dockside", identifier: "dockside", entryPoint: 1n, userId: 1n, gameId: 1n,
    access: { tag: "Write" }, gameAccess: { tag: "Write" },
  });
  connection.db.conversationPassages.rows.push(passageRow(1n));
  connection.db.conversationPassageOptions.rows.push(
    { passageOptionId: 11n, passageId: 1n, place: 0, mutations: [], signals: [], created: made });
  connection.texts = shuffled(rows);
  connection.connected(connection);
  await settle();
  expect(texts()).toEqual([["harbor", "wait"]]);
  expect(appliedOf(rows)).toEqual(inOrder(rows));

  // Refused, so it starts over from every row it holds.
  connection.reducers.editConversation = async () => { throw new Error("No."); };
  // A move, which is saved at once.
  session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, position: { x: 1, y: 1 } })) }));
  await settle();
  expect(texts()).toEqual([["harbor", "wait"]]);
  expect(appliedOf(rows)).toEqual(inOrder(rows));

  // A Passage that shows up later brings all of its text at once.
  const later = typing("fog", 11n, undefined, 2n);
  connection.texts = shuffled(later);
  connection.db.conversationPassages.insert(passageRow(2n));
  await settle();
  expect(texts()).toEqual([["harbor", "wait"], ["fog"]]);
  expect(appliedOf(later)).toEqual(inOrder(later));

  // One that can't be read doesn't stop those that come after it.
  errors = [];
  connection.db.passageText.insert({ ...later[0], updateId: 14n, update: new Uint8Array([255]) });
  await settle();
  expect(errors).toHaveLength(1);
  connection.db.passageText.insert(...typing("rain", 15n, undefined, 2n));
  await settle();
  expect(texts()[1][0]).toContain("rain");
});

it("reports what goes wrong in saving, but not what's refused or lost", async () => {
  const notes: string[] = [];
  const session = openConversation(
    { uri: "http://fake", database: "fake", token: "", conversationId: 1n, profile: {} },
    { changed: () => {}, presence: () => {}, note: (message) => notes.push(message), error: () => {} },
  );
  close = session.close;
  const connection = fake.current;
  connection.db.openConversation.rows.push({
    conversationId: 1n, name: "Dockside", identifier: "dockside", entryPoint: 1n, userId: 1n, gameId: 1n,
    access: { tag: "Write" }, gameAccess: { tag: "Write" },
  });
  connection.db.conversationPassages.rows.push(passageRow(1n));
  connection.connected(connection);
  await settle();
  const change = async (to: { voiceId?: string; position?: { x: number; y: number } }) => {
    session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, ...to })) }));
    await settle();
  };

  // An id that can't be converted never gets to the server.
  await change({ voiceId: "not an id" });
  expect(errors).toEqual([expect.any(SyntaxError)]);
  expect(notes).toHaveLength(1);

  const failWith = (name: string) => async () => { throw Object.assign(new Error("No."), { name }); };
  connection.reducers.editConversation = failWith("SenderError");
  await change({ position: { x: 1, y: 1 } });
  expect(notes).toHaveLength(2);
  connection.reducers.editConversation = failWith("DisconnectedError");
  await change({ position: { x: 2, y: 2 } });
  expect(notes).toHaveLength(2);
  expect(errors).toHaveLength(1);

  // It's saved, so the person isn't told otherwise.
  const broken = new Error("Can't be read.");
  connection.reducers.editConversation = async () => {
    connection.db.conversationPassages.insert(passageRow(2n));
    vi.spyOn(connection.db.openConversation, "iter").mockImplementationOnce(() => { throw broken; });
  };
  await change({ position: { x: 3, y: 3 } });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(errors.slice(1)).toEqual([broken]);
  expect(notes).toHaveLength(2);
});
