import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { expect, test } from "vitest";
import { newStoredId } from "../src/domain/schema";
import { branch, check, effect, exit, line, option, options, passage, portal, sequence, stack } from "../src/domain/testing";
import { DbConnection } from "../src/spacetime_bindings";
import { closers, joinTeam, openEditor, png, server, signIn, startGame, tokenFor, waitFor } from "./people";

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
  await waitFor(() => expect(olasEditor.nodes()).toHaveLength(1));
  const passageId = olasEditor.nodes()[0].id;
  olasEditor.setText(passageId, "The harbor sleeps.");
  await expect(olasEditor.settle()).resolves.toBe("saved");
  await waitFor(() => expect(anasEditor.text()).toBe("The harbor sleeps."));
  olasEditor.setText(passageId, "Tonight, the harbor sleeps.".replace("the", "The"));
  anasEditor.setText(passageId, "The harbor sleeps. 🌊");
  await waitFor(() => {
    expect(olasEditor.text()).toBe("Tonight, The harbor sleeps. 🌊");
    expect(anasEditor.text()).toBe(olasEditor.text());
  });

  // Cursors carry the name their owner signed in with, and never show you your own.
  olasEditor.setPlace({ subject: "node", id: passageId, field: "text", anchor: 2, head: 6 });
  await waitFor(() => expect(anasEditor.page.presence).toMatchObject([{ label: "Ola", id: passageId, anchor: 2, head: 6 }]));
  expect(olasEditor.page.presence).toEqual([]);

  // Everything about new Nodes reaches the other person.
  const [pier, asked, wait] = [newStoredId(), newStoredId(), newStoredId()];
  olasEditor.change((scene) => ({
    ...scene,
    title: "Pier",
    nodes: [
      ...scene.nodes.map((node) => ({ ...node, next: asked })),
      options(asked, option(wait, pier, { text: "Wait.", toneTag: "Calm", hideWhenUnmet: true })),
      passage(pier, null, { name: "At the pier", text: "Fog.", position: { x: 9, y: -9 } }),
    ],
  }));
  expect(olasEditor.nodes()).toHaveLength(1); // Told on the next tick.
  await waitFor(() => {
    expect(anasEditor.nodes().map((node) => node.id).sort()).toEqual([passageId, asked, pier].sort());
    expect(anasEditor.open().graph).toMatchObject({ title: "Pier" });
    expect(anasEditor.nodes()).toEqual(olasEditor.nodes());
    expect(olasEditor.open().saving).toBe("saved");
  });
  expect(anasEditor.get("passage", passageId)).toMatchObject({ next: asked });
  expect(anasEditor.get("options", asked)!.options).toMatchObject([{ text: "Wait.", next: pier, toneTag: "Calm", hideWhenUnmet: true }]);
  expect(ola.view.data.conversations[0].name).toBe("Pier");

  // They type in the same Response Option at once.
  const optionText = (editor: typeof olasEditor) => editor.get("options", asked)!.options[0].text;
  const setOption = (editor: typeof olasEditor, text: string) =>
    editor.setNode<"options">(asked, { options: editor.get("options", asked)!.options.map((option) => ({ ...option, text })) });
  setOption(olasEditor, "Wait here.");
  setOption(anasEditor, "Please, Wait.");
  await waitFor(() => {
    expect(optionText(olasEditor)).toBe("Please, Wait here.");
    expect(optionText(anasEditor)).toBe("Please, Wait here.");
  });

  // Undoing leaves what the other did alone, and says so.
  anasEditor.setNode(pier, { name: "On the pier" });
  await waitFor(() => expect(olasEditor.get("passage", pier)!.name).toBe("On the pier"));
  olasEditor.undo();
  await waitFor(() => expect(optionText(anasEditor)).toBe("Please, Wait."));

  // Deleting and restoring show up live, with who did it, and everything comes back whole.
  const leadsTo = () => olasEditor.get("options", asked)!.options[0].next;
  anasEditor.remove(pier);
  await waitFor(() => expect(olasEditor.open().graph.deletedNodes).toMatchObject([{ node: { id: pier, name: "On the pier" }, deletedBy: "Ana" }]));
  expect(leadsTo()).toBeNull();
  olasEditor.restoreNode(pier);
  await waitFor(() => expect(anasEditor.get("passage", pier)).toMatchObject({ text: "Fog." }));
  expect(leadsTo()).toBe(pier);

  // As a Reader, Ana follows along but can't change anything, even by asking the server directly.
  const anasUserId = ola.view.data.members.find((member) => member.label === "Ana")!.userId;
  await ola.ask.setTeamMemberRole({ teamId, memberUserId: anasUserId, role: { tag: "Reader" } });
  await waitFor(() => expect(anasEditor.access()).toBe("Read"));
  anasEditor.setText(passageId, "Mine now");
  anasEditor.setPlace({ subject: "node", id: passageId, field: "text", anchor: 0, head: 0 });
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

