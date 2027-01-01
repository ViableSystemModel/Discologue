import { expect, test } from "vitest";
import type { SharedDefinitions } from "../src/domain/releases";
import { newStoredId } from "../src/domain/schema";
import { check, effect, exit, line, option, options, portal, stack } from "../src/domain/testing";
import { DbConnection } from "../src/spacetime_bindings";
import type { ReleasedDefinitions } from "../src/spacetime_bindings/types";
import { closers, joinTeam, openEditor, png, server, signIn, type SignedIn, startGame, waitFor } from "./people";

test("everyone on the Game can read what a Team released, exactly as it was", async () => {
  const [rhea, silas, thea] = [await signIn("Rhea"), await signIn("Silas"), await signIn("Thea")];
  const { teamId, conversationId } = await startGame(rhea);
  const { gameId } = rhea.view.data.games[0];
  await rhea.ask.createTeam({ gameId, name: "Others" });
  const others = await waitFor(() => {
    const team = rhea.view.data.teams.find((each) => each.name === "Others");
    expect(team).toBeDefined();
    return team!;
  });
  await rhea.ask.joinTeam({ teamId: others.teamId });
  await joinTeam(rhea, others.teamId, silas);
  await waitFor(() => expect(silas.view.data.teams).toHaveLength(2));

  const editor = openEditor(rhea, conversationId);
  await waitFor(() => expect(editor.nodes()).toHaveLength(1));
  const mara = (await editor.createVoice({ name: "Mara", color: "#e6bb62" }))!;
  await editor.createStateVariable({ name: "trust", type: "number", scope: "character", voiceId: mara, defaultValue: 1 });
  await editor.createStateVariable({ name: "mood", type: "enum", scope: "conversation", defaultValue: "calm", enumValues: ["calm", "tense"] });
  await waitFor(() => expect(editor.open().graph.stateVariables).toHaveLength(2));
  const [trust, mood] = ["trust", "mood"].map((name) => editor.open().graph.stateVariables.find((each) => each.name === name)!.id);
  const [{ id }] = editor.nodes();
  const [asked, steady, pile, after, way, end] = [1, 2, 3, 4, 5, 6].map(newStoredId);
  editor.setNode(id, { name: "Pier", voiceId: mara, text: "Fog. 🌊", next: steady });
  editor.add(
    check(steady, asked, way, { code: "steady", voiceId: mara, difficulty: 8, secret: true }),
    options(asked, option(newStoredId(), pile, { text: "Wait.", toneTag: "Calm", condition: { kind: "compare", variableId: mood, op: "eq", value: "tense" } })),
    // As it was written, also with what's only for writing.
    stack(pile, id, { ...effect(after, null, { id: "m", variableId: trust, op: "increment", value: 1 }), signals: [{ id: "s", name: "fog", fields: [{ name: "level", value: 2 }] }] }, line(newStoredId())),
    portal(way, end), exit(end, asked, 2),
  );
  await waitFor(() => expect(editor.open()).toMatchObject({ saving: "saved", graph: { nodes: { length: 6 } } }));
  const written = editor.open().graph;
  const asReleased = {
    ...written, voices: [], stateVariables: written.stateVariables.filter(({ scope }) => scope === "conversation"),
  };

  expect(await rhea.session.previewTeamRelease(teamId)).toEqual([{ graph: asReleased, sinceLastRelease: "New" }]);
  await expect(silas.session.previewTeamRelease(teamId)).rejects.toThrow("can't make its releases");
  await expect(silas.ask.makeTeamRelease({ teamId, name: undefined, notes: undefined })).rejects.toThrow("can't make its releases");
  await rhea.ask.makeTeamRelease({ teamId, name: "Slice", notes: undefined });
  expect(await rhea.session.previewTeamRelease(teamId)).toMatchObject([{ sinceLastRelease: "Unchanged" }]);
  editor.setText(id, "Clear skies.");
  // Told on the next tick, so it may still say that everything is saved.
  await waitFor(() => expect(editor.open()).toMatchObject({ saving: "saved", graph: { nodes: expect.arrayContaining([expect.objectContaining({ text: "Clear skies." })]) } }));
  expect(await rhea.session.previewTeamRelease(teamId)).toMatchObject([{ sinceLastRelease: "Changed" }]);

  // Silas has no Access to the Conversation, and Thea isn't on the Game.
  await waitFor(() => expect(silas.view.data.releases).toMatchObject([{ number: 1, name: "Slice", madeBy: "Rhea", conversations: [{ name: "Dockside" }] }]));
  expect(silas.view.data.conversations).toEqual([]);
  const [{ conversationCopyId }] = silas.view.data.releases[0].conversations;
  for (const _ of ["once", "and again"]) {
    expect(await silas.session.readReleased([conversationCopyId])).toEqual(new Map([[conversationCopyId, asReleased]]));
  }
  expect(thea.view.data.releases).toEqual([]);
  expect(await thea.session.readReleased([conversationCopyId])).toEqual(new Map());

  // What the Game shares stays live.
  let shared: SharedDefinitions | undefined;
  const stop = silas.session.watchShared(gameId, (now) => (shared = now));
  await waitFor(() => expect(shared).toMatchObject({ voices: [{ id: mara, deleted: undefined }], stateVariables: [{ id: trust, deleted: undefined }] }));
  await editor.deleteVoice(mara);
  await waitFor(() => expect(shared).toMatchObject({ voices: [{ id: mara, deleted: true }], stateVariables: [{ id: trust, deleted: "voice" }] }));
  const madeAt = Number(silas.view.data.releases[0].madeAt.microsSinceUnixEpoch) / 1000;
  expect(shared!.changedAt.voice.get(mara)).toBeGreaterThan(madeAt);
  stop();
});

