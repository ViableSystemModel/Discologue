import { BinaryReader, BinaryWriter, Timestamp } from "spacetimedb";
import { describe, expect, it } from "vitest";
import type { CompareOp, ConditionExpr, Signal, StateMutation, StateValue } from "../domain/schema";
import type { Edit, NodeContent } from "../editing/content";
import * as Stored from "../spacetime_bindings/types";
import { readCondition, readMutation, readNode, readSignal, readStateVariable, readVoice, storeCondition, storeEdit, storeMutation, storeSignal, storeTextUpdate } from "./dialogue";

/** What's left of something after going to the server and back. */
function send<T>(type: { serialize: (writer: BinaryWriter, value: T) => void; deserialize: (reader: BinaryReader) => T }, value: T): T {
  const writer = new BinaryWriter(64);
  type.serialize(writer, value);
  return type.deserialize(new BinaryReader(writer.getBuffer()));
}

const compare = (variableId: string | null, op: CompareOp, value: StateValue): ConditionExpr =>
  ({ kind: "compare", variableId, op, value });
const group = (logic: "and" | "or", negate: boolean, ...rules: ConditionExpr[]): ConditionExpr =>
  ({ kind: "group", logic, negate, rules });

describe("what the server stores", () => {
  it("keeps every kind of Condition whole", () => {
    const conditions: ConditionExpr[] = [
      compare("1", "eq", true),
      group("or", true),
      group("and", false, ...(["eq", "neq", "lt", "lte", "gt", "gte", "contains"] as const).map((op) => compare("2", op, -0.5))),
      group("and", false,
        compare("1", "eq", ""),
        group("or", true, compare(null, "eq", false), group("and", true, compare("18446744073709551615", "contains", "é🌊"))),
        group("or", false),
        compare("3", "neq", "last"),
      ),
      ...(["notAttempted", "succeeded", "failed"] as const).map((result): ConditionExpr =>
        group("or", true, compare("1", "eq", 1), { kind: "check", checkId: "9223372036854775807", result })),
    ];
    for (const condition of conditions) {
      expect(readCondition(send(Stored.Condition, storeCondition(condition)))).toEqual(condition);
    }
  });

  it("never makes an unreadable Condition easier to pass", () => {
    const [outer, inner] = storeCondition(group("and", false, compare("1", "eq", true))).parts;
    const unfinished = compare(null, "eq", true);
    for (const parts of [
      [],
      [inner],
      [outer, { ...inner, within: undefined }],
      [outer, { ...inner, within: 5 }],
      [outer, { ...inner, within: 1 }],
      [{ ...inner, within: undefined }, { ...inner, within: 0 }],
    ]) {
      expect(readCondition({ parts })).toEqual(unfinished);
    }
  });

  it("keeps every kind of State Mutation and Signal whole", () => {
    const mutations: StateMutation[] = [
      { id: "a", variableId: "1", op: "set", value: "calm" },
      { id: "b", variableId: "2", op: "set", value: false },
      { id: "c", variableId: "3", op: "increment", value: -2.5 },
      { id: "d", variableId: "4", op: "toggle", value: true },
      { id: "e", variableId: null, op: "set", value: 0 },
      { id: "f", checkId: "9223372036854775807", op: "lock" },
      { id: "g", checkId: "5", op: "unlock" },
    ];
    for (const mutation of mutations) {
      expect(readMutation(send(Stored.StateMutation, storeMutation(mutation)))).toEqual(mutation);
    }
    const signal: Signal = {
      id: "s", name: "camera.focus", fields: [
        { name: "target", value: "ivo" }, { name: "seconds", value: 0.6 }, { name: "cut", value: false },
      ],
    };
    expect(readSignal(send(Stored.Signal, storeSignal(signal)))).toEqual(signal);
  });

  it("sends every kind of edit as the server knows it", () => {
    const id = "9223372036854775807";
    const node = (change: object) => ({ tag: "Node", value: { nodeId: BigInt(id), change } });
    const option = (change: object) => ({ tag: "ResponseOption", value: { responseOptionId: BigInt(id), change } });
    const condition = compare("5", "gt", 1);
    const at = { x: -1.5, y: 2 };
    const cases: [Edit, object][] = [
      [{ of: "conversation", field: "name", value: "Pier" }, { tag: "Rename", value: "Pier" }],
      [{ of: "conversation", field: "start", value: id }, { tag: "SetStart", value: BigInt(id) }],
      [{ of: "conversation", field: "start", value: null }, { tag: "SetStart", value: undefined }],
      [{ of: "conversation", field: "startPosition", value: at }, { tag: "SetStartPosition", value: at }],
      [{ of: "node", id, field: "deleted", value: true }, node({ tag: "Delete" })],
      [{ of: "node", id, field: "deleted", value: false }, node({ tag: "Restore" })],
      [{ of: "node", id, field: "name", value: "Pier" }, node({ tag: "Name", value: "Pier" })],
      [{ of: "node", id, field: "name", value: undefined }, node({ tag: "Name", value: "" })],
      [{ of: "node", id, field: "position", value: at }, node({ tag: "Position", value: at })],
      [{ of: "node", id, field: "within", value: { stackId: "3", place: 0.5 } }, node({ tag: "Within", value: { stackId: 3n, place: 0.5 } })],
      [{ of: "node", id, field: "within", value: undefined }, node({ tag: "Within", value: undefined })],
      [{ of: "node", id, field: "link", key: "next", value: "3" }, node({ tag: "Link", value: { outlet: { tag: "Next" }, target: 3n } })],
      [{ of: "node", id, field: "link", key: "success", value: null }, node({ tag: "Link", value: { outlet: { tag: "Success" }, target: undefined } })],
      [{ of: "node", id, field: "link", key: "failure", value: "3" }, node({ tag: "Link", value: { outlet: { tag: "Failure" }, target: 3n } })],
      [{ of: "node", id, field: "link", key: "otherwise", value: "3" }, node({ tag: "Link", value: { outlet: { tag: "Otherwise" }, target: 3n } })],
      [{ of: "node", id, field: "link", key: "51", value: "3" }, node({ tag: "Link", value: { outlet: { tag: "Way", value: 51n }, target: 3n } })],
      [{ of: "node", id, field: "exit", value: "3" }, node({ tag: "Exit", value: 3n })],
      [{ of: "node", id, field: "voiceId", value: null }, node({ tag: "Voice", value: undefined })],
      [{ of: "node", id, field: "voiceId", value: "7" }, node({ tag: "Voice", value: 7n })],
      [{ of: "node", id, field: "code", value: "sway" }, node({ tag: "Code", value: "sway" })],
      [{ of: "node", id, field: "difficulty", value: 12.5 }, node({ tag: "Difficulty", value: 12.5 })],
      [{ of: "node", id, field: "onceOnly", value: true }, node({ tag: "OnceOnly", value: true })],
      [{ of: "node", id, field: "onceOnly", value: undefined }, node({ tag: "OnceOnly", value: false })],
      [{ of: "node", id, field: "secret", value: true }, node({ tag: "Secret", value: true })],
      [{ of: "node", id, field: "secret", value: undefined }, node({ tag: "Secret", value: false })],
      [{ of: "node", id, field: "cases", value: [{ id: "51", condition, next: "3" }, { id: "52", next: null }] }, node({
        tag: "Cases", value: [{ id: 51n, condition: storeCondition(condition), next: 3n }, { id: 52n, condition: undefined, next: undefined }],
      })],
      [{ of: "node", id, field: "turns", value: [{ id: "61", next: "3" }] }, node({ tag: "Turns", value: [{ id: 61n, next: 3n }] })],
      [{ of: "node", id, field: "after", value: "loop" }, node({ tag: "AfterLast", value: { tag: "Loop" } })],
      [{ of: "node", id, field: "mutations", value: [] }, node({ tag: "Mutations", value: [] })],
      [{ of: "node", id, field: "signals", value: [] }, node({ tag: "Signals", value: [] })],
      [{ of: "option", id, field: "created", value: "3" }, option({ tag: "Create", value: 3n })],
      [{ of: "option", id, field: "deleted", value: true }, option({ tag: "Delete" })],
      [{ of: "option", id, field: "deleted", value: false }, option({ tag: "Restore" })],
      [{ of: "option", id, field: "place", value: 0.5 }, option({ tag: "Place", value: 0.5 })],
      [{ of: "option", id, field: "next", value: null }, option({ tag: "Next", value: undefined })],
      [{ of: "option", id, field: "toneTag", value: "Calm" }, option({ tag: "ToneTag", value: "Calm" })],
      [{ of: "option", id, field: "condition", value: undefined }, option({ tag: "Condition", value: undefined })],
      [{ of: "option", id, field: "hideWhenUnmet", value: true }, option({ tag: "HideWhenUnmet", value: true })],
      [{ of: "option", id, field: "hideWhenUnmet", value: undefined }, option({ tag: "HideWhenUnmet", value: false })],
    ];
    for (const [edit, stored] of cases) expect(send(Stored.Edit, storeEdit(edit)), edit.field).toMatchObject(stored);
    const update = new Uint8Array([1, 2]);
    expect(send(Stored.Edit, storeTextUpdate({ of: "option", id, update }))).toEqual(option({ tag: "Text", value: update }));
    expect(send(Stored.Edit, storeTextUpdate({ of: "passage", id, update }))).toEqual(node({ tag: "Text", value: update }));
  });

  it("keeps every kind of Node whole, also one that's new", () => {
    const condition = compare("5", "gt", 1);
    const contents: NodeContent[] = [
      { kind: "passage", voiceId: "7", next: "3" },
      { kind: "passage", voiceId: null, next: null },
      { kind: "options" },
      { kind: "check", code: "sway", voiceId: "7", difficulty: 12.5, onceOnly: true, success: "3", failure: null },
      { kind: "branch", cases: [{ id: "51", condition, next: "3" }, { id: "52", next: null }], otherwise: "4" },
      { kind: "sequence", turns: [{ id: "61", next: "3" }], after: "loop" },
      { kind: "sequence", turns: [], after: "stay" },
      { kind: "effect", mutations: [{ id: "m", variableId: "1", op: "set", value: 1 }], signals: [{ id: "s", name: "horn", fields: [] }], next: "3" },
      { kind: "stack", next: "3" },
      { kind: "portal", exit: "3" },
      { kind: "exit", color: 2, next: "4" },
    ];
    const edit = { by: 2n, at: new Timestamp(3n) };
    for (const content of contents) {
      const stored = send(Stored.Edit, storeEdit({ of: "node", id: "9", field: "created", value: content }));
      if (stored.tag !== "Node" || stored.value.change.tag !== "Create") throw new Error(stored.tag);
      const row = { nodeId: 9n, conversationId: 1n, name: "", position: { x: 1, y: 2 }, within: undefined, content: stored.value.change.value.content, created: edit, updated: undefined, deleted: undefined, secret: false };
      expect(readNode(send(Stored.Node, row))).toEqual({ ...content, position: { x: 1, y: 2 }, createdAt: 3, deleted: false, changedBy: "2" });
      expect(readNode({ ...row, name: "Pier", within: { stackId: 4n, place: 0.5 }, deleted: { ...edit, by: 5n } }))
        .toMatchObject({ name: "Pier", within: { stackId: "4", place: 0.5 }, deleted: true, changedBy: "5" });
    }
  });

  it("says why a State Variable is gone", () => {
    const row = {
      stateVariableId: 4n, gameId: 1n, belongsTo: { tag: "Voice", value: 7n }, name: "trust", valueType: { tag: "Number" },
      enumValues: [], defaultValue: { tag: "Number", value: 1 }, autoReset: false, description: undefined,
      created: { by: 1n, at: 0 as never }, updated: undefined, deleted: undefined,
    } satisfies Stored.StateVariable;
    expect(readStateVariable(row, new Set())).toMatchObject({ id: "4", scope: "character", voiceId: "7", type: "number", deleted: undefined });
    expect(readStateVariable(row, new Set(["7"])).deleted).toBe("voice");
    expect(readStateVariable({ ...row, deleted: row.created }, new Set(["7"])).deleted).toBe("itself");
  });

  it("finds portraits on the server it's connected to", () => {
    const voice = { voiceId: 7n, name: "Mara", identifier: "mara", title: undefined, color: "#5cb0d6", portraitPath: "/v1/files/x", deleted: false };
    expect(readVoice(voice, "wss://db.example").portraitUrl).toBe("https://db.example/v1/files/x");
    expect(readVoice(voice, "http://127.0.0.1:3001").portraitUrl).toBe("http://127.0.0.1:3001/v1/files/x");
    expect(readVoice({ ...voice, portraitPath: undefined }, "https://db.example").portraitUrl).toBeUndefined();
  });
});