/** Two people with the same Conversation open. */
async function bothIn(...names: [string, string]) {
  const [one, other] = await Promise.all([signIn(names[0]), signIn(names[1])]);
  const { teamId, conversationId } = await startGame(one);
  await joinTeam(one, teamId, other);
  const editors = [openEditor(one, conversationId), openEditor(other, conversationId)] as const;
  await waitFor(() => editors.forEach((editor) => expect(editor.access()).toBe("Write")));
  return {
    conversationId, editors, first: editors[0].nodes()[0].id,
    settled: async () => {
      // They're told on the next tick, so they may still say that everything is saved.
      await new Promise((resolve) => setTimeout(resolve));
      await waitFor(() => {
        for (const editor of editors) expect(editor.open().saving).toBe("saved");
        const [{ start, nodes }, its] = editors.map((editor) => editor.open().graph);
        expect({ start: its.start, nodes: its.nodes }).toEqual({ start, nodes });
      });
    },
  };
}

test("Nodes of every kind are written together", async () => {
  const { conversationId, editors: [nells, leos], first, settled } = await bothIn("Nell", "Leo");
  await nells.createStateVariable({ name: "met", type: "boolean", scope: "global", defaultValue: false });
  await waitFor(() => expect(leos.open().graph.stateVariables).toHaveLength(1));
  const variableId = nells.open().graph.stateVariables[0].id;
  const condition = { kind: "compare" as const, variableId, op: "eq" as const, value: true };

  const [which, turns, change] = [newStoredId(), newStoredId(), newStoredId()];
  const [met, unfinished] = [{ id: "11", condition, next: first }, { id: "12", next: null }];
  nells.change((scene) => ({
    ...scene, start: which, startPosition: { x: -7, y: 7 },
    nodes: [
      ...scene.nodes,
      branch(which, turns, met, unfinished),
      { ...sequence(turns, first, change), turns: [{ id: "21", next: first }, { id: "22", next: change }], after: "loop" },
      {
        ...effect(change, first, { id: "m", variableId, op: "toggle", value: true }),
        signals: [{ id: "s", name: "horn", fields: [{ name: "loud", value: true }] }],
      },
    ],
  }));
  await settled();
  expect(leos.open().graph).toMatchObject({ start: which, startPosition: { x: -7, y: 7 } });
  expect(leos.nodes()).toHaveLength(4);
  expect(leos.get("branch", which)).toMatchObject({ cases: [met, unfinished], otherwise: turns });
  expect(leos.get("sequence", turns)).toMatchObject({ turns: [{ next: first }, { next: change }], after: "loop" });
  expect(leos.get("effect", change)).toMatchObject({ mutations: [{ op: "toggle", variableId }], signals: [{ name: "horn", fields: [{ name: "loud", value: true }] }], next: first });

  // One changes the order of a Branch while the other changes where one of its cases leads.
  const cases = (editor: typeof nells) => editor.get("branch", which)!.cases.map(({ id, next }) => [id, next]);
  leos.setNode<"branch">(which, { cases: [unfinished, met] });
  nells.setNode<"branch">(which, { otherwise: null, cases: [{ ...met, next: change }, unfinished] });
  await waitFor(() => expect(cases(nells)).toEqual([["12", null], ["11", change]]));
  await settled();
  leos.undo();
  await waitFor(() => expect(cases(nells)).toEqual([["11", change], ["12", null]]));
  await settled();
  nells.undo();
  await waitFor(() => expect(cases(leos)).toEqual([["11", first], ["12", null]]));
  expect(leos.get("branch", which)!.otherwise).toBe(turns);

  // Others see who is at the start.
  nells.setPlace({ subject: "conversation", id: String(conversationId), field: "start" });
  await waitFor(() => expect(leos.page.presence).toMatchObject([{ subject: "conversation", label: "Nell", field: "start" }]));
  for (const { page } of [nells, leos]) expect(page).toMatchObject({ notes: [], problem: "" });
});

