import { sign } from "node:crypto";
import { afterAll, expect, inject, test, vi } from "vitest";
import { openConversation, type ConversationInfo, type RemoteCursor } from "../src/backend/conversation";
import { connectWorkspace, EMPTY_WORKSPACE, type Workspace } from "../src/backend/workspace";
import type { ConversationGraph } from "../src/domain/schema";
import { DbConnection } from "../src/spacetime_bindings";

const server = { uri: inject("uri"), database: inject("database") };
const closers: (() => void)[] = [];
afterAll(() => closers.forEach((close) => close()));

const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 5_000, interval: 10 });

function tokenFor(person: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "ES256", typ: "JWT" })}.${encode({
    iss: inject("issuer"), sub: `user_${person}`, aud: [], iat: now, exp: now + 3600,
  })}`;
  const signature = sign("sha256", Buffer.from(body), { key: inject("signingKey"), dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}

/** Someone with the workspace pages open. */
async function signIn(displayName: string) {
  const person = { token: tokenFor(displayName.toLowerCase()), profile: { displayName } };
  const view = { data: EMPTY_WORKSPACE as Workspace, ready: false, errors: [] as string[] };
  const session = connectWorkspace({ ...server, ...person }, {
    data: (data) => Object.assign(view, { data, ready: true }),
    error: (message) => view.errors.push(message),
  });
  closers.push(session.close);
  await waitFor(() => expect(view).toMatchObject({ ready: true, errors: [] }));
  return { ...person, view, ask: session.reducers };
}

/** Someone with the editor open. */
function openEditor(person: { token: string; profile: { displayName: string } }, conversationId: bigint) {
  const page = {
    graph: undefined as ConversationGraph | undefined,
    info: undefined as ConversationInfo | undefined,
    shut: false,
    cursors: {} as Record<string, RemoteCursor[]>,
    errors: [] as string[],
  };
  const setNodes = (change: (nodes: ConversationGraph["nodes"]) => ConversationGraph["nodes"]) => {
    page.graph = { ...page.graph!, nodes: change(page.graph!.nodes) };
  };
  const session = openConversation({ ...server, ...person, conversationId }, {
    opened: (graph, info) => Object.assign(page, { graph, info, shut: false }),
    changed: (info) => (page.info = info),
    shut: () => Object.assign(page, { graph: undefined, info: undefined, shut: true }),
    passageDeleted: (id) => setNodes((nodes) => nodes.filter((node) => node.id !== id)),
    passageRestored: (passage) => setNodes((nodes) => [...nodes, passage]),
    text: (id, text) => setNodes((nodes) => nodes.map((node) => (node.id === id ? { ...node, text } : node))),
    cursors: (cursors) => (page.cursors = cursors),
    error: (message) => page.errors.push(message),
  });
  closers.push(session.close);
  const text = () => page.graph?.nodes[0]?.text;
  return { page, text, ...session };
}

test("two people write together until one of them loses access", async () => {
  // Ola makes a Game, which comes with a Team, and writes a Conversation in it.
  const ola = await signIn("Ola");
  await ola.ask.createGame({ name: "Harbor Lights" });
  await waitFor(() => expect(ola.view.data.teams).toHaveLength(1));
  const { teamId } = ola.view.data.teams[0];
  await ola.ask.createConversation({ teamId, name: "Dockside" });
  await waitFor(() => expect(ola.view.data.conversations).toHaveLength(1));
  const { conversationId } = ola.view.data.conversations[0];

  // Ana can't open it until she joins the Team, and then it opens by itself.
  const ana = await signIn("Ana");
  const anasEditor = openEditor(ana, conversationId);
  await waitFor(() => expect(anasEditor.page.shut).toBe(true));
  const join = async () => {
    await ola.ask.createTeamInvite({ teamId, access: { tag: "Write" }, recipientLabel: undefined });
    const invite = await waitFor(() => {
      const pending = ola.view.data.invites.find((each) => each.status.tag === "Pending");
      expect(pending).toBeDefined();
      return pending!;
    });
    await ana.ask.acceptTeamInvite({ token: invite.token });
  };
  await join();
  await waitFor(() => expect(anasEditor.page.info?.access.tag).toBe("Write"));

  // What one types, the other sees, also when they type at once.
  const olasEditor = openEditor(ola, conversationId);
  await waitFor(() => expect(olasEditor.page.graph?.nodes).toHaveLength(1));
  const passageId = olasEditor.page.graph!.nodes[0].id;
  olasEditor.setText(passageId, "The harbor sleeps.");
  await waitFor(() => expect(anasEditor.text()).toBe("The harbor sleeps."));
  olasEditor.setText(passageId, "Tonight, the harbor sleeps.".replace("the", "The"));
  anasEditor.setText(passageId, "The harbor sleeps. 🌊");
  await waitFor(() => {
    expect(olasEditor.text()).toBe("Tonight, The harbor sleeps. 🌊");
    expect(anasEditor.text()).toBe(olasEditor.text());
  });

  // Cursors carry the name their owner signed in with, and never show you your own.
  olasEditor.setCursor(passageId, 2, 6);
  await waitFor(() => expect(anasEditor.page.cursors[passageId]).toMatchObject([{ label: "Ola", anchor: 2, head: 6 }]));
  expect(olasEditor.page.cursors).toEqual({});

  // Deleting and restoring show up live, and the text comes back whole.
  anasEditor.deletePassage(passageId);
  await waitFor(() => expect(olasEditor.page.graph!.nodes).toHaveLength(0));
  olasEditor.restorePassage(passageId);
  await waitFor(() => expect(anasEditor.text()).toBe("Tonight, The harbor sleeps. 🌊"));

  // As a Reader, Ana follows along but can't change anything, even by asking the server directly.
  const anasUserId = ola.view.data.members.find((member) => member.label === "Ana")!.userId;
  await ola.ask.setTeamMemberRole({ teamId, memberUserId: anasUserId, role: { tag: "Reader" } });
  await waitFor(() => expect(anasEditor.page.info?.access.tag).toBe("Read"));
  anasEditor.setText(passageId, "Mine now");
  anasEditor.setCursor(passageId, 0, 0);
  await expect(ana.ask.deletePassage({ passageId: BigInt(passageId) })).rejects.toThrow("not change it");
  await expect(ana.ask.appendPassageTextUpdate({ passageId: BigInt(passageId), update: new Uint8Array([0]) }))
    .rejects.toThrow("not change it");
  olasEditor.setText(passageId, "Morning.");
  await waitFor(() => expect(anasEditor.text()).toBe("Morning."));
  expect(olasEditor.page.cursors).toEqual({});

  // Taken off the Team, the Conversation closes in front of her and nothing more arrives.
  await ola.ask.removeTeamMember({ teamId, memberUserId: anasUserId });
  await waitFor(() => expect(anasEditor.page.shut).toBe(true));
  olasEditor.setText(passageId, "A secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A secret."));
  await expect(ana.ask.deletePassage({ passageId: BigInt(passageId) })).rejects.toThrow("doesn't exist or you don't have access");
  expect(anasEditor.page.graph).toBeUndefined();

  // Let back in, she sees everything written while she was away.
  await join();
  await waitFor(() => expect(anasEditor.text()).toBe("A secret."));
  anasEditor.setText(passageId, "A shared secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A shared secret."));

  expect(olasEditor.page.errors).toEqual([]);
  expect(anasEditor.page.errors).toEqual([]);
});

test("the tables themselves can't be read by anyone", async () => {
  const outcome = (token: string | undefined, query: string) =>
    new Promise<string>((resolve, reject) => {
      const connection = DbConnection.builder()
        .withUri(server.uri)
        .withDatabaseName(server.database)
        .withToken(token)
        .onConnect((conn) => {
          conn
            .subscriptionBuilder()
            .onApplied(() => resolve(`${[...conn.db.conversationPassages.iter()].length} rows`))
            .onError(() => resolve("refused"))
            .subscribe(query);
        })
        .onConnectError((_ctx, error) => reject(error))
        .build();
      closers.push(() => connection.disconnect());
    });

  for (const token of [undefined, tokenFor("stranger")]) {
    const tables = ["conversation", "conversation_share", "passage", "passage_option", "passage_text_update",
      "passage_cursor_presence", "team", "team_member", "team_invite", "game", "user", "user_identity"];
    const outcomes = await Promise.all(tables.map((table) => outcome(token, `SELECT * FROM ${table}`)));
    expect(Object.fromEntries(tables.map((table, i) => [table, outcomes[i]])))
      .toEqual(Object.fromEntries(tables.map((table) => [table, "refused"])));
    expect(await outcome(token, "SELECT * FROM conversation_passages(1)")).toBe("0 rows");
  }
});
