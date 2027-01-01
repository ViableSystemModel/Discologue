import { Cause, Logger } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { alsoLogTo } from "../errors/errors";
import type { PassageText } from "../spacetime_bindings/types";
import { type ConversationState, openConversation } from "./conversation";

/** A connection that holds what a test puts in it, and announces it the way the SDK does. */
const fake = vi.hoisted(() => {
  const table = () => {
    const rows: any[] = [];
    let inserted = (_ctx: unknown, _row: any) => {};
    let deleted = () => {};
    return {
      rows,
      iter: () => rows.values(),
      onInsert: (callback: typeof inserted) => { inserted = callback; },
      onDelete: (callback: typeof deleted) => { deleted = callback; },
      /** Every row of a message is there before the first is announced. */
      insert: (...added: any[]) => {
        rows.push(...added);
        for (const row of added) inserted({}, row);
      },
      clear: () => {
        rows.length = 0;
        deleted();
      },
    };
  };
  const connect = () => {
    const db = {
      openConversation: table(), conversationPassages: table(), conversationPassageOptions: table(), conversationPassageAlternates: table(),
      conversationChecks: table(),
      conversationEditors: table(), conversationVoices: table(), conversationStateVariables: table(),
      conversationPresence: table(), passageText: table(),
    };
    let applied = () => {};
    const connection = {
      db,
      /** What the server sends once a subscription to texts applies. */
      texts: [] as any[],
      connected: (_conn: any) => {},
      disconnected: (_ctx: unknown, _error?: Error, _nextAttempt?: number) => {},
      connectionId: { toHexString: () => "me" },
      reducers: {
        setProfile: async () => {},
        publishPresence: async () => {},
        editConversation: async (): Promise<void> => {},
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
          if (name === "onDisconnect") connection.disconnected = value;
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
function typing(word: string, firstId: bigint, passageOptionId?: bigint, passageId = 1n, passageAlternateId?: bigint) {
  const doc = new Y.Doc();
  const rows: PassageText[] = [];
  doc.on("update", (update: Uint8Array) =>
    rows.push({ updateId: firstId + BigInt(rows.length), passageId, passageOptionId, passageAlternateId, update }));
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
    return state.graph.nodes.map((node) => [node.text, ...[...node.options, ...node.alternates ?? []].map(({ text }) => text)]);
  };
  const connection = fake.current;
  const rows = [...typing("harbor", 1n), ...typing("wait", 7n, 11n), ...typing("sea", 21n, undefined, 1n, 12n)];

  connection.db.openConversation.rows.push({
    conversationId: 1n, name: "Dockside", identifier: "dockside", entryPoint: 1n, openings: [], userId: 1n, gameId: 1n,
    access: { tag: "Write" }, gameAccess: { tag: "Write" },
  });
  connection.db.conversationPassages.rows.push(passageRow(1n));
  connection.db.conversationPassageOptions.rows.push(
    { passageOptionId: 11n, passageId: 1n, place: 0, mutations: [], signals: [], created: made });
  connection.db.conversationPassageAlternates.rows.push({ passageAlternateId: 12n, passageId: 1n, place: 0, created: made });
  connection.texts = shuffled(rows);
  connection.connected(connection);
  await settle();
  expect(texts()).toEqual([["harbor", "wait", "sea"]]);
  expect(appliedOf(rows)).toEqual(inOrder(rows));

  // Refused, so it goes back to the rows it holds of that text, and only that one.
  connection.reducers.editConversation = async () => { throw new Error("No."); };
  // With a move, which is saved at once.
  session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, text: "harbor!", position: { x: 1, y: 1 } })) }));
  await settle();
  expect(texts()).toEqual([["harbor", "wait", "sea"]]);
  expect(appliedOf(rows)).toEqual(inOrder(rows.filter((row) => row.passageOptionId === undefined && row.passageAlternateId === undefined)));

  // A Passage that shows up later brings all of its text at once.
  const later = typing("fog", 11n, undefined, 2n);
  connection.texts = shuffled(later);
  connection.db.conversationPassages.insert(passageRow(2n));
  await settle();
  expect(texts()).toEqual([["harbor", "wait", "sea"], ["fog"]]);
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
    conversationId: 1n, name: "Dockside", identifier: "dockside", entryPoint: 1n, openings: [], userId: 1n, gameId: 1n,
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

