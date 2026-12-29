import { sign } from "node:crypto";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { deflateSync, crc32 } from "node:zlib";
import { afterAll, expect, inject, test, vi } from "vitest";
import { openConversation, type ConversationState, type Presence } from "../src/backend/conversation";
import { connectWorkspace, EMPTY_WORKSPACE, type Workspace } from "../src/backend/workspace";
import { newStoredId, type PassageNode } from "../src/domain/schema";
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
function openEditor(person: { token: string; profile: { displayName: string } }, conversationId: bigint, uri = server.uri) {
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
  const passages = () => open().graph.nodes;
  const setPassage = (id: string, change: Partial<PassageNode>) =>
    session.change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.id === id ? { ...node, ...change } : node)) }));
  return {
    ...session,
    page,
    open,
    passages,
    access: () => open().info.access.tag,
    text: () => passages()[0]?.text,
    setPassage,
    setText: (id: string, text: string) => setPassage(id, { text }),
  };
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
  await waitFor(() => expect(anasEditor.page.state.phase).toBe("shut"));
  await joinTeam(ola, teamId, ana);
  await waitFor(() => expect(anasEditor.access()).toBe("Write"));

  // What one types, the other sees, also when they type at once.
  const olasEditor = openEditor(ola, conversationId);
  await waitFor(() => expect(olasEditor.passages()).toHaveLength(1));
  const passageId = olasEditor.passages()[0].id;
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

  // Everything about a new Passage and its Response Options reaches the other person.
  const [pier, wait] = [newStoredId(), newStoredId()];
  olasEditor.change((scene) => ({
    ...scene,
    title: "Pier",
    nodes: [
      ...scene.nodes.map((node) => ({
        ...node, options: [{ id: wait, text: "Wait.", targetId: pier, toneTag: "Calm", hideWhenUnmet: true, mutations: [], signals: [] }],
      })),
      { id: pier, title: "At the pier", voiceId: null, text: "Fog.", skillCheck: "Empathy", position: { x: 9, y: -9 }, options: [] },
    ],
  }));
  expect(olasEditor.passages()).toHaveLength(1); // Told on the next tick.
  await waitFor(() => {
    expect(anasEditor.passages().map((passage) => passage.id)).toEqual([passageId, pier]);
    expect(anasEditor.open().graph).toMatchObject({ title: "Pier" });
    expect(anasEditor.passages()).toEqual(olasEditor.passages());
    expect(olasEditor.open().saving).toBe("saved");
  });
  expect(anasEditor.passages()[0].options[0]).toMatchObject({ text: "Wait.", targetId: pier, toneTag: "Calm", hideWhenUnmet: true });
  expect(ola.view.data.conversations[0].name).toBe("Pier");

  // They type in the same Response Option at once.
  const setOption = (editor: typeof olasEditor, text: string) =>
    editor.setPassage(passageId, { options: editor.passages()[0].options.map((option) => ({ ...option, text })) });
  setOption(olasEditor, "Wait here.");
  setOption(anasEditor, "Please, Wait.");
  await waitFor(() => {
    expect(olasEditor.passages()[0].options[0].text).toBe("Please, Wait here.");
    expect(anasEditor.passages()[0].options[0].text).toBe("Please, Wait here.");
  });

  // Undoing leaves what the other did alone, and says so.
  anasEditor.setPassage(pier, { title: "On the pier" });
  await waitFor(() => expect(olasEditor.passages()[1].title).toBe("On the pier"));
  olasEditor.undo();
  await waitFor(() => expect(anasEditor.passages()[0].options[0].text).toBe("Please, Wait."));

  // Deleting and restoring show up live, with who did it, and everything comes back whole.
  anasEditor.change((scene) => ({ ...scene, nodes: scene.nodes.filter((node) => node.id !== pier) }));
  await waitFor(() =>
    expect(olasEditor.open().graph.deletedPassages).toEqual([{ id: pier, title: "On the pier", deletedBy: "Ana" }]));
  olasEditor.restorePassage(pier);
  await waitFor(() => expect(anasEditor.passages()[1]).toMatchObject({ text: "Fog.", skillCheck: "Empathy" }));

  // As a Reader, Ana follows along but can't change anything, even by asking the server directly.
  const anasUserId = ola.view.data.members.find((member) => member.label === "Ana")!.userId;
  await ola.ask.setTeamMemberRole({ teamId, memberUserId: anasUserId, role: { tag: "Reader" } });
  await waitFor(() => expect(anasEditor.access()).toBe("Read"));
  anasEditor.setText(passageId, "Mine now");
  anasEditor.setPlace({ subject: "passage", id: passageId, field: "text", anchor: 0, head: 0 });
  const rename = { conversationId, edits: [{ tag: "Rename" as const, value: "Mine" }] };
  await expect(ana.ask.editConversation(rename)).rejects.toThrow("not change it");
  olasEditor.setText(passageId, "Morning.");
  await waitFor(() => expect(anasEditor.text()).toBe("Morning."));
  expect(olasEditor.page.presence).toEqual([]);

  // Taken off the Team, the Conversation closes in front of her and nothing more arrives.
  await ola.ask.removeTeamMember({ teamId, memberUserId: anasUserId });
  await waitFor(() => expect(anasEditor.page.state.phase).toBe("shut"));
  olasEditor.setText(passageId, "A secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A secret."));
  await expect(ana.ask.editConversation(rename)).rejects.toThrow("doesn't exist or you don't have access");
  expect(anasEditor.page.state).toEqual({ phase: "shut" });

  // Let back in, she sees everything written while she was away.
  await joinTeam(ola, teamId, ana);
  await waitFor(() => expect(anasEditor.text()).toBe("A secret."));
  anasEditor.setText(passageId, "A shared secret.");
  await waitFor(() => expect(olasEditor.text()).toBe("A shared secret."));

  for (const { page } of [olasEditor, anasEditor]) expect(page).toMatchObject({ notes: [], problem: "" });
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
  await waitFor(() => [bos, cys].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  const cysVoice = () => cys.open().graph.voices[0];
  const cysVariable = () => cys.open().graph.stateVariables[0];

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

  // Voices can share a name, but not what game code calls them.
  const second = (await bos.createVoice({ name: "Captain", color: "#e6bb62" }))!;
  const identifiers = () => cys.open().graph.voices.map((voice) => voice.identifier);
  expect(cysVoice().identifier).toBe("captain");
  await waitFor(() => expect(identifiers()).toEqual(["captain", "captain2"]));
  await expect(cys.updateVoice(second, { identifier: "Captain" })).rejects.toThrow("already uses the identifier");
  await cys.updateVoice(second, { identifier: "first_mate" });
  await waitFor(() => expect(identifiers()).toEqual(["captain", "first_mate"]));
  await bos.deleteVoice(second);

  // The Conversation's own is shared live too.
  expect(cys.open().graph.identifier).toBe("dockside");
  await expect(cys.setIdentifier("the docks")).rejects.toThrow("letters, digits and underscores");
  await cys.setIdentifier("the_docks");
  await waitFor(() => expect(bos.open().graph.identifier).toBe("the_docks"));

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

  for (const { page } of [bos, cys]) expect(page).toMatchObject({ notes: [], problem: "" });
});

