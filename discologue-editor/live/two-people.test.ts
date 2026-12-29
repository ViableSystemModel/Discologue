import { sign } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { afterAll, expect, inject, test, vi } from "vitest";
import { openConversation, type ConversationInfo, type Presence } from "../src/backend/conversation";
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
    presence: [] as Presence[],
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
    definitions: (definitions) => (page.graph = { ...page.graph!, ...definitions }),
    presence: (presence) => (page.presence = presence),
    error: (message) => page.errors.push(message),
  });
  closers.push(session.close);
  const text = () => page.graph?.nodes[0]?.text;
  return { page, text, ...session };
}

type SignedIn = Awaited<ReturnType<typeof signIn>>;

/** Makes a Game, which comes with a Team, and a Conversation in it. */
async function startGame(owner: SignedIn) {
  await owner.ask.createGame({ name: "Harbor Lights" });
  await waitFor(() => expect(owner.view.data.teams).toHaveLength(1));
  const { teamId } = owner.view.data.teams[0];
  await owner.ask.createConversation({ teamId, name: "Dockside" });
  await waitFor(() => expect(owner.view.data.conversations).toHaveLength(1));
  return { teamId, conversationId: owner.view.data.conversations[0].conversationId };
}

async function joinTeam(owner: SignedIn, teamId: bigint, joiner: SignedIn) {
  await owner.ask.createTeamInvite({ teamId, access: { tag: "Write" }, recipientLabel: undefined });
  const invite = await waitFor(() => {
    const pending = owner.view.data.invites.find((each) => each.status.tag === "Pending");
    expect(pending).toBeDefined();
    return pending!;
  });
  await joiner.ask.acceptTeamInvite({ token: invite.token });
}

test("two people write together until one of them loses access", async () => {
  const ola = await signIn("Ola");
  const { teamId, conversationId } = await startGame(ola);

  // Ana can't open it until she joins the Team, and then it opens by itself.
  const ana = await signIn("Ana");
  const anasEditor = openEditor(ana, conversationId);
  await waitFor(() => expect(anasEditor.page.shut).toBe(true));
  await joinTeam(ola, teamId, ana);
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
  olasEditor.setPlace({ subject: "passage", id: passageId, field: "text", anchor: 2, head: 6 });
  await waitFor(() => expect(anasEditor.page.presence).toMatchObject([{ label: "Ola", id: passageId, anchor: 2, head: 6 }]));
  expect(olasEditor.page.presence).toEqual([]);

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
  anasEditor.setPlace({ subject: "passage", id: passageId, field: "text", anchor: 0, head: 0 });
  await expect(ana.ask.deletePassage({ passageId: BigInt(passageId) })).rejects.toThrow("not change it");
  await expect(ana.ask.appendPassageTextUpdate({ passageId: BigInt(passageId), update: new Uint8Array([0]) }))
    .rejects.toThrow("not change it");
  olasEditor.setText(passageId, "Morning.");
  await waitFor(() => expect(anasEditor.text()).toBe("Morning."));
  expect(olasEditor.page.presence).toEqual([]);

  // Taken off the Team, the Conversation closes in front of her and nothing more arrives.
  await ola.ask.removeTeamMember({ teamId, memberUserId: anasUserId });
  await waitFor(() => expect(anasEditor.page.shut).toBe(true));
  olasEditor.setText(passageId, "A secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A secret."));
  await expect(ana.ask.deletePassage({ passageId: BigInt(passageId) })).rejects.toThrow("doesn't exist or you don't have access");
  expect(anasEditor.page.graph).toBeUndefined();

  // Let back in, she sees everything written while she was away.
  await joinTeam(ola, teamId, ana);
  await waitFor(() => expect(anasEditor.text()).toBe("A secret."));
  anasEditor.setText(passageId, "A shared secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A shared secret."));

  expect(olasEditor.page.errors).toEqual([]);
  expect(anasEditor.page.errors).toEqual([]);
});