describe("letting go of a Conversation", () => {
  const conversationRow = {
    conversationId: 1n, name: "Dockside", identifier: "dockside", entryPoint: 1n, openings: [], userId: 1n, gameId: 1n,
    access: { tag: "Write" }, gameAccess: { tag: "Write" },
  };
  const sdkError = (name: string) => Object.assign(new Error("No."), { name });
  const moment = () => vi.advanceTimersByTimeAsync(0);

  /** Someone who has it open, and a server that answers when it's told to. */
  const open = async () => {
    const page = { phase: "", notes: [] as string[] };
    const session = openConversation(
      { uri: "http://fake", database: "fake", token: "", conversationId: 1n, profile: {} },
      { changed: ({ phase }) => { page.phase = phase; }, presence: () => {}, note: (message) => page.notes.push(message), error: () => {} },
    );
    close = session.close;
    const connection = fake.current;
    const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];
    const save = vi.fn(() => new Promise<void>((resolve, reject) => { answers.push({ resolve, reject }); }));
    connection.reducers.editConversation = save;
    // Calls that weren't answered fail with it.
    const disconnect = vi.spyOn(connection, "disconnect")
      .mockImplementation(() => answers.forEach(({ reject }) => reject(sdkError("UnknownCallResultError"))));
    connection.db.openConversation.rows.push(conversationRow);
    connection.db.conversationPassages.rows.push(passageRow(1n));
    connection.connected(connection);
    await moment();
    expect(page.phase).toBe("open");
    const set = (to: { title?: string; position?: { x: number; y: number } }) =>
      session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => ({ ...node, ...to })) }));
    return {
      page, session, connection, answers, save, disconnect,
      type: (title: string) => set({ title }),
      move: (x: number) => set({ position: { x, y: 0 } }),
    };
  };

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("saves what was being typed first, starting at once", async () => {
    const { session, type, save, answers, disconnect, page } = await open();
    type("Last words");
    expect(save).not.toHaveBeenCalled();
    session.close();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(disconnect).not.toHaveBeenCalled();
    answers[0].resolve();
    await moment();
    expect(disconnect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(page.notes).toEqual([]);
  });

  it("waits for the save under way, and saves the rest after it", async () => {
    const { session, move, type, save, answers, disconnect } = await open();
    move(1);
    type("Last words");
    session.close();
    expect(save).toHaveBeenCalledTimes(1);
    answers[0].resolve();
    await moment();
    expect(save).toHaveBeenCalledTimes(2);
    expect(disconnect).not.toHaveBeenCalled();
    answers[1].resolve();
    await moment();
    expect(disconnect).toHaveBeenCalled();
  });

  it("disconnects right away with nothing to save, also before it's open", async () => {
    const { session, disconnect } = await open();
    session.close();
    await moment();
    expect(disconnect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    session.close();
    expect(disconnect).toHaveBeenCalledTimes(1);

    const early = openConversation(
      { uri: "http://fake", database: "fake", token: "", conversationId: 1n, profile: {} },
      { changed: () => {}, presence: () => {}, note: () => {}, error: () => {} },
    );
    const earlyDisconnect = vi.spyOn(fake.current, "disconnect");
    early.close();
    await moment();
    expect(earlyDisconnect).toHaveBeenCalled();
  });

  it.each(["while offline", "without an answer"])("gives up after three seconds %s", async (when) => {
    const { session, connection, type, move, save, disconnect, page } = await open();
    if (when === "while offline") connection.disconnected({}, undefined, 500);
    else move(1);
    type("Last words");
    session.close();
    await vi.advanceTimersByTimeAsync(2999);
    expect(disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(disconnect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(when === "while offline" ? 0 : 1);
    expect(page.notes).toEqual([]);
  });

  it("tries the last save again when it's lost, and doesn't when it's refused", async () => {
    const { session, move, save, answers, disconnect, page } = await open();
    move(1);
    session.close();
    answers[0].reject(sdkError("UnknownCallResultError"));
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(disconnect).not.toHaveBeenCalled();
    answers[1].reject(sdkError("SenderError"));
    await moment();
    expect(disconnect).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(page.notes).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("stops when Access is lost, and reports a save that breaks after that", async () => {
    const { connection, move, type, save, answers, page } = await open();
    move(1);
    type("Typed");
    connection.db.openConversation.clear();
    await moment();
    expect(page.phase).toBe("shut");
    const crash = sdkError("InternalError");
    answers[0].reject(crash);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(errors).toEqual([crash]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(page).toEqual({ phase: "shut", notes: [] });

    // Let back in, it goes on as if just opened.
    connection.db.openConversation.insert(conversationRow);
    await moment();
    expect(page.phase).toBe("open");
    move(2);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("reports a crash of the server once, and says that it isn't saved", async () => {
    const { move, answers, page } = await open();
    move(1);
    const crash = sdkError("InternalError");
    answers[0].reject(crash);
    await moment();
    expect(errors).toEqual([crash]);
    expect(page.notes).toEqual(["This couldn't be saved: No."]);
  });
});