test("Stacks and portals are written together", async () => {
  const { editors: [unas, vals], first, settled } = await bothIn("Una", "Val");
  const [second, third, pile, way, end] = [1, 2, 3, 4, 5].map(newStoredId);
  unas.add(passage(second, null, { text: "Two" }));
  await settled();

  // One stacks the Passages while the other types in them.
  unas.change((scene) => ({
    ...scene, start: pile, nodes: [stack(pile, null, line(first, ""), line(second, "Two"))],
  }));
  vals.setText(first, "One");
  vals.setText(second, "Two, then");
  const inStack = (editor: typeof unas) => editor.get("stack", pile)?.items.map((each) => (each.kind === "passage" ? each.text : each.kind));
  await waitFor(() => expect(inStack(vals)).toEqual(["One", "Two, then"]));
  await settled();

  // Both add something to it at once, and nothing is lost.
  const add = (editor: typeof unas, text: string) => {
    const { items } = editor.get("stack", pile)!;
    editor.setNode<"stack">(pile, { items: [...items, line(newStoredId(), text)] });
  };
  add(unas, "From Una");
  add(vals, "From Val");
  await waitFor(() => expect([...inStack(unas)!].sort()).toEqual(["From Una", "From Val", "One", "Two, then"]));
  await settled();
  unas.undo();
  await waitFor(() => expect(inStack(vals)).toEqual(["One", "Two, then", "From Val"]));
  await settled();

  // A portal, and something in the Stack moves out of it again.
  unas.change((scene) => ({
    ...scene, nodes: [
      ...scene.nodes.map((node) => (node.id === pile ? { ...node, next: way } : node)),
      portal(way, end), exit(end, third, 3), passage(third, null, { text: "Three" }),
    ],
  }));
  await settled();
  expect(vals.nodes()).toHaveLength(4);
  expect([vals.get("stack", pile)!.next, vals.get("portal", way), vals.get("exit", end)]).toMatchObject([way, { exit: end }, { color: 3, next: third }]);
  vals.change((scene) => ({
    ...scene, nodes: [
      ...scene.nodes.map((node) => (node.kind === "stack" ? { ...node, items: node.items.slice(0, 2) } : node)),
      passage(vals.get("stack", pile)!.items[2].id, third, { text: "From Val" }),
    ],
  }));
  await waitFor(() => expect(inStack(unas)).toEqual(["One", "Two, then"]));
  expect(unas.nodes()).toHaveLength(5);
  await settled();

  // What's in a Stack goes with it, and comes back with it.
  unas.remove(pile);
  await waitFor(() => expect(vals.nodes()).toHaveLength(4));
  expect(vals.open().graph.start).toBeNull();
  vals.restoreNode(pile);
  await waitFor(() => expect(inStack(unas)).toEqual(["One", "Two, then"]));
  expect(unas.open().graph.start).toBe(pile);
  for (const { page } of [unas, vals]) expect(page).toMatchObject({ notes: [], problem: "" });
});

test("Checks are written together, each with a code of its own", async () => {
  const { editors: [idas, maxs], first, settled } = await bothIn("Ida", "Max");
  const voiceId = (await idas.createVoice({ name: "Persuasion", color: "#e6bb62" }))!;
  await waitFor(() => expect(maxs.open().graph.voices).toHaveLength(1));
  const [sway, other] = [newStoredId(), newStoredId()];

  // Everything about one reaches the other person.
  const whole = check(sway, null, first, { code: "sway", voiceId, difficulty: 12.5, onceOnly: true });
  idas.add(whole);
  await waitFor(() => expect(maxs.get("check", sway)).toMatchObject({ ...whole }));

  // Each step can be undone, also when the other person did something else meanwhile.
  idas.setNode<"check">(sway, { difficulty: 3 });
  await settled();
  maxs.setNode<"check">(sway, { failure: null });
  await waitFor(() => expect(idas.get("check", sway)).toMatchObject({ difficulty: 3, failure: null }));
  idas.undo();
  await waitFor(() => expect(maxs.get("check", sway)).toMatchObject({ difficulty: 12.5, failure: null }));
  await settled();

  // The server numbers one of these, which stays that person's own.
  idas.add(check(other, null, null, { code: "other" }));
  await settled();
  const codes = () => [idas.get("check", sway)!.code, idas.get("check", other)!.code];
  idas.setNode<"check">(other, { code: "same" });
  maxs.setNode<"check">(sway, { code: "same" });
  await waitFor(() => expect(codes().sort()).toEqual(["same", "same2"]));
  await settled();
  idas.undo();
  maxs.undo();
  await waitFor(() => expect(codes()).toEqual(["sway", "other"]));
  await settled();

  // Both make one with the same code at once.
  const [idasNew, maxsNew] = [newStoredId(), newStoredId()];
  idas.add(check(idasNew, null, null, { code: "Sway" }));
  maxs.add(check(maxsNew, null, null, { code: "Sway" }));
  await waitFor(() => expect(idas.nodes()).toHaveLength(5));
  await settled();
  expect([idasNew, maxsNew].map((id) => idas.get("check", id)!.code).sort()).toEqual(["Sway2", "Sway3"]);
  for (const { page } of [idas, maxs]) expect(page).toMatchObject({ notes: [], problem: "" });
});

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

