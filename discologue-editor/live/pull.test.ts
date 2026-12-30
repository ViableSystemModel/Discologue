import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { type ConversationGraph, newStoredId, type Outcome, type ResponseOption, type Check } from "../src/domain/schema";
import { closers, joinTeam, openEditor, png, server, signIn, startGame, waitFor } from "./people";

/** Built by `./discocli check-live`. */
const program = fileURLToPath(new URL("../../discologue-pull/target/debug/examples/pull", import.meta.url));

const pull = async (token: string, ...rest: string[]) =>
  (await promisify(execFile)(program, [server.uri, server.database, token, ...rest])).stdout.trim();

/** Only what the game needs is in the files, and nothing that means nothing. */
function asPulled({ nodes, stateVariables, voices, ...graph }: ConversationGraph) {
  const outcome = ({ mutations, signals }: Outcome) => ({
    mutations: mutations.map(({ id: _, ...mutation }) => (mutation.op === "toggle" ? { op: mutation.op, variableId: mutation.variableId } : mutation)),
    signals: signals.map(({ id: _, ...signal }) => signal),
  });
  // A game does the same when nobody chose where failure leads as when it ends the Conversation.
  const pulled = (check?: Check) =>
    check && { ...check, failureTargetId: check.failureTargetId ?? null, success: outcome(check.success), failure: outcome(check.failure) };
  const option = ({ check, ...rest }: ResponseOption) => ({ ...rest, ...outcome(rest), check: pulled(check) });
  return {
    conversation: JSON.parse(JSON.stringify({
      schemaVersion: 5, id: graph.id, title: graph.title, identifier: graph.identifier, startNodeId: graph.startNodeId,
      stateVariables: stateVariables.filter((variable) => variable.scope === "conversation" && !variable.deleted),
      voices: [],
      nodes: nodes.map(({ position: _, check, ...node }) => ({ ...node, check: pulled(check), options: node.options.map(option) })),
    })),
    stateVariables: JSON.parse(JSON.stringify(stateVariables.filter((variable) => variable.scope !== "conversation" && !variable.deleted))),
    voices,
  };
}