/** What a Game Release has besides Conversations, which the editor doesn't show. */
const definitionsOf = (person: SignedIn, gameReleaseId: bigint) => new Promise<ReleasedDefinitions | undefined>((resolve, reject) => {
  const connection = DbConnection.builder()
    .withUri(server.uri)
    .withDatabaseName(server.database)
    .withToken(person.token)
    .onConnectError((_, error) => reject(error))
    .onConnect((connection) => {
      connection
        .subscriptionBuilder()
        .onApplied(() => resolve([...connection.db.releasedDefinitions.iter()][0]))
        .onError((ctx) => reject(ctx.event ?? new Error("Couldn't subscribe.")))
        .subscribe(`SELECT * FROM released_definitions(${gameReleaseId})`);
    })
    .build();
  closers.push(() => connection.disconnect());
});

test("a Game Release keeps everything as it was, also portraits", async () => {
  const [wren, xeno, yara] = [await signIn("Wren"), await signIn("Xeno"), await signIn("Yara")];
  const { teamId, conversationId } = await startGame(wren);
  const { gameId } = wren.view.data.games[0];
  await joinTeam(wren, teamId, xeno);
  await waitFor(() => expect(xeno.view.data.games).toMatchObject([{ gameId, owned: false }]));

  const editor = openEditor(wren, conversationId);
  await waitFor(() => expect(editor.nodes()).toHaveLength(1));
  const portrait = png(8, 8);
  const mara = (await editor.createVoice({ name: "Mara", color: "#e6bb62", portrait }))!;
  await editor.createStateVariable({ name: "trust", type: "number", scope: "character", voiceId: mara, defaultValue: 1 });
  await waitFor(() => expect(editor.open().graph.stateVariables).toHaveLength(1));

  // Only once its owner allows it.
  const both = { gameId, name: "Demo", notes: undefined, teamReleaseIds: [], releaseNowTeamIds: [teamId] };
  await expect(xeno.ask.makeGameRelease(both)).rejects.toThrow("can't make its releases");
  const memberUserId = wren.view.data.members.find((member) => member.label === "Xeno")!.userId;
  await wren.ask.setCanReleaseGame({ gameId, memberUserId, canRelease: true });
  await waitFor(() => expect(xeno.view.data.gameReleasers).toEqual([{ gameId, userId: memberUserId, isMe: true }]));
  // That's for the Game, and not for its Teams.
  await expect(xeno.ask.makeGameRelease(both)).rejects.toThrow("can't make its releases");
  await wren.ask.makeTeamRelease({ teamId, name: undefined, notes: undefined });
  await waitFor(() => expect(xeno.view.data.releases).toHaveLength(1));
  const [{ teamReleaseId }] = xeno.view.data.releases;
  await xeno.ask.makeGameRelease({ ...both, teamReleaseIds: [teamReleaseId], releaseNowTeamIds: [] });
  await waitFor(() => expect(wren.view.data.gameReleases).toMatchObject([
    { number: 1, name: "Demo", madeBy: "Xeno", teamReleaseIds: [teamReleaseId], conversations: [{ identifier: "dockside" }] },
  ]));

  // Later changes don't reach it.
  await editor.updateVoice(mara, { name: "Captain", portrait: null });
  await waitFor(() => expect(editor.open().graph.voices).toMatchObject([{ name: "Captain", portraitUrl: undefined }]));
  await wren.ask.setConversationIdentifier({ conversationId, identifier: "harbor" });
  editor.setText(editor.nodes()[0].id, "Fog.");
  await waitFor(() => expect(editor.open()).toMatchObject({ saving: "saved", graph: { nodes: [{ text: "Fog." }] } }));
  await wren.ask.makeGameRelease({ ...both, name: undefined });
  await waitFor(() => expect(xeno.view.data.gameReleases).toHaveLength(2));
  const [first, second] = [1, 2].map((number) => xeno.view.data.gameReleases.find((release) => release.number === number)!);
  expect(xeno.view.data.releases).toHaveLength(2);
  expect([first, second].map(({ conversations }) => conversations.map((each) => each.identifier))).toEqual([["dockside"], ["harbor"]]);
  const [before, after] = [await definitionsOf(xeno, first.gameReleaseId), await definitionsOf(xeno, second.gameReleaseId)];
  expect(before).toMatchObject({ voices: [{ name: "Mara", identifier: "mara" }], stateVariables: [{ name: "trust" }] });
  expect(after).toMatchObject({ voices: [{ name: "Captain", portraitPath: undefined }] });
  const kept = await fetch(new URL(before!.voices[0].portraitPath!, server.uri.replace(/^ws/, "http")));
  expect(new Uint8Array(await kept.arrayBuffer())).toEqual(portrait);

  // Yara isn't on the Game.
  expect(yara.view.data.gameReleases).toEqual([]);
  expect(await definitionsOf(yara, first.gameReleaseId)).toBeUndefined();
});
