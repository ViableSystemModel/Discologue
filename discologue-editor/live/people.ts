import { sign } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { afterAll, expect, inject, vi } from "vitest";
import { openConversation, type ConversationState, type Presence } from "../src/backend/conversation";
import { connectWorkspace, EMPTY_WORKSPACE, type Workspace } from "../src/backend/workspace";
import type { GraphNode, Kind, NodeOf, PassageNode } from "../src/domain/schema";

/** People who use the editor, for the tests in this folder. */

export const server = { uri: inject("uri"), database: inject("database") };
export const closers: (() => void)[] = [];
afterAll(() => closers.forEach((close) => close()));

export const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 5_000, interval: 10 });

export function tokenFor(person: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "ES256", typ: "JWT" })}.${encode({
    iss: inject("issuer"), sub: `user_${person}`, aud: [], iat: now, exp: now + 3600,
  })}`;
  const signature = sign("sha256", Buffer.from(body), { key: inject("signingKey"), dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}

/** Someone with the workspace pages open. */
export async function signIn(displayName: string, uri = server.uri) {
  const person = { token: tokenFor(displayName.toLowerCase()), profile: { displayName } };
  const view = { data: EMPTY_WORKSPACE as Workspace, ready: false, problem: "" };
  const session = connectWorkspace({ ...server, uri, ...person }, {
    data: (data) => Object.assign(view, { data, ready: true, problem: "" }),
    error: (message) => (view.problem = message),
  });
  closers.push(session.close);
  await waitFor(() => expect(view).toMatchObject({ ready: true, problem: "" }));
  return { ...person, view, session, ask: session.reducers };
}

/** Someone with the editor open. */
export function openEditor(person: { token: string; profile: { displayName: string } }, conversationId: bigint, uri = server.uri) {
  const page = {
    state: { phase: "loading" } as ConversationState,
    presence: [] as Presence[],
    notes: [] as string[],
    problem: "",
  };
  const session = openConversation({ ...server, uri, ...person, conversationId }, {
    changed: (state) => (page.state = state),
    presence: (presence) => (page.presence = presence),
    note: (message) => page.notes.push(message),
    error: (message) => (page.problem = message),
  });
  closers.push(session.close);
  const open = () => {
    if (page.state.phase !== "open") throw new Error(`The Conversation is ${page.state.phase}.`);
    return page.state;
  };
  const nodes = () => open().graph.nodes;
  const node = (id: string) => nodes().find((each) => each.id === id);
  const change = (update: (nodes: ReadonlyArray<GraphNode>) => ReadonlyArray<GraphNode>) =>
    session.change((scene) => ({ ...scene, nodes: update(scene.nodes) }));
  const setNode = <Of extends Kind = "passage">(id: string, to: Partial<NodeOf<Of>>) =>
    change((nodes) => nodes.map((each) => (each.id === id ? { ...each, ...to } as GraphNode : each)));
  return {
    ...session,
    page,
    open,
    nodes,
    /** Undefined when it's deleted or something else. */
    get: <Of extends Kind>(kind: Of, id: string) => {
      const found = node(id);
      return found?.kind === kind ? found as NodeOf<Of> : undefined;
    },
    add: (...more: GraphNode[]) => change((nodes) => [...nodes, ...more]),
    remove: (id: string) => change((nodes) => nodes.filter((each) => each.id !== id)),
    setNode,
    access: () => open().info.access.tag,
    /** Of the Passage that every Conversation begins with. */
    text: () => (nodes()[0] as PassageNode | undefined)?.text,
    setText: (id: string, text: string) => setNode(id, { text }),
  };
}

export type SignedIn = Awaited<ReturnType<typeof signIn>>;

/** Makes a Game, which comes with a Team, and a Conversation in it. */
export async function startGame(owner: SignedIn) {
  await owner.ask.createGame({ name: "Harbor Lights" });
  await waitFor(() => expect(owner.view.data.teams).toHaveLength(1));
  const { teamId } = owner.view.data.teams[0];
  await owner.ask.createConversation({ teamId, name: "Dockside" });
  await waitFor(() => expect(owner.view.data.conversations).toHaveLength(1));
  return { teamId, conversationId: owner.view.data.conversations[0].conversationId };
}

export async function joinTeam(owner: SignedIn, teamId: bigint, joiner: SignedIn) {
  await owner.ask.createTeamInvite({ teamId, access: { tag: "Write" }, recipientLabel: undefined });
  const invite = await waitFor(() => {
    const pending = owner.view.data.invites.find((each) => each.status.tag === "Pending");
    expect(pending).toBeDefined();
    return pending!;
  });
  await joiner.ask.acceptTeamInvite({ token: invite.token });
}

/** A black picture. */
export function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits each of red, green and blue.
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc(height * (1 + width * 3)))),
    chunk("IEND", Buffer.alloc(0)),
  ]));
}