test("a Pull has everything that the editor shows", async () => {
  const folder = await mkdtemp(join(tmpdir(), "discologue-pull-"));
  closers.push(() => void rm(folder, { recursive: true, force: true }));
  const read = async (name: string) => JSON.parse(await readFile(join(folder, name), "utf8"));

  const flo = await signIn("Flo");
  const { teamId, conversationId } = await startGame(flo);
  await flo.ask.createConversation({ teamId, name: "Lighthouse" });
  await waitFor(() => expect(flo.view.data.conversations).toHaveLength(2));
  const { gameId } = flo.view.data.games[0];
  const editor = openEditor(flo, conversationId);
  await waitFor(() => expect(editor.passages()).toHaveLength(1));

  // One of everything.
  const portrait = png(8, 8);
  const mara = (await editor.createVoice({ name: "Mara", title: "Pilot", color: "#e6bb62", portrait }))!;
  const gone = (await editor.createVoice({ name: "Gone", color: "#aabbcc" }))!;
  // Only a Check has it.
  const rusty = (await editor.createVoice({ name: "Rusty", color: "#ccbbaa" }))!;
  const unused = (await editor.createVoice({ name: "Unused and deleted", color: "#aabbcc" }))!;
  await editor.createStateVariable({ name: "trust", type: "number", scope: "character", voiceId: mara, defaultValue: 1.5, description: "Of Mara.\nIn you." });
  await editor.createStateVariable({ name: "days", type: "number", scope: "global", defaultValue: 3 });
  await editor.createStateVariable({ name: "mood", type: "enum", scope: "conversation", defaultValue: "calm", enumValues: ["calm", "tense"], autoReset: true });
  await editor.createStateVariable({ name: "word", type: "string", scope: "conversation", defaultValue: "a \"quote\"" });
  await editor.createStateVariable({ name: "old", type: "boolean", scope: "global", defaultValue: true });
  await editor.createStateVariable({ name: "gone_too", type: "boolean", scope: "character", voiceId: gone, defaultValue: true });
  await waitFor(() => expect(editor.open().graph.stateVariables).toHaveLength(6));
  const variable = (name: string) => editor.open().graph.stateVariables.find((each) => each.name === name)!.id;
  const [trust, mood, word, old] = ["trust", "mood", "word", "old"].map(variable);
  const [first, second, third, deleted] = [editor.passages()[0].id, newStoredId(), newStoredId(), newStoredId()];
  // Some are referred to from places that come before them.
  const [steer, notice, buried] = [newStoredId(), newStoredId(), newStoredId()];
  const nothing = { mutations: [], signals: [] };
  const option = (id: string, change: Partial<ResponseOption> = {}): ResponseOption =>
    ({ id, text: id, targetId: null, mutations: [], signals: [], ...change });
  editor.change((scene) => ({
    ...scene,
    startNodeId: second,
    nodes: [
      { ...scene.nodes[0], voiceId: mara, options: [
        option(newStoredId(), {
          text: "Go. 🌊", targetId: second, toneTag: "Calm", hideWhenUnmet: true,
          condition: { kind: "group", logic: "and", negate: false, rules: [
            { kind: "compare", variableId: trust, op: "gte", value: 1 },
            { kind: "group", logic: "or", negate: true, rules: [
              { kind: "compare", variableId: mood, op: "neq", value: "tense" },
              { kind: "compare", variableId: word, op: "contains", value: "Q" },
            ] },
            { kind: "compare", variableId: null, op: "eq", value: true },
            { kind: "check", checkId: steer, result: "notAttempted" },
            { kind: "group", logic: "or", negate: false, rules: [
              { kind: "check", checkId: notice, result: "succeeded" },
              { kind: "check", checkId: buried, result: "failed" },
            ] },
          ] },
          mutations: [
            { id: "a", variableId: trust, op: "increment", value: -0.5 },
            { id: "b", variableId: old, op: "toggle", value: true },
            { id: "c", variableId: null, op: "set", value: "x" },
            { id: "f", op: "lock", checkId: notice },
            { id: "g", op: "unlock", checkId: buried },
          ],
          signals: [{ id: "s", name: "sting", fields: [{ name: "cue", value: "fog" }, { name: "loud", value: false }] }],
        }),
        option(newStoredId(), {
          targetId: second,
          check: {
            id: steer, name: "steer_clear", onceOnly: true, voiceId: mara, difficulty: 12.5, failureTargetId: deleted,
            success: { mutations: [{ id: "d", variableId: trust, op: "set", value: 4 }], signals: [] },
            failure: { mutations: [{ id: "h", op: "unlock", checkId: steer }], signals: [{ id: "t", name: "crash", fields: [{ name: "loud", value: true }] }] },
          },
        }),
        option(newStoredId(), {
          check: {
            id: newStoredId(), name: "forgotten", passive: true, voiceId: rusty, difficulty: 0, failureTargetId: null,
            success: { mutations: [], signals: [] }, failure: { mutations: [], signals: [] },
          },
        }),
        option(newStoredId(), { text: "" }),
        option(newStoredId(), { targetId: deleted }),
      ] },
      {
        id: second, title: "Second", voiceId: gone, text: "Line one.\nLine two.", position: { x: 1, y: 2 }, options: [],
        check: {
          id: notice, name: "notice", passive: true, onceOnly: true, voiceId: mara, difficulty: 6, failureTargetId: first,
          success: { mutations: [], signals: [] },
          failure: { mutations: [{ id: "e", variableId: trust, op: "set", value: 0 }], signals: [] },
        },
      },
      {
        id: third, title: "Third", voiceId: null, text: "", position: { x: 5, y: 6 }, options: [],
        check: {
          id: newStoredId(), name: "nowhere_yet", passive: true, voiceId: null, difficulty: 6,
          success: { mutations: [], signals: [] }, failure: { mutations: [], signals: [] },
        },
      },
      { id: deleted, title: "Deleted", voiceId: unused, text: "Nobody reads this.", position: { x: 3, y: 4 }, options: [
        option(newStoredId(), {
          check: { id: buried, name: "buried", voiceId: mara, difficulty: 1, failureTargetId: null, success: nothing, failure: nothing },
        }),
      ] },
    ],
  }));
  await waitFor(() => expect(editor.open().saving).toBe("saved"));
  editor.setText(first, "It’s “quiet” — for now.");
  editor.change((scene) => ({ ...scene, nodes: scene.nodes.filter((node) => node.id !== deleted) }));
  await waitFor(() => expect(editor.open()).toMatchObject({ saving: "saved", graph: { deletedPassages: [{ id: deleted }] } }));
  await editor.deleteVoice(gone);
  await editor.deleteVoice(rusty);
  await editor.deleteVoice(unused);
  await editor.deleteStateVariable(old);
  await waitFor(() => expect(editor.open().graph.stateVariables.filter((each) => each.deleted)).toHaveLength(2));

  expect(await pull(flo.token)).toBe(`[GameChoice { id: "${gameId}", name: "Harbor Lights" }]`);
  const said = await pull(flo.token, String(gameId), folder);
  expect(said).toBe('Report { added: ["dockside", "lighthouse"], changed: [], unchanged: 0, left_alone: [] }');
  const expected = asPulled(editor.open().graph);
  expect(expected.conversation.nodes).toHaveLength(3);
  expect(await read("conversations/dockside.disco")).toEqual(expected.conversation);
  const game = await read("game.json");
  expect(game).toMatchObject({ schemaVersion: 5, id: String(gameId), name: "Harbor Lights", stateVariables: expected.stateVariables });
  expect(game.stateVariables.map((each: { name: string }) => each.name)).toEqual(["trust", "days"]);
  expect(game.voices).toEqual([
    { id: mara, name: "Mara", identifier: "mara", title: "Pilot", color: "#e6bb62", portrait: "portraits/mara.png" },
    { id: gone, name: "Gone", identifier: "gone", color: "#aabbcc", deleted: true },
    { id: rusty, name: "Rusty", identifier: "rusty", color: "#ccbbaa", deleted: true },
  ]);
  expect(new Uint8Array(await readFile(join(folder, "portraits/mara.png")))).toEqual(portrait);

  // Nothing changes when nobody changed anything.
  expect(await pull(flo.token, String(gameId), folder)).toBe("Report { added: [], changed: [], unchanged: 2, left_alone: [] }");

  // Someone who can only read gets the same, and someone on another Team only what's shared with it.
  const gus = await signIn("Gus");
  await expect(pull(gus.token, String(gameId), folder)).rejects.toThrow("you're not on any of its Teams");
  await flo.ask.createTeam({ gameId, name: "Others" });
  const others = await waitFor(() => {
    const team = flo.view.data.teams.find((each) => each.name === "Others");
    expect(team).toBeDefined();
    return team!;
  });
  await flo.ask.joinTeam({ teamId: others.teamId });
  await joinTeam(flo, others.teamId, gus);
  await expect(pull(gus.token, String(gameId), folder)).rejects.toThrow("no Conversations");
  await flo.ask.shareConversation({ conversationId, teamId: others.teamId, access: { tag: "Read" } });
  editor.setText(first, "Louder now.");
  // Told on the next tick, so it may still say that everything is saved.
  await waitFor(() => expect(editor.open()).toMatchObject({ saving: "saved", graph: { nodes: [{ text: "Louder now." }, {}, {}] } }));
  expect(await pull(gus.token, String(gameId), folder))
    .toBe('Report { added: [], changed: ["dockside"], unchanged: 0, left_alone: ["conversations/lighthouse.disco"] }');
  expect(await read("conversations/dockside.disco")).toEqual(asPulled(editor.open().graph).conversation);
  expect((await readdir(folder)).sort()).toEqual(["conversations", "game.json", "portraits"]);
  await expect(pull("nonsense")).rejects.toThrow("Can't connect to Discologue");
}, 60_000);