/** A black picture. */
function png(width: number, height: number) {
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

test("Voices and State Variables are shared live, and portraits are checked", async () => {
  const [bo, cy] = await Promise.all([signIn("Bo"), signIn("Cy")]);
  const { teamId, conversationId } = await startGame(bo);
  await joinTeam(bo, teamId, cy);
  const [bos, cys] = [openEditor(bo, conversationId), openEditor(cy, conversationId)];
  await waitFor(() => [bos, cys].forEach(({ page }) => expect(page.graph).toBeDefined()));
  const cysVoice = () => cys.page.graph!.voices[0];
  const cysVariable = () => cys.page.graph!.stateVariables[0];

  // The creator learns the new Voice's id, and both can download its portrait as it was sent.
  const portrait = png(40, 60);
  const voiceId = (await bos.createVoice({ name: "Captain", color: "#e6bb62", portrait }))!;
  await waitFor(() => expect(cysVoice()).toMatchObject({ id: voiceId, name: "Captain", color: "#e6bb62" }));
  const download = async (url: string) => {
    const response = await fetch(url);
    return { type: response.headers.get("content-type"), bytes: new Uint8Array(await response.arrayBuffer()) };
  };
  const firstPortrait = cysVoice().portraitUrl!;
  expect(await download(firstPortrait)).toEqual({ type: "image/png", bytes: portrait });

  // What isn't a picture is refused, and leaves everything as it was.
  const page = new TextEncoder().encode("<script>alert(1)</script>");
  for (const bad of [page, portrait.slice(0, 60), png(300, 300)]) {
    await expect(bos.updateVoice(voiceId, { name: "Broken", portrait: bad })).rejects.toThrow();
  }
  expect(cysVoice()).toMatchObject({ name: "Captain", portraitUrl: firstPortrait });

  // Two people changing different things both keep theirs, and a replaced portrait is gone.
  await Promise.all([
    bos.updateVoice(voiceId, { name: "The Captain" }),
    cys.updateVoice(voiceId, { title: "Harbor Master", portrait: png(20, 20) }),
  ]);
  await waitFor(() => expect(cysVoice()).toMatchObject({ name: "The Captain", title: "Harbor Master" }));
  await waitFor(() => expect(cysVoice().portraitUrl).not.toBe(firstPortrait));
  expect((await fetch(firstPortrait)).ok).toBe(false);

  // Someone in a Voice's field shows up on that field for the other person.
  bos.setPlace({ subject: "voice", id: voiceId, field: "name" });
  await waitFor(() =>
    expect(cys.page.presence).toMatchObject([{ label: "Bo", subject: "voice", id: voiceId, field: "name" }]));
  bos.setPlace(undefined);
  await waitFor(() => expect(cys.page.presence).toEqual([]));

  // A State Variable can be made, renamed, deleted and restored in front of the other person.
  await bos.createStateVariable({ name: "trust", type: "number", scope: "character", voiceId, defaultValue: 2 });
  await waitFor(() => expect(cysVariable()).toMatchObject({ name: "trust", type: "number", voiceId, defaultValue: 2 }));
  const { id } = cysVariable();
  await cys.updateStateVariable(id, { name: "loyalty" });
  await bos.deleteStateVariable(id);
  await waitFor(() => expect(cysVariable()).toMatchObject({ name: "loyalty", deleted: "itself" }));
  await cys.restoreStateVariable(id);
  await waitFor(() => expect(cysVariable().deleted).toBeUndefined());

  // Deleting a Voice hides what belongs to it until it's restored.
  await bos.deleteVoice(voiceId);
  await waitFor(() => expect(cysVariable().deleted).toBe("voice"));
  await bos.restoreVoice(voiceId);
  await waitFor(() => expect(cysVariable().deleted).toBeUndefined());

  // A Reader sees changes, but can't make any.
  const memberUserId = bo.view.data.members.find((member) => member.label === "Cy")!.userId;
  await bo.ask.setTeamMemberRole({ teamId, memberUserId, role: { tag: "Reader" } });
  await expect(cys.updateVoice(voiceId, { name: "Mine" })).rejects.toThrow();
  await expect(cys.deleteStateVariable(id)).rejects.toThrow();
  await bos.updateStateVariable(id, { defaultValue: 5 });
  await waitFor(() => expect(cysVariable().defaultValue).toBe(5));

  expect(bos.page.errors).toEqual([]);
  expect(cys.page.errors).toEqual([]);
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
      "presence", "voice", "state_variable", "team", "team_member", "team_invite", "game", "user", "user_identity"];
    const outcomes = await Promise.all(tables.map((table) => outcome(token, `SELECT * FROM ${table}`)));
    expect(Object.fromEntries(tables.map((table, i) => [table, outcomes[i]])))
      .toEqual(Object.fromEntries(tables.map((table) => [table, "refused"])));
    expect(await outcome(token, "SELECT * FROM conversation_passages(1)")).toBe("0 rows");
  }
});
