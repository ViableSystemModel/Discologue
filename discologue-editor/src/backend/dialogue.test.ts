import { BinaryReader, BinaryWriter } from "spacetimedb";
import { describe, expect, it } from "vitest";
import type { CompareOp, ConditionExpr, Signal, StateMutation, StateValue } from "../domain/schema";
import * as Stored from "../spacetime_bindings/types";
import { readCondition, readMutation, readSignal, readStateVariable, readVoice, storeCondition, storeMutation, storeSignal } from "./dialogue";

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
    const voice = { voiceId: 7n, name: "Mara", title: undefined, color: "#5cb0d6", portraitPath: "/v1/files/x", deleted: false };
    expect(readVoice(voice, "wss://db.example").portraitUrl).toBe("https://db.example/v1/files/x");
    expect(readVoice(voice, "http://127.0.0.1:3001").portraitUrl).toBe("http://127.0.0.1:3001/v1/files/x");
    expect(readVoice({ ...voice, portraitPath: undefined }, "https://db.example").portraitUrl).toBeUndefined();
  });
});
