import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type connectWorkspace, EMPTY_WORKSPACE } from "~/backend/workspace";
import { useWorkspace } from "./workspace";

const made: { token: string; close: () => void; on: Parameters<typeof connectWorkspace>[1] }[] = [];
let freshToken = vi.fn(async () => "fresh");
vi.mock("~/backend/server", () => ({ server: {} }));
vi.mock("~/backend/workspace", async (original) => ({
  ...await original<object>(),
  connectWorkspace: ({ token }: { token: string }, on: Parameters<typeof connectWorkspace>[1]) => {
    const close = vi.fn();
    made.push({ token, close, on });
    return { close, setProfile() {}, reducers: {} };
  },
}));
vi.mock("./account", () => ({
  NOT_CONFIRMED: "Not confirmed",
  useAccount: () => ({ account: () => ({ status: "signed-in" }), profile: () => ({}), freshToken }),
}));

let leave = () => {};
const visit = () => createRoot((dispose) => {
  leave = dispose;
  return useWorkspace();
});
const settle = async () => {
  flush();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};
beforeEach(() => {
  made.length = 0;
  freshToken = vi.fn(async () => "fresh");
});
afterEach(() => {
  leave();
  vi.restoreAllMocks();
});

it("still has what it loaded while the connection is lost, but nothing can be changed", async () => {
  const workspace = visit();
  await settle();
  const states = () => [workspace.loaded(), workspace.ready(), workspace.connection(), workspace.games().length];
  expect(states()).toEqual([false, false, "Connecting to SpacetimeDB…", 0]);
  const [{ on }] = made;
  on.data({ ...EMPTY_WORKSPACE, games: [{} as never] });
  flush();
  expect(states()).toEqual([true, true, "Connected to SpacetimeDB", 1]);
  on.error("The connection was lost. Reconnecting…");
  flush();
  expect(states()).toEqual([true, false, "Not connected to SpacetimeDB", 1]);
});

it("connects each page with a token that still works", async () => {
  visit();
  await settle();
  leave();
  freshToken.mockResolvedValue("newer");
  visit();
  await settle();
  expect(made.map(({ token }) => token)).toEqual(["fresh", "newer"]);
  expect(made[0].close).toHaveBeenCalled();
});

it("doesn't connect when the page was left before there's a token, and says when there's none", async () => {
  visit();
  flush();
  leave();
  await settle();
  expect(made).toEqual([]);

  vi.spyOn(console, "log").mockImplementation(() => {});
  freshToken.mockRejectedValue(new Error("offline"));
  const workspace = visit();
  await settle();
  expect([made, workspace.error(), workspace.connection()]).toEqual([[], "Not confirmed", "Not connected to SpacetimeDB"]);
});