test("the pages for Games and Teams catch up after a broken connection", async () => {
  const line = await startLine();
  const [ira, jon] = await Promise.all([signIn("Ira", line.uri), signIn("Jon")]);
  const { teamId } = await startGame(ira);
  await joinTeam(ira, teamId, jon);
  const names = () => ira.view.data.conversations.map(({ name }) => name).sort();
  // Twice, as the second time starts from another connection than the first.
  for (const [name, expected] of [["Pier", ["Dockside", "Pier"]], ["Gate", ["Dockside", "Gate", "Pier"]]] as const) {
    line.cut();
    await waitFor(() => expect(ira.view.problem).toBe("The connection was lost. Reconnecting…"));
    await jon.ask.createConversation({ teamId, name });
    await expect(ira.ask.createGame({ name: "Too soon" })).rejects.toThrow("Not connected");
    line.mend();
    await waitFor(() => expect(ira.view.problem).toBe(""));
    expect(names()).toEqual(expected);
  }
  await ira.ask.createConversation({ teamId, name: "Attic" });
  await waitFor(() => expect(names()).toContain("Attic"));
});

test("work goes on through a broken connection", async () => {
  const [di, ed] = await Promise.all([signIn("Di"), signIn("Ed")]);
  const { teamId, conversationId } = await startGame(di);
  await joinTeam(di, teamId, ed);
  const line = await startLine();
  const [dis, eds] = [openEditor(di, conversationId, line.uri), openEditor(ed, conversationId)];
  await waitFor(() => [dis, eds].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  const passageId = dis.nodes()[0].id;
  dis.setPlace({ subject: "node", id: passageId, field: "name" });
  await waitFor(() => expect(eds.page.presence).toHaveLength(1));

  // Cut right after sending, so that Di can't know whether it arrived.
  const added = newStoredId();
  dis.add(passage(added, null, { name: "New", text: "Fog" }));
  line.cut();
  await waitFor(() => expect(dis.open()).toMatchObject({ saving: "reconnecting", canEdit: true, unsaved: true }));
  expect(await dis.settle()).toBe("unsaved");
  dis.setText(passageId, "Typed while away. ");
  eds.setText(passageId, "Meanwhile.");
  eds.setNode(passageId, { name: "Ed's" });
  await waitFor(() => expect(eds.open().saving).toBe("saved"));
  await waitFor(() => expect(eds.page.presence).toEqual([]));

  line.mend();
  await waitFor(() => {
    expect(dis.open()).toMatchObject({ saving: "saved", unsaved: false });
    expect(eds.nodes()).toEqual(dis.nodes());
    expect(eds.nodes()[0].name).toBe("Ed's");
    expect(eds.text()).toContain("Typed while away.");
    expect(eds.text()).toContain("Meanwhile.");
    expect(eds.nodes()[1]).toMatchObject({ id: added, name: "New", text: "Fog" });
  });
  await waitFor(() => expect(eds.page.presence).toMatchObject([{ label: "Di", field: "name" }]));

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
            .onApplied(() => resolve(`${[...conn.db.conversationNodes.iter()].length} rows`))
            .onError(() => resolve("refused"))
            .subscribe(query);
        })
        .onConnectError((_ctx, error) => reject(error))
        .build();
      closers.push(() => connection.disconnect());
    });

  for (const token of [undefined, tokenFor("stranger")]) {
    const tables = ["conversation", "conversation_share", "node", "response_option", "text_update", "node_copy",
      "presence", "voice", "state_variable", "team", "team_member", "team_invite", "game", "user", "user_identity"];
    const outcomes = await Promise.all(tables.map((table) => outcome(token, `SELECT * FROM ${table}`)));
    expect(Object.fromEntries(tables.map((table, i) => [table, outcomes[i]])))
      .toEqual(Object.fromEntries(tables.map((table) => [table, "refused"])));
    expect(await outcome(token, "SELECT * FROM conversation_nodes(1)")).toBe("0 rows");
  }
});

