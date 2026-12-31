// @vitest-environment happy-dom
import { createRouter } from "@solidjs/router";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { Timestamp } from "spacetimedb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type connectWorkspace, EMPTY_WORKSPACE, type Unreleased, type Workspace } from "~/backend/workspace";
import type { SharedDefinitions } from "~/domain/releases";
import type { ConversationGraph } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import type { MyGame, MyGameRelease, MyTeam, MyTeamMember, MyTeamRelease } from "~/spacetime_bindings/types";
import GameDetailPage from "./game-detail";

vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));
vi.mock("clerk-solidjs", () => ({ Show: (props: { when: string; children: unknown }) => props.when === "signed-in" ? props.children : null }));
vi.mock("~/components/AuthControls", () => ({ AuthControls: () => null }));
vi.mock("~/backend/server", () => ({ server: {} }));
vi.mock("~/lib/account", () => ({
  useAccount: () => ({ account: () => ({ status: "signed-in" }), profile: () => ({}), freshToken: async () => "x" }),
}));

let data: Workspace;
let shared: SharedDefinitions;
let unreleased: Unreleased[] = [];
const reducers = {
  makeGameRelease: vi.fn(async (_: object) => {}),
  describeGameRelease: vi.fn(async (_: object) => {}),
  setCanReleaseGame: vi.fn(async (_: object) => {}),
};
const readReleased = vi.fn(async (ids: ReadonlyArray<bigint>) => new Map(ids.map((id) => [id, graph])));
vi.mock("~/backend/workspace", async (original) => ({
  ...await original<object>(),
  connectWorkspace: (_target: unknown, on: Parameters<typeof connectWorkspace>[1]) => {
    queueMicrotask(() => on.data(data));
    return {
      reducers, readReleased, close() {}, setProfile() {},
      previewTeamRelease: async () => unreleased,
      watchShared: (_gameId: bigint, tell: (now: SharedDefinitions) => void) => {
        queueMicrotask(() => tell(shared));
        return () => {};
      },
    };
  },
}));

const at = (iso: string) => Timestamp.fromDate(new Date(iso));
const team = (change: Partial<MyTeam> = {}): MyTeam =>
  ({ teamId: 1n, gameId: 1n, name: "Writers", role: { tag: "Reader" }, canManage: false, canRelease: false, ...change });
const member = (change: Partial<MyTeamMember> = {}): MyTeamMember =>
  ({ teamId: 1n, userId: 1n, label: "Ana", imageUrl: undefined, role: { tag: "Reader" }, isMe: false, canRelease: false, ...change });
const teamRelease = (teamReleaseId: bigint, number: number, change: Partial<MyTeamRelease> = {}): MyTeamRelease => ({
  teamReleaseId, teamId: 1n, number, name: undefined, notes: undefined, madeBy: "Ana", madeAt: at("2027-01-01T10:00:00Z"),
  conversations: [{ conversationCopyId: 5n, conversationId: 9n, name: "Dockside", identifier: "dockside", currentIdentifier: "dockside", identifiedAt: undefined }],
  ...change,
});
const gameRelease = (number: number, change: Partial<MyGameRelease> = {}): MyGameRelease => ({
  gameReleaseId: BigInt(number), gameId: 1n, number, name: undefined, notes: undefined, madeBy: "Ana", madeAt: at("2027-01-05T10:00:00Z"),
  teamReleaseIds: [1n], conversations: [{ conversationCopyId: 5n, identifier: "dockside" }],
  ...change,
});
const game = (change: Partial<MyGame> = {}): MyGame => ({ gameId: 1n, name: "Harbor Lights", owned: false, ...change });
const graph: ConversationGraph = {
  ...EMPTY_GRAPH, id: "9", title: "Dockside", startNodeId: "1",
  nodes: [{ id: "1", title: "Pier", voiceId: "7", text: "", position: { x: 0, y: 0 }, options: [] }],
};