test("one damaged text doesn't keep anyone from the rest, and can be repaired", async () => {
  const folder = await mkdtemp(join(tmpdir(), "discologue-pull-"));
  closers.push(() => void rm(folder, { recursive: true, force: true }));
  const joy = await signIn("Joy");
  const { conversationId } = await startGame(joy);
  const { gameId } = joy.view.data.games[0];
  const first = openEditor(joy, conversationId);
  await waitFor(() => expect(first.passages()).toHaveLength(1));
  const { id } = first.passages()[0];
  first.setPassage(id, { title: "Pier", text: "Fog.", options: [{ id: newStoredId(), text: "Wait.", targetId: null, mutations: [], signals: [] }] });
  await waitFor(() => expect(first.open().saving).toBe("saved"));

  const damage = { tag: "Passage" as const, value: { passageId: BigInt(id), change: { tag: "Text" as const, value: new Uint8Array([9, 9, 9]) } } };
  await joy.ask.editConversation({ conversationId, edits: [damage] });
  const second = openEditor(joy, conversationId);
  for (const editor of [first, second]) {
    await waitFor(() => expect(editor.open().graph.damagedTexts).toEqual([{ of: "passage", id }]));
    expect(editor.passages()[0]).toMatchObject({ text: "Fog.", options: [{ text: "Wait." }] });
  }
  await expect(pull(joy.token, String(gameId), folder)).rejects.toThrow("is damaged. Look it over and edit it in Discologue");

  second.setText(id, "Fog rolls in.");
  for (const editor of [first, second]) {
    await waitFor(() => expect(editor.open().graph.damagedTexts).toEqual([]));
    expect(editor.text()).toBe("Fog rolls in.");
  }
  await pull(joy.token, String(gameId), folder);
  const pulled = JSON.parse(await readFile(join(folder, "conversations/dockside.disco"), "utf8"));
  expect(pulled.nodes[0].text).toBe("Fog rolls in.");
});
