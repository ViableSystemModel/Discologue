import { BinaryReader, BinaryWriter } from "spacetimedb";
import { describe, expect, it } from "vitest";
import type { CompareOp, ConditionExpr, Signal, StateMutation, StateValue } from "../domain/schema";
import type { Edit } from "../editing/content";
import * as Stored from "../spacetime_bindings/types";
import { readCondition, readMutation, readSignal, readStateVariable, readVoice, storeCondition, storeEdit, storeMutation, storeSignal, storeTextUpdate } from "./dialogue";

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
    const passage = (change: object) => ({ tag: "Passage", value: { passageId: BigInt(id), change } });
    const option = (change: object) => ({ tag: "ResponseOption", value: { passageOptionId: BigInt(id), change } });
    const alternate = (change: object) => ({ tag: "Alternate", value: { passageAlternateId: BigInt(id), change } });
    const condition = compare("5", "gt", 1);
    const check = (change: object) => ({ tag: "Check", value: { checkId: BigInt(id), change } });
    const cases: [Edit, object][] = [
      [{ of: "conversation", field: "name", value: "Pier" }, { tag: "Rename", value: "Pier" }],
      [{ of: "conversation", field: "entryPoint", value: id }, { tag: "SetEntryPoint", value: BigInt(id) }],
      [{ of: "conversation", field: "openings", value: [{ id: "a", condition, targetId: id }, { id: "b", targetId: null }] }, {
        tag: "SetOpenings",
        value: [{ id: "a", condition: storeCondition(condition), targetPassageId: BigInt(id) }, { id: "b", condition: undefined, targetPassageId: undefined }],
      }],
      [{ of: "conversation", field: "startPosition", value: { x: -1.5, y: 2 } }, { tag: "SetStartPosition", value: { x: -1.5, y: 2 } }],
      [{ of: "conversation", field: "startPosition", value: undefined }, { tag: "SetStartPosition", value: undefined }],
      [{ of: "passage", id, field: "created", value: true }, passage({ tag: "Create" })],
      [{ of: "passage", id, field: "deleted", value: true }, passage({ tag: "Delete" })],
      [{ of: "passage", id, field: "deleted", value: false }, passage({ tag: "Restore" })],
      [{ of: "passage", id, field: "title", value: "" }, passage({ tag: "Title", value: "" })],
      [{ of: "passage", id, field: "voiceId", value: null }, passage({ tag: "Voice", value: undefined })],
      [{ of: "passage", id, field: "voiceId", value: "7" }, passage({ tag: "Voice", value: 7n })],
      [{ of: "passage", id, field: "position", value: { x: -1.5, y: 2 } }, passage({ tag: "Position", value: { x: -1.5, y: 2 } })],
      [{ of: "passage", id, field: "targetId", value: "3" }, passage({ tag: "Target", value: 3n })],
      [{ of: "passage", id, field: "targetId", value: undefined }, passage({ tag: "Target", value: undefined })],
      [{ of: "option", id, field: "created", value: "3" }, option({ tag: "Create", value: 3n })],
      [{ of: "option", id, field: "deleted", value: true }, option({ tag: "Delete" })],
      [{ of: "option", id, field: "deleted", value: false }, option({ tag: "Restore" })],
      [{ of: "option", id, field: "place", value: 0.5 }, option({ tag: "Place", value: 0.5 })],
      [{ of: "option", id, field: "targetId", value: null }, option({ tag: "Target", value: undefined })],
      [{ of: "option", id, field: "toneTag", value: "Calm" }, option({ tag: "ToneTag", value: "Calm" })],
      [{ of: "option", id, field: "condition", value: undefined }, option({ tag: "Condition", value: undefined })],
      [{ of: "option", id, field: "hideWhenUnmet", value: true }, option({ tag: "HideWhenUnmet", value: true })],
      [{ of: "option", id, field: "hideWhenUnmet", value: undefined }, option({ tag: "HideWhenUnmet", value: false })],
      [{ of: "option", id, field: "mutations", value: [] }, option({ tag: "Mutations", value: [] })],
      [{ of: "option", id, field: "signals", value: [] }, option({ tag: "Signals", value: [] })],
      [{ of: "alternate", id, field: "created", value: "3" }, alternate({ tag: "Create", value: 3n })],
      [{ of: "alternate", id, field: "deleted", value: true }, alternate({ tag: "Delete" })],
      [{ of: "alternate", id, field: "deleted", value: false }, alternate({ tag: "Restore" })],
      [{ of: "alternate", id, field: "place", value: 0.5 }, alternate({ tag: "Place", value: 0.5 })],
      [{ of: "alternate", id, field: "condition", value: condition }, alternate({ tag: "Condition", value: storeCondition(condition) })],
      [{ of: "alternate", id, field: "condition", value: undefined }, alternate({ tag: "Condition", value: undefined })],
      [{ of: "check", id, field: "created", value: { of: "option", id: "3" } }, check({ tag: "Create", value: { tag: "ResponseOption", value: 3n } })],
      [{ of: "check", id, field: "created", value: { of: "passage", id: "3" } }, check({ tag: "Create", value: { tag: "Passage", value: 3n } })],
      [{ of: "check", id, field: "passive", value: true }, check({ tag: "Passive", value: true })],
      [{ of: "check", id, field: "passive", value: undefined }, check({ tag: "Passive", value: false })],
      [{ of: "check", id, field: "onceOnly", value: true }, check({ tag: "OnceOnly", value: true })],
      [{ of: "check", id, field: "onceOnly", value: undefined }, check({ tag: "OnceOnly", value: false })],
      [{ of: "check", id, field: "deleted", value: true }, check({ tag: "Delete" })],
      [{ of: "check", id, field: "deleted", value: false }, check({ tag: "Restore" })],
      [{ of: "check", id, field: "name", value: "sway" }, check({ tag: "Name", value: "sway" })],
      [{ of: "check", id, field: "voiceId", value: null }, check({ tag: "Voice", value: undefined })],
      [{ of: "check", id, field: "voiceId", value: "7" }, check({ tag: "Voice", value: 7n })],
      [{ of: "check", id, field: "difficulty", value: 12.5 }, check({ tag: "Difficulty", value: 12.5 })],
      [{ of: "check", id, field: "failureTargetId", value: "3" }, check({ tag: "FailureTarget", value: { tag: "Passage", value: 3n } })],
      [{ of: "check", id, field: "failureTargetId", value: null }, check({ tag: "FailureTarget", value: { tag: "End" } })],
      [{ of: "check", id, field: "failureTargetId", value: undefined }, check({ tag: "FailureTarget", value: { tag: "Unchosen" } })],
      [{ of: "check", id, field: "successMutations", value: [] }, check({ tag: "SuccessMutations", value: [] })],
      [{ of: "check", id, field: "successSignals", value: [] }, check({ tag: "SuccessSignals", value: [] })],
      [{ of: "check", id, field: "failureMutations", value: [] }, check({ tag: "FailureMutations", value: [] })],
      [{ of: "check", id, field: "failureSignals", value: [] }, check({ tag: "FailureSignals", value: [] })],
    ];
    for (const [edit, stored] of cases) expect(send(Stored.Edit, storeEdit(edit)), edit.field).toMatchObject(stored);
    const update = new Uint8Array([1, 2]);
    expect(send(Stored.Edit, storeTextUpdate({ of: "option", id, update }))).toEqual(option({ tag: "Text", value: update }));
    expect(send(Stored.Edit, storeTextUpdate({ of: "alternate", id, update }))).toEqual(alternate({ tag: "Text", value: update }));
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
