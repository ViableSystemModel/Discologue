import { Cause, Logger } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo, ExpectedError } from "../errors/errors";
import { openConversation } from "./conversation";
import { connectWorkspace } from "./workspace";

// With the SDK itself, as how it words things decides what's reported.
class Socket {
  static last: Socket;
  readyState = 1;
  protocol = "";
  onopen = () => {};
  onclose = (_event: { code: number; reason: string }) => {};
  onmessage = (_event: { data: ArrayBuffer }) => {};
  constructor() { Socket.last = this; }
  send() {}
  close() {}
}
/** Uncompressed, the first kind of message, and then who the person is, with an empty token. */
const HELLO = new Uint8Array(2 + 32 + 16 + 4);
/** There's no such kind of message. */
const UNREADABLE = new Uint8Array([0, 250, 1, 2, 3]);

const logged: { level: string; error: unknown }[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.stubGlobal("WebSocket", Socket);
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  alsoLogTo(Logger.make(({ cause, logLevel }) => { logged.push({ level: logLevel, error: Cause.squash(cause) }); }));
});
let close: () => void;
afterEach(() => {
  close();
  alsoLogTo(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const target = { uri: "http://fake", database: "fake", token: "", conversationId: 1n, profile: {} };
const nothing = () => {};
const open = {
  conversation: () => openConversation(target, { changed: nothing, presence: nothing, note: nothing, error: nothing }),
  workspace: () => connectWorkspace(target, { data: nothing, error: nothing }),
};

it.each([
  ["a broken line", () => Socket.last.onclose({ code: 1006, reason: "" }), "The connection was lost. Reconnecting…"],
  ["something it can't read", () => Socket.last.onmessage({ data: UNREADABLE.buffer }), "The connection was lost (Invalid server message). Reload the page to go on."],
])("tells pages outside of a conversation about %s", async (_what, happen, message) => {
  const error = vi.fn();
  close = connectWorkspace(target, { data: nothing, error }).close;
  await settle();
  Socket.last.onopen();
  Socket.last.onmessage({ data: HELLO.buffer });
  await settle();
  expect(error).not.toHaveBeenCalled();
  happen();
  await settle();
  expect(error.mock.calls).toEqual([[message]]);
  close();
  await settle();
  expect(error).toHaveBeenCalledTimes(1);
});

describe.each(["conversation", "workspace"] as const)("the connection of a %s", (kind) => {
  const connect = async (...messages: Uint8Array<ArrayBuffer>[]) => {
    close = open[kind]().close;
    await settle();
    Socket.last.onopen();
    for (const { buffer } of messages) Socket.last.onmessage({ data: buffer });
    await settle();
  };

  it.each([["while connecting", []], ["later", [HELLO]]])("reports a message it can't read %s", async (_when, before) => {
    await connect(...before, UNREADABLE);
    // Calls that were still going on are lost with it, which is only logged.
    expect(logged.filter(({ level }) => level === "Error"))
      .toEqual([{ level: "Error", error: expect.objectContaining({ message: "Invalid server message" }) }]);
  });

  it.each([["while connecting", []], ["later", [HELLO]]])("only logs that it's lost %s", async (_when, before) => {
    await connect(...before);
    Socket.last.onclose({ code: 1006, reason: "Invalid server message" });
    await settle();
    expect(logged).toContainEqual({ level: "Warn", error: expect.any(ExpectedError) });
    expect(logged.filter(({ level }) => level === "Error")).toEqual([]);
  });
});