test("Conditions and State Mutations about Checks are written together, also when one is deleted meanwhile", async () => {
  const { editors: [nias, lous], settled } = await bothIn("Nia", "Lou");
  const [asked, sway, notice, after, choice] = [1, 2, 3, 4, 5].map(newStoredId);
  const noticed = (result: "succeeded" | "failed") => ({ kind: "check" as const, checkId: notice, result });

  // All at once, and before the Checks that they're about.
  nias.add(
    options(asked, option(choice, sway, { condition: noticed("succeeded") })),
    effect(after, asked, { id: "a", op: "lock", checkId: sway }, { id: "b", op: "unlock", checkId: notice }),
    check(sway, null, after, { code: "sway" }),
    check(notice, null, null, { code: "notice" }),
  );
  await waitFor(() => expect(lous.nodes()).toHaveLength(5));
  await settled();
  expect(lous.get("options", asked)!.options[0].condition).toEqual(noticed("succeeded"));
  expect(lous.get("effect", after)!.mutations).toMatchObject([{ op: "lock", checkId: sway }, { op: "unlock", checkId: notice }]);

  // One deletes a Check while the other begins to use it in another way.
  nias.remove(notice);
  lous.setNode<"options">(asked, { options: [option(choice, sway, { condition: noticed("failed") })] });
  await waitFor(() => expect(lous.get("check", notice)).toBeUndefined());
  await settled();
  expect(nias.get("options", asked)!.options[0].condition).toEqual(noticed("failed"));
  for (const editor of [nias, lous]) expect(editor.open().graph.deletedNodes).toMatchObject([{ node: { id: notice, code: "notice" } }]);

  // It's the same one when it comes back.
  nias.undo();
  await waitFor(() => expect(lous.get("check", notice)).toMatchObject({ code: "notice" }));
  await settled();
  expect(lous.open().graph.deletedNodes).toEqual([]);
  for (const { page } of [nias, lous]) expect(page).toMatchObject({ notes: [], problem: "" });
});

test("only what the server refuses is lost when two people get in each other's way", async () => {
  const { editors: [mias, neds], first, settled } = await bothIn("Mia", "Ned");
  const asked = newStoredId();
  mias.add(options(asked, ...Array.from({ length: 49 }, () => option(newStoredId()))));
  await waitFor(() => expect(neds.get("options", asked)?.options).toHaveLength(49));
  await settled();

  // There's only room for one more Response Option. Whoever is second can't add theirs.
  const add = (editor: typeof mias, text: string) =>
    editor.setNode<"options">(asked, { options: [...editor.get("options", asked)!.options, option(newStoredId(), null, { text })] });
  mias.setNode(first, { name: "By Mia" });
  mias.setText(first, "Fog.");
  add(mias, "By Mia");
  neds.setNode(first, { position: { x: 5, y: 5 } });
  add(neds, "By Ned");
  neds.setNode<"options">(asked, { position: { x: 9, y: 9 } });
  await waitFor(() => expect(mias.page.notes.length + neds.page.notes.length).toBe(1));
  await settled();
  expect([...mias.page.notes, ...neds.page.notes][0]).toMatch(/^This couldn't be saved: There can be up to 50 Response Options/);
  const [refused, other] = mias.page.notes.length > 0 ? [mias, neds] : [neds, mias];
  expect(mias.get("passage", first)).toMatchObject({ name: "By Mia", text: "Fog.", position: { x: 5, y: 5 } });
  expect(mias.get("options", asked)).toMatchObject({ position: { x: 9, y: 9 } });
  expect(mias.get("options", asked)!.options.at(-1)!.text).toBe(refused === mias ? "By Ned" : "By Mia");

  // Whoever was refused can still undo the rest.
  while (refused.open().canUndo) {
    refused.undo();
    await waitFor(() => expect(refused.open().saving).toBe("saved"));
  }
  expect(refused.page.notes).toHaveLength(1);
  await waitFor(() => expect(other.nodes()).toEqual(refused.nodes()));
});