/** Passes everything on to the server, until told to cut the line. */
async function startLine() {
  const target = new URL(server.uri);
  const sockets = new Set<Socket>();
  let cut = false;
  const proxy = createServer((near) => {
    if (cut) return void near.destroy();
    const far = connect(Number(target.port), target.hostname);
    for (const [from, to] of [[near, far], [far, near]]) {
      sockets.add(from);
      from.pipe(to);
      from.on("error", () => {});
      from.on("close", () => to.destroy());
    }
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  closers.push(() => proxy.close());
  return {
    uri: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    cut: () => {
      cut = true;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    mend: () => { cut = false; },
  };
}

test("work goes on through a broken connection", async () => {
  const [di, ed] = await Promise.all([signIn("Di"), signIn("Ed")]);
  const { teamId, conversationId } = await startGame(di);
  await joinTeam(di, teamId, ed);
  const line = await startLine();
  const [dis, eds] = [openEditor(di, conversationId, line.uri), openEditor(ed, conversationId)];
  await waitFor(() => [dis, eds].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  const passageId = dis.passages()[0].id;
  dis.setPlace({ subject: "passage", id: passageId, field: "title" });
  await waitFor(() => expect(eds.page.presence).toHaveLength(1));

  // Cut right after sending, so that Di can't know whether it arrived.
  const added = newStoredId();
  dis.change((scene) => ({
    ...scene, nodes: [...scene.nodes, { id: added, title: "New", voiceId: null, text: "Fog", position: { x: 0, y: 0 }, options: [] }],
  }));
  line.cut();
  await waitFor(() => expect(dis.open()).toMatchObject({ saving: "reconnecting", canEdit: true }));
  dis.setText(passageId, "Typed while away. ");
  eds.setText(passageId, "Meanwhile.");
  eds.setPassage(passageId, { title: "Ed's" });
  await waitFor(() => expect(eds.open().saving).toBe("saved"));
  await waitFor(() => expect(eds.page.presence).toEqual([]));

  line.mend();
  await waitFor(() => {
    expect(dis.open().saving).toBe("saved");
    expect(eds.passages()).toEqual(dis.passages());
    expect(eds.passages()[0].title).toBe("Ed's");
    expect(eds.passages()[0].text).toContain("Typed while away.");
    expect(eds.passages()[0].text).toContain("Meanwhile.");
    expect(eds.passages()[1]).toMatchObject({ id: added, title: "New", text: "Fog" });
  });
  await waitFor(() => expect(eds.page.presence).toMatchObject([{ label: "Di", field: "title" }]));

  // Closing the editor right after typing still saves it.
  dis.setText(passageId, "Last words.");
  dis.close();
  await waitFor(() => expect(eds.text()).toBe("Last words."));
  await waitFor(() => expect(eds.page.presence).toEqual([]));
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