let stop = () => {};
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name);
const press = (name: string) => {
  button(name)!.click();
  flush();
};
const shows = (what: string) => vi.waitFor(() => {
  flush();
  expect(text()).toContain(what);
});
const type = (selector: string, value: string) => {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
};
const choice = (name: string) => document.querySelector<HTMLSelectElement>(`[aria-label="What to include of ${name}"]`);
const choose = (name: string, value: string) => {
  const select = choice(name)!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
};
const load = async () => {
  const Router = createRouter({ routes: [{ path: "/games/:gameId", component: GameDetailPage }] });
  stop = render(() => <Router>{(props) => <>{props.children}</>}</Router>, document.body);
  await shows("Game Releases (");
};

beforeEach(() => {
  vi.clearAllMocks();
  data = { ...EMPTY_WORKSPACE, games: [game()], teams: [team()] };
  shared = {
    voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#fff" }], stateVariables: [],
    changedAt: { voice: new Map([["7", 0]]), stateVariable: new Map() },
  };
  unreleased = [];
  history.replaceState(null, "", "/games/1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

it("shows everyone on the Game what each release is made of", async () => {
  data = {
    ...data,
    teams: [team(), team({ teamId: 2n, name: "Quests", role: undefined })],
    releases: [
      teamRelease(1n, 4, { name: "Slice" }),
      teamRelease(2n, 1, { teamId: 2n, conversations: [{ ...teamRelease(1n, 1).conversations[0], conversationCopyId: 6n, name: "Lighthouse" }] }),
    ],
    gameReleases: [
      gameRelease(1, { name: "Demo", notes: "For the fair." }),
      gameRelease(2, { teamReleaseIds: [1n, 2n], conversations: [{ conversationCopyId: 5n, identifier: "harbor" }, { conversationCopyId: 6n, identifier: "lighthouse" }] }),
      gameRelease(1, { gameReleaseId: 9n, gameId: 2n, name: "Another Game's" }),
    ],
  };
  await load();
  await shows("Game Releases (2)");
  const [second, first] = [...document.querySelectorAll("section li")].filter((each) => /^Game Release \d/.test(each.textContent!.trim()));
  expect(second.textContent).toMatch(/Writers: Release 4: Slice.*Quests: Release 1.*2 Conversations.*Dockside harbor.*Lighthouse lighthouse/s);
  expect(first.textContent).toMatch(/Game Release 1: Demo.*For the fair\..*Dockside dockside/s);
  expect(first.textContent).not.toContain("Quests");
  expect(text()).not.toContain("Another Game's");

  expect(text()).toContain("The Game’s owner chooses who may make them.");
  expect(button("Make a Game Release…")).toBeUndefined();
  expect(button("Edit the name and notes of Game Release 1")).toBeUndefined();
  expect(text()).not.toContain("Who may make Game Releases");
});

it("suggests the newest Team Releases, flags what no longer fits, and says which Teams are left out", async () => {
  const renamed = { ...teamRelease(1n, 1).conversations[0], currentIdentifier: "harbor", identifiedAt: at("2027-01-03T10:00:00Z") };
  data = {
    ...data,
    teams: [team({ teamId: 3n, name: "Barks" }), team(), team({ teamId: 2n, name: "Quests" })],
    releases: [teamRelease(1n, 1, { name: "Slice", conversations: [renamed] }), teamRelease(2n, 2), teamRelease(3n, 1, { teamId: 2n })],
    gameReleasers: [{ gameId: 1n, userId: 1n, isMe: true }],
    gameReleases: [gameRelease(3)],
  };
  shared = {
    ...shared, voices: [{ ...shared.voices[0], deleted: true }],
    changedAt: { ...shared.changedAt, voice: new Map([["7", Date.parse("2027-01-02T12:00:00Z")]]) },
  };
  await load();
  press("Make a Game Release…");
  await shows("What Game Release 4 will have");
  await shows("The Voice “Mara” was deleted on");
  expect([choice("Writers")!.value, choice("Quests")!.value, choice("Barks")]).toEqual(["2", "3", null]);
  expect(text()).toContain("This Team has no Team Release yet, so it’s left out.");
  expect(text()).not.toContain("The Identifier of");
  expect([...choice("Writers")!.options].map((each) => each.value)).toEqual(["2", "1", "out"]);

  choose("Writers", "1");
  await shows("The Identifier of “Dockside” was dockside in this release. It changed to harbor on");
  choose("Quests", "out");
  expect(text()).toContain("The Voice “Mara” was deleted on");
  type("#new-game-release-name", " Demo ");
  press("Make Game Release 4");
  await shows("The Game Release is made.");
  expect(reducers.makeGameRelease.mock.calls).toEqual([[
    { gameId: 1n, name: "Demo", notes: undefined, teamReleaseIds: [1n], releaseNowTeamIds: [] },
  ]]);
  expect(button("Make a Game Release…")).toBeDefined();
});

it("releases the only Team as it is now along with the Game", async () => {
  data = { ...data, games: [game({ owned: true })], teams: [team({ canRelease: true })], releases: [teamRelease(1n, 1)] };
  unreleased = [{ graph: { ...graph, nodes: [{ ...graph.nodes[0], voiceId: null }] }, sinceLastRelease: "Changed" }];
  reducers.makeGameRelease.mockRejectedValueOnce(new Error("Not today."));
  await load();
  press("Make a Game Release…");
  await shows("Changed: Dockside");
  await shows('Passage "Pier" has no Voice.');
  expect(choice("Writers")!.value).toBe("now");
  expect(text()).toContain("will be able to read what Writers has now");
  press("Make Game Release 1");
  await shows("Not today.");
  press("Make Game Release 1");
  await shows("The Game Release is made.");
  expect(reducers.makeGameRelease.mock.lastCall).toEqual([
    { gameId: 1n, name: undefined, notes: undefined, teamReleaseIds: [], releaseNowTeamIds: [1n] },
  ]);
});

it("needs at least one Team", async () => {
  data = { ...data, games: [game({ owned: true })], releases: [teamRelease(1n, 1)] };
  await load();
  press("Make a Game Release…");
  expect(button("Make Game Release 1")!.disabled).toBe(false);
  choose("Writers", "out");
  expect(button("Make Game Release 1")!.disabled).toBe(true);
  expect(text()).not.toContain("will be able to read");
});

it("changes the name and notes of a release", async () => {
  data = { ...data, games: [game({ owned: true })], gameReleases: [gameRelease(1, { name: "Demo", notes: "Old." })] };
  await load();
  press("Edit the name and notes of Game Release 1");
  type("#game-release-1-notes", "New.");
  press("Save");
  await shows("Saved.");
  expect(reducers.describeGameRelease.mock.calls).toEqual([[{ gameReleaseId: 1n, name: "Demo", notes: "New." }]]);
});

it("lets the Game's owner choose who else may make releases", async () => {
  data = {
    ...data, games: [game({ owned: true })], teams: [team(), team({ teamId: 2n, name: "Quests" }), team({ teamId: 3n, gameId: 2n })],
    members: [
      member({ isMe: true }), member({ userId: 3n, label: "Cy" }), member({ userId: 2n, label: "Ben" }),
      member({ teamId: 2n, userId: 2n, label: "Ben" }), member({ teamId: 3n, userId: 4n, label: "Di" }),
    ],
    gameReleasers: [{ gameId: 1n, userId: 3n, isMe: false }, { gameId: 2n, userId: 2n, isMe: false }],
  };
  await load();
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>("[aria-label$='may make Game Releases']")];
  expect(boxes().map((box) => [box.ariaLabel ?? box.getAttribute("aria-label"), box.checked]))
    .toEqual([["Ben may make Game Releases", false], ["Cy may make Game Releases", true]]);
  boxes()[0].click();
  await shows("Ben may make Game Releases now.");
  expect(reducers.setCanReleaseGame.mock.calls).toEqual([[{ gameId: 1n, memberUserId: 2n, canRelease: true }]]);

  reducers.setCanReleaseGame.mockRejectedValueOnce(new Error("No."));
  boxes()[1].click();
  await shows("No.");
  expect(boxes()[1].checked).toBe(true);
});
