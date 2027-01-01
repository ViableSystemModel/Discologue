import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { expect, test } from "vitest";
import { newStoredId, type ResponseOption, type Check } from "../src/domain/schema";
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
  await waitFor(() => expect(olasEditor.passages()).toHaveLength(1));
  const passageId = olasEditor.passages()[0].id;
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
      { id: pier, title: "At the pier", voiceId: null, text: "Fog.", position: { x: 9, y: -9 }, options: [] },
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
  await waitFor(() => expect(anasEditor.passages()[1]).toMatchObject({ text: "Fog." }));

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

test("Openings and Alternates are written together", async () => {
  const [una, leo] = await Promise.all([signIn("Nell"), signIn("Leo")]);
  const { teamId, conversationId } = await startGame(una);
  await joinTeam(una, teamId, leo);
  const [unas, leos] = [openEditor(una, conversationId), openEditor(leo, conversationId)];
  await waitFor(() => [unas, leos].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  await unas.createStateVariable({ name: "met", type: "boolean", scope: "global", defaultValue: false });
  await waitFor(() => expect(leos.open().graph.stateVariables).toHaveLength(1));

  const passageId = unas.passages()[0].id;
  const condition = { kind: "compare" as const, variableId: unas.open().graph.stateVariables[0].id, op: "eq" as const, value: true };
  const alternates = [{ id: newStoredId(), text: "You again.", condition }, { id: newStoredId(), text: "Hm." }];
  const openings = [{ id: "a", condition, targetId: passageId }, { id: "b", targetId: null }];
  unas.change((scene) => ({
    ...scene, openings, startPosition: { x: -7, y: 7 }, nodes: scene.nodes.map((node) => ({ ...node, text: "Hello.", alternates })),
  }));
  await waitFor(() => {
    expect(leos.open().graph).toMatchObject({ openings, startPosition: { x: -7, y: 7 } });
    expect(leos.passages()[0]).toMatchObject({ text: "Hello.", alternates });
  });

  // They type in the same Alternate at once.
  const setText = (editor: typeof unas, text: string) => editor.setPassage(passageId, {
    alternates: editor.passages()[0].alternates!.map((each, at) => (at === 0 ? { ...each, text } : each)),
  });
  setText(unas, "Oh. You again.");
  setText(leos, "You again. Come in.");
  const texts = (editor: typeof unas) => editor.passages()[0].alternates?.map(({ text }) => text);
  await waitFor(() => [unas, leos].forEach((editor) => expect(texts(editor)).toEqual(["Oh. You again. Come in.", "Hm."])));

  // Another order, one less, and back again.
  leos.change((scene) => ({
    ...scene, openings: [openings[1], openings[0]],
    nodes: scene.nodes.map((node) => ({ ...node, alternates: node.alternates!.slice(1) })),
  }));
  await waitFor(() => {
    expect(texts(unas)).toEqual(["Hm."]);
    expect(unas.open().graph.openings?.map(({ id }) => id)).toEqual(["b", "a"]);
  });
  await waitFor(() => expect(leos.open().saving).toBe("saved"));
  leos.undo();
  await waitFor(() => {
    expect(texts(unas)).toEqual(["Oh. You again. Come in.", "Hm."]);
    expect(unas.open().graph.openings).toEqual(openings);
  });

  // Others see who is at the start.
  unas.setPlace({ subject: "conversation", id: String(conversationId), field: "a/condition" });
  await waitFor(() => expect(leos.page.presence).toMatchObject([{ subject: "conversation", label: "Nell", field: "a/condition" }]));
  for (const { page } of [unas, leos]) expect(page).toMatchObject({ notes: [], problem: "" });
});

test("Checks are written together, and never two on one Response Option", async () => {
  const [ida, max] = await Promise.all([signIn("Ida"), signIn("Max")]);
  const { teamId, conversationId } = await startGame(ida);
  await joinTeam(ida, teamId, max);
  const [idas, maxs] = [openEditor(ida, conversationId), openEditor(max, conversationId)];
  await waitFor(() => [idas, maxs].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  const voiceId = (await idas.createVoice({ name: "Persuasion", color: "#e6bb62" }))!;
  await waitFor(() => expect(maxs.open().graph.voices).toHaveLength(1));

  const passageId = idas.passages()[0].id;
  const nothing = { mutations: [], signals: [] };
  const check = (change: Partial<Check> = {}): Check =>
    ({ id: newStoredId(), name: "sway", voiceId: null, difficulty: 10, success: nothing, failure: nothing, failureTargetId: null, ...change });
  const option = (change: Partial<ResponseOption> = {}): ResponseOption =>
    ({ id: newStoredId(), text: "Go", targetId: null, ...nothing, ...change });
  const checksOf = (editor: typeof idas) => editor.passages()[0].options.map((each) => each.check);
  const setCheck = (editor: typeof idas, at: number, change: Partial<ResponseOption>) =>
    editor.setPassage(passageId, { options: editor.passages()[0].options.map((each, i) => (i === at ? { ...each, ...change } : each)) });
  const settled = () => waitFor(() => {
    for (const editor of [idas, maxs]) expect(editor.open().saving).toBe("saved");
    expect(checksOf(maxs)).toEqual(checksOf(idas));
  });

  // Everything about one reaches the other person.
  const whole = check({
    voiceId, difficulty: 12.5, failureTargetId: passageId,
    failure: { mutations: [], signals: [{ id: "s", name: "laugh", fields: [{ name: "loud", value: true }] }] },
  });
  idas.setPassage(passageId, { options: [option({ check: whole }), option()] });
  await waitFor(() => expect(checksOf(maxs)).toEqual([whole, undefined]));

  // Each step can be undone, also when the other person did something else meanwhile.
  setCheck(idas, 0, { check: { ...whole, difficulty: 3 } });
  await settled();
  setCheck(maxs, 0, { check: { ...checksOf(maxs)[0]!, failureTargetId: null } });
  await waitFor(() => expect(checksOf(idas)[0]).toMatchObject({ difficulty: 3, failureTargetId: null }));
  idas.undo();
  await waitFor(() => expect(checksOf(maxs)[0]).toMatchObject({ difficulty: 12.5, failureTargetId: null }));

  // Both add one with the same name to the same Response Option at once.
  setCheck(idas, 1, { check: check({ name: "Sway" }) });
  setCheck(maxs, 1, { check: check({ name: "Sway" }) });
  await waitFor(() => expect(checksOf(idas)[1]).toBeDefined());
  await settled();
  expect(checksOf(idas).map((each) => each?.name)).toEqual(["sway", "Sway2"]);

  // Whose arrived first is told, and gets it back when the other person undoes theirs.
  const [first, second] = idas.page.notes.length > 0 ? [idas, maxs] : [maxs, idas];
  expect(second.page.notes).toEqual([]);
  expect(first.page.notes).toEqual([expect.stringMatching(/^(Ida|Max) added a Check to “Go” at the same time, which replaced yours/)]);
  const { id } = checksOf(first)[1]!;
  second.undo();
  await waitFor(() => expect(checksOf(first)[1]).toBeDefined());
  await settled();
  expect(checksOf(first)[1]).toMatchObject({ name: "Sway2", difficulty: 10 });
  expect(checksOf(first)[1]!.id).not.toBe(id);
  first.undo();
  await waitFor(() => expect(checksOf(second)[1]).toBeUndefined());

  // The server numbers one of these names, which stays that person's own.
  setCheck(idas, 1, { check: check({ name: "other" }) });
  await settled();
  setCheck(idas, 1, { check: { ...checksOf(idas)[1]!, name: "same" } });
  setCheck(maxs, 0, { check: { ...checksOf(maxs)[0]!, name: "same" } });
  await waitFor(() => expect(checksOf(idas).map((each) => each!.name).sort()).toEqual(["same", "same2"]));
  await settled();
  idas.undo();
  maxs.undo();
  await waitFor(() => expect(checksOf(idas).map((each) => each!.name)).toEqual(["sway", "other"]));
  await settled();
  expect(second.page.notes).toEqual([]);
  expect(first.page).toMatchObject({ notes: { length: 1 }, problem: "" });
});

test("Passive Checks are written together, on Response Options and on Passages", async () => {
  const [una, val] = await Promise.all([signIn("Una"), signIn("Val")]);
  const { teamId, conversationId } = await startGame(una);
  await joinTeam(una, teamId, val);
  const [unas, vals] = [openEditor(una, conversationId), openEditor(val, conversationId)];
  await waitFor(() => [unas, vals].forEach(({ page }) => expect(page.state.phase).toBe("open")));
  const voiceId = (await unas.createVoice({ name: "Observation", color: "#e6bb62" }))!;
  await waitFor(() => expect(vals.open().graph.voices).toHaveLength(1));

  const passageId = unas.passages()[0].id;
  const nothing = { mutations: [], signals: [] };
  const check = (name: string, change: Partial<Check> = {}): Check =>
    ({ id: newStoredId(), name, passive: true, voiceId: null, difficulty: 10, success: nothing, failure: nothing, ...change });
  const own = (editor: typeof unas) => editor.passages()[0].check;
  const ofOption = (editor: typeof unas) => editor.passages()[0].options[0].check;
  const settled = () => waitFor(() => {
    for (const editor of [unas, vals]) expect(editor.open().saving).toBe("saved");
    expect(vals.passages()).toEqual(unas.passages());
  });

  // Nobody has chosen yet where failure leads, which isn't the same as ending the Conversation.
  unas.setPassage(passageId, { check: check("notice", { voiceId }) });
  await waitFor(() => expect(own(vals)).toMatchObject({ name: "notice", passive: true, voiceId }));
  expect(own(vals)!.failureTargetId).toBeUndefined();
  await settled();
  vals.setPassage(passageId, { check: { ...own(vals)!, failureTargetId: null } });
  await waitFor(() => expect(own(unas)!.failureTargetId).toBeNull());
  unas.setPassage(passageId, { check: { ...own(unas)!, failureTargetId: passageId } });
  await waitFor(() => expect(own(vals)!.failureTargetId).toBe(passageId));
  await settled();
  unas.undo();
  await waitFor(() => expect(own(vals)!.failureTargetId).toBeNull());
  await settled();
  vals.undo();
  await waitFor(() => expect(own(unas)!.failureTargetId).toBeUndefined());
  await settled();

  // Making an Active one Passive keeps the rest, also when the other person changes that meanwhile.
  const active = check("sway", { passive: undefined, voiceId, failureTargetId: passageId });
  unas.setPassage(passageId, { options: [{ id: newStoredId(), text: "Go", targetId: null, ...nothing, check: active }] });
  await waitFor(() => expect(vals.passages()[0].options).toHaveLength(1));
  expect(ofOption(vals)!.passive).toBeFalsy();
  await settled();
  const change = (editor: typeof unas, to: Partial<Check>) =>
    editor.setPassage(passageId, { options: [{ ...editor.passages()[0].options[0], check: { ...ofOption(editor)!, ...to } }] });
  change(unas, { passive: true });
  change(vals, { difficulty: 4 });
  await waitFor(() => expect(ofOption(vals)).toMatchObject({ passive: true, difficulty: 4, failureTargetId: passageId }));
  await settled();
  unas.undo();
  await waitFor(() => expect(ofOption(vals)!.passive).toBeFalsy());
  expect(ofOption(vals)).toMatchObject({ difficulty: 4, failureTargetId: passageId });

  // Both give the Passage one of its own at once.
  unas.setPassage(passageId, { check: undefined });
  await waitFor(() => expect(own(vals)).toBeUndefined());
  await settled();
  unas.setPassage(passageId, { check: check("hear") });
  vals.setPassage(passageId, { check: check("smell") });
  await waitFor(() => expect(unas.page.notes.length + vals.page.notes.length).toBe(1));
  await settled();
  const [first, second] = unas.page.notes.length > 0 ? [unas, vals] : [vals, unas];
  const [its, others] = first === unas ? ["hear", "smell"] : ["smell", "hear"];
  expect(own(first)!.name).toBe(others);
  second.undo();
  await waitFor(() => expect(own(second)?.name).toBe(its));
  for (const { page } of [unas, vals]) expect(page.problem).toBe("");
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
  const passageId = dis.passages()[0].id;
  dis.setPlace({ subject: "passage", id: passageId, field: "title" });
  await waitFor(() => expect(eds.page.presence).toHaveLength(1));

  // Cut right after sending, so that Di can't know whether it arrived.
  const added = newStoredId();
  dis.change((scene) => ({
    ...scene, nodes: [...scene.nodes, { id: added, title: "New", voiceId: null, text: "Fog", position: { x: 0, y: 0 }, options: [] }],
  }));
  line.cut();
  await waitFor(() => expect(dis.open()).toMatchObject({ saving: "reconnecting", canEdit: true, unsaved: true }));
  expect(await dis.settle()).toBe("unsaved");
  dis.setText(passageId, "Typed while away. ");
  eds.setText(passageId, "Meanwhile.");
  eds.setPassage(passageId, { title: "Ed's" });
  await waitFor(() => expect(eds.open().saving).toBe("saved"));
  await waitFor(() => expect(eds.page.presence).toEqual([]));

  line.mend();
  await waitFor(() => {
    expect(dis.open()).toMatchObject({ saving: "saved", unsaved: false });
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
    const tables = ["conversation", "conversation_share", "passage", "passage_option", "check", "passage_text_update",
      "presence", "voice", "state_variable", "team", "team_member", "team_invite", "game", "user", "user_identity"];
    const outcomes = await Promise.all(tables.map((table) => outcome(token, `SELECT * FROM ${table}`)));
    expect(Object.fromEntries(tables.map((table, i) => [table, outcomes[i]])))
      .toEqual(Object.fromEntries(tables.map((table) => [table, "refused"])));
    expect(await outcome(token, "SELECT * FROM conversation_passages(1)")).toBe("0 rows");
  }
});

test("Conditions and State Mutations about Checks are written together, also when one is deleted meanwhile", async () => {
  const [nia, lou] = await Promise.all([signIn("Nia"), signIn("Lou")]);
  const { teamId, conversationId } = await startGame(nia);
  await joinTeam(nia, teamId, lou);
  const [nias, lous] = [openEditor(nia, conversationId), openEditor(lou, conversationId)];
  await waitFor(() => [nias, lous].forEach(({ page }) => expect(page.state.phase).toBe("open")));

  const [passageId, sway, notice] = [nias.passages()[0].id, newStoredId(), newStoredId()];
  const nothing = { mutations: [], signals: [] };
  const option = (text: string, change: Partial<ResponseOption> = {}): ResponseOption =>
    ({ id: newStoredId(), text, targetId: null, ...nothing, ...change });
  const settled = () => waitFor(() => {
    for (const editor of [nias, lous]) expect(editor.open().saving).toBe("saved");
    expect(lous.passages()).toEqual(nias.passages());
  });
  const change = (editor: typeof nias, at: number, to: Partial<ResponseOption>) =>
    editor.setPassage(passageId, { options: editor.passages()[0].options.map((each, i) => (i === at ? { ...each, ...to } : each)) });

  // All at once, and before the Checks that they're about.
  nias.setPassage(passageId, { options: [
    option("Ask", { mutations: [{ id: "a", op: "lock", checkId: sway }], condition: { kind: "check", checkId: notice, result: "succeeded" } }),
    option("Sway", { check: { id: sway, name: "sway", onceOnly: true, voiceId: null, difficulty: 10, failureTargetId: null, success: nothing,
      failure: { mutations: [{ id: "b", op: "unlock", checkId: sway }], signals: [] } } }),
    option("Notice", { check: { id: notice, name: "notice", passive: true, voiceId: null, difficulty: 10, success: nothing, failure: nothing } }),
  ] });
  await waitFor(() => expect(lous.passages()[0].options).toHaveLength(3));
  await settled();
  expect(lous.passages()[0].options).toMatchObject([
    { mutations: [{ op: "lock", checkId: sway }], condition: { kind: "check", checkId: notice, result: "succeeded" } },
    { check: { id: sway, onceOnly: true, failure: { mutations: [{ op: "unlock", checkId: sway }] } } },
    { check: { id: notice, name: "notice" } },
  ]);

  // One deletes a Check while the other begins to use it.
  change(nias, 2, { check: undefined });
  change(lous, 1, { condition: { kind: "check", checkId: notice, result: "failed" } });
  await waitFor(() => expect(lous.passages()[0].options[2].check).toBeUndefined());
  await settled();
  expect(nias.passages()[0].options[1].condition).toEqual({ kind: "check", checkId: notice, result: "failed" });
  for (const editor of [nias, lous]) expect(editor.open().graph.deletedChecks).toMatchObject([{ id: notice, name: "notice" }]);

  // It's the same one when it comes back.
  nias.undo();
  await waitFor(() => expect(lous.passages()[0].options[2].check).toMatchObject({ id: notice, name: "notice" }));
  await settled();
  expect(lous.open().graph.deletedChecks).toEqual([]);
  change(lous, 1, { check: { ...lous.passages()[0].options[1].check!, onceOnly: undefined } });
  await waitFor(() => expect(nias.passages()[0].options[1].check!.onceOnly).toBeFalsy());
  await settled();
  for (const { page } of [nias, lous]) expect(page).toMatchObject({ notes: [], problem: "" });
});

test("only what the server refuses is lost when two people get in each other's way", async () => {
  const mia = await signIn("Mia");
  const { teamId, conversationId } = await startGame(mia);
  const ned = await signIn("Ned");
  await joinTeam(mia, teamId, ned);
  const [mias, neds] = [openEditor(mia, conversationId), openEditor(ned, conversationId)];
  for (const editor of [mias, neds]) await waitFor(() => expect(editor.access()).toBe("Write"));
  const [first, pier] = [mias.passages()[0].id, newStoredId()];
  mias.change((scene) => ({ ...scene, nodes: [...scene.nodes, { id: pier, title: "Pier", voiceId: null, text: "", position: { x: 9, y: 9 }, options: [] }] }));
  await waitFor(() => expect(neds.passages()).toHaveLength(2));
  await waitFor(() => expect(mias.open().saving).toBe("saved"));

  // One deletes a Passage while the other makes it the Entry Point. Whoever is second can't.
  mias.setPassage(first, { title: "By Mia" });
  mias.setText(first, "Fog.");
  mias.change((scene) => ({ ...scene, nodes: scene.nodes.filter((node) => node.id !== pier) }));
  neds.setPassage(first, { position: { x: 5, y: 5 } });
  neds.setPassage(first, { options: [{ id: newStoredId(), text: "By Ned", targetId: null, mutations: [], signals: [] }] });
  neds.change((scene) => ({ ...scene, startNodeId: pier }));
  await waitFor(() => {
    expect(mias.page.notes.length + neds.page.notes.length).toBe(1);
    for (const editor of [mias, neds]) expect(editor.open().saving).toBe("saved");
    expect(mias.passages()).toEqual(neds.passages());
  });
  expect([...mias.page.notes, ...neds.page.notes][0]).toMatch(/^This couldn't be saved: .*Entry Point/);
  expect(mias.passages().find(({ id }) => id === first)).toMatchObject({
    title: "By Mia", text: "Fog.", position: { x: 5, y: 5 }, options: [{ text: "By Ned" }],
  });

  // Whoever was refused can still undo the rest.
  const [refused, other] = mias.page.notes.length > 0 ? [mias, neds] : [neds, mias];
  while (refused.open().canUndo) {
    refused.undo();
    await waitFor(() => expect(refused.open().saving).toBe("saved"));
  }
  expect(refused.page.notes).toHaveLength(1);
  await waitFor(() => expect(other.passages()).toEqual(refused.passages()));
});
