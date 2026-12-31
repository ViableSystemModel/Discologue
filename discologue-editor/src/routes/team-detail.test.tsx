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
import type { MyTeam, MyTeamMember, MyTeamRelease } from "~/spacetime_bindings/types";
import TeamDetailPage from "./team-detail";

vi.mock("@lucide/solid", () => new Proxy({}, { has: () => true, get: (_icons, name) => name === "then" ? undefined : () => null }));
vi.mock("clerk-solidjs", () => ({ Show: (props: { when: string; children: unknown }) => props.when === "signed-in" ? props.children : null }));
vi.mock("~/components/AuthControls", () => ({ AuthControls: () => null }));
vi.mock("~/backend/server", () => ({ server: {} }));
vi.mock("~/lib/account", () => ({
  useAccount: () => ({ account: () => ({ status: "signed-in" }), profile: () => ({}), freshToken: async () => "x" }),
}));

let data: Workspace;
let shared: SharedDefinitions;
let tell = () => {};
let tellShared = () => {};
let unreleased: Unreleased[] = [];
const reducers = {
  makeTeamRelease: vi.fn(async (_: object) => {}),
  describeTeamRelease: vi.fn(async (_: object) => {}),
  setTeamMemberCanRelease: vi.fn(async (_: object) => {}),
};
const readReleased = vi.fn(async (ids: ReadonlyArray<bigint>) => new Map(ids.map((id) => [id, graph])));
vi.mock("~/backend/workspace", async (original) => ({
  ...await original<object>(),
  connectWorkspace: (_target: unknown, on: Parameters<typeof connectWorkspace>[1]) => {
    tell = () => on.data(data);
    queueMicrotask(tell);
    return {
      reducers, readReleased, close() {}, setProfile() {},
      previewTeamRelease: async () => unreleased,
      watchShared: (_gameId: bigint, tell: (now: SharedDefinitions) => void) => {
        tellShared = () => tell(shared);
        queueMicrotask(tellShared);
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
const release = (number: number, change: Partial<MyTeamRelease> = {}): MyTeamRelease => ({
  teamReleaseId: BigInt(number), teamId: 1n, number, name: undefined, notes: undefined, madeBy: "Ana", madeAt: at("2027-01-01T10:00:00Z"),
  conversations: [{ conversationCopyId: 5n, conversationId: 9n, name: "Dockside", identifier: "dockside", currentIdentifier: "dockside", identifiedAt: undefined }],
  ...change,
});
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
const load = async () => {
  const Router = createRouter({ routes: [{ path: "/teams/:teamId", component: TeamDetailPage }] });
  stop = render(() => <Router>{(props) => <>{props.children}</>}</Router>, document.body);
  await shows("Team Releases (");
};

beforeEach(() => {
  vi.clearAllMocks();
  data = { ...EMPTY_WORKSPACE, teams: [team()] };
  shared = {
    voices: [{ id: "7", name: "Mara", identifier: "mara", color: "#fff" }], stateVariables: [],
    changedAt: { voice: new Map([["7", 0]]), stateVariable: new Map() },
  };
  unreleased = [];
  history.replaceState(null, "", "/teams/1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

it("shows what a Team released to someone on another Team, who can't make any", async () => {
  data = {
    ...data,
    teams: [team({ role: undefined })],
    releases: [release(1, { name: "Slice", notes: "The harbor." }), release(2), release(1, { teamReleaseId: 9n, teamId: 2n, name: "Not theirs" })],
  };
  await load();
  await shows("Team Releases (2)");
  expect(text()).toMatch(/Release 2.*Release 1: Slice.*The harbor\./);
  expect(text()).toContain("You can read what it has released.");
  expect(text()).not.toContain("Not theirs");
  expect(button("Make a release…")).toBeUndefined();
  expect(button("Edit the name and notes of Release 1")).toBeUndefined();
});

it("shows what's new, changed and wrong before making one", async () => {
  data = { ...data, teams: [team({ canRelease: true })], releases: [release(3)] };
  const nodes = [{ ...graph.nodes[0], voiceId: null }];
  unreleased = [
    { graph: { ...graph, id: "9", nodes }, sinceLastRelease: "Changed" },
    { graph: { ...graph, id: "10", title: "Lighthouse" }, sinceLastRelease: "New" },
    { graph: { ...graph, id: "11", title: "Storm" }, sinceLastRelease: "Unchanged" },
  ];
  await load();
  press("Make a release…");
  await shows("What release 4 will have");
  await shows('Passage "Pier" has no Voice.');
  expect(text()).toContain("New: Lighthouse");
  expect(text()).toContain("Changed: Dockside");
  expect(text()).toContain("1 Conversation the same as in the last release.");
  expect(text()).toContain("Everyone on this Game’s Teams, and the Game’s owner, will be able to read these Conversations");

  type("#new-release-name", " Slice ");
  type("#new-release-notes", "  ");
  press("Make release 4");
  await shows("The release is made.");
  expect(reducers.makeTeamRelease.mock.calls).toEqual([[{ teamId: 1n, name: "Slice", notes: undefined }]]);
  expect(button("Make a release…")).toBeDefined();
});

it("flags what changed after a release so that it no longer fits, and reads each Conversation once", async () => {
  const renamed = { ...release(2).conversations[0], currentIdentifier: "harbor", identifiedAt: at("2027-01-03T10:00:00Z") };
  data = { ...data, releases: [release(1), release(2, { madeAt: at("2027-01-02T10:00:00Z"), conversations: [renamed] })] };
  await load();
  await vi.waitFor(() => { flush(); expect(text()).not.toContain("Checking whether"); });
  expect(text()).toContain("The Identifier of “Dockside” was dockside in this release. It changed to harbor on");
  expect(text()).not.toContain("was deleted");

  // Between the two.
  shared = {
    ...shared, voices: [{ ...shared.voices[0], deleted: true }],
    changedAt: { ...shared.changedAt, voice: new Map([["7", Date.parse("2027-01-01T12:00:00Z")]]) },
  };
  tellShared();
  await shows("The Voice “Mara” was deleted on");
  const [second, first] = [...document.querySelectorAll("section li")].filter((each) => /^Release \d/.test(each.textContent!));
  expect(first.textContent).toContain('Dockside: Passage "Pier" uses the deleted Voice "Mara".');
  expect(first.querySelector("time[title='2027-01-01 12:00 UTC']")).not.toBeNull();
  expect(second.textContent).not.toContain("Mara");
  tell();
  flush();
  expect(readReleased.mock.calls).toEqual([[[5n]]]);
});

it("changes the name and notes of a release", async () => {
  data = { ...data, teams: [team({ canRelease: true })], releases: [release(1, { name: "Slice", notes: "Old." })] };
  await load();
  press("Edit the name and notes of Release 1");
  type("#release-1-notes", "New.");
  press("Save");
  await shows("Saved.");
  expect(reducers.describeTeamRelease.mock.calls).toEqual([[{ teamReleaseId: 1n, name: "Slice", notes: "New." }]]);
});

it("lets who manages a Team choose who may release, apart from its owners", async () => {
  data = {
    ...data, teams: [team({ role: { tag: "Owner" }, canManage: true, canRelease: true })],
    members: [member({ userId: 1n, label: "Ana", role: { tag: "Owner" }, canRelease: true }), member({ userId: 2n, label: "Ben" })],
  };
  await load();
  const box = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="${name} may make Team Releases"]`)!;
  expect([box("Ana").checked, box("Ana").disabled, box("Ben").checked, box("Ben").disabled]).toEqual([true, true, false, false]);
  box("Ben").click();
  await shows("Ben may make Team Releases now.");
  expect(reducers.setTeamMemberCanRelease.mock.calls).toEqual([[{ teamId: 1n, memberUserId: 2n, canRelease: true }]]);

  reducers.setTeamMemberCanRelease.mockRejectedValueOnce(new Error("No."));
  box("Ben").click();
  await shows("No.");
  expect(box("Ben").checked).toBe(false);
});
