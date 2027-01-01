import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { BranchSchema, CheckSchema, EffectSchema, ExportedConversationSchema, OptionsSchema, PassageSchema, PositionSchema, SequenceSchema, StateValueSchema } from "../domain/schema";
import { type Choice, type Playthrough, beginning } from "./rules";
import { loadRules } from "./testing";

const { answer, choose, look, proceed, setLocked, setValue, startAgain, startAt } = await loadRules();

/** These also say where they are on the canvas. */
const placed = <Fields extends Schema.Struct.Fields>({ fields }: Schema.Struct<Fields>) => Schema.Struct({ ...fields, position: PositionSchema });

/** What `playthroughs/README.md` describes. */
const PlaythroughFile = Schema.Struct({
  scene: Schema.Struct({
    ...ExportedConversationSchema.fields,
    startPosition: PositionSchema,
    nodes: Schema.Array(Schema.Union([
      placed(PassageSchema), placed(OptionsSchema), placed(CheckSchema), placed(BranchSchema), placed(SequenceSchema), placed(EffectSchema),
    ])),
  }),
  playthroughs: Schema.Array(Schema.Struct({
    name: Schema.String,
    steps: Schema.Array(Schema.Struct({
      do: Schema.Literals(["start", "startAgain", "startAt", "choose", "proceed", "answer", "set", "lock", "unlock", "reload"]),
      node: Schema.optional(Schema.String),
      option: Schema.optional(Schema.String),
      variable: Schema.optional(Schema.String),
      value: Schema.optional(StateValueSchema),
      check: Schema.optional(Schema.String),
      succeeded: Schema.optional(Schema.Boolean),
      expect: Schema.optional(Schema.Struct({
        standing: Schema.optional(Schema.Literals(["open", "continue", "waiting", "stuck", "ended", "missing"])),
        passage: Schema.optional(Schema.NullOr(Schema.String)),
        options: Schema.optional(Schema.NullOr(Schema.String)),
        text: Schema.optional(Schema.String),
        reachedBy: Schema.optional(Schema.Array(Schema.Struct({ check: Schema.String, succeeded: Schema.Boolean }))),
        asks: Schema.optional(Schema.NullOr(Schema.Struct({
          check: Schema.String,
          code: Schema.String,
          voice: Schema.NullOr(Schema.String),
          difficulty: Schema.Number,
          secret: Schema.optional(Schema.Boolean),
        }))),
        available: Schema.optional(Schema.Array(Schema.String)),
        locked: Schema.optional(Schema.Array(Schema.String)),
        hidden: Schema.optional(Schema.Array(Schema.String)),
        values: Schema.optional(Schema.Record(Schema.String, StateValueSchema)),
        results: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.Boolean))),
        checkLocks: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
        visits: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
        emits: Schema.optional(Schema.Array(Schema.Struct({
          name: Schema.String,
          payload: Schema.Record(Schema.String, StateValueSchema),
        }))),
        refused: Schema.optional(Schema.Literals(["unavailable", "absent", "value", "waiting", "unasked", "notContinuing"])),
      })),
    })),
  })),
});
type Scene = typeof PlaythroughFile.Type["scene"];
type Step = typeof PlaythroughFile.Type["playthroughs"][number]["steps"][number];

const files = import.meta.glob("../../../playthroughs/*.json", { eager: true, import: "default" });

function take(play: Playthrough, scene: Scene, step: Step): Playthrough | { refused: string } {
  switch (step.do) {
    case "start": return beginning(0);
    case "startAgain": return startAgain(play, scene, 0);
    case "startAt": return startAt(play, scene, step.node!, 0);
    case "choose": return choose(play, scene, step.option!, 0);
    case "proceed": return proceed(play, scene, 0);
    case "answer": return answer(play, scene, step.check!, step.succeeded!, 0);
    case "set": return setValue(play, scene, step.variable!, step.value!) ?? { refused: "value" };
    case "lock": return setLocked(play, scene, step.check!, true);
    case "unlock": return setLocked(play, scene, step.check!, false);
    // The playtest is never saved, but it does have to consist of plain data.
    case "reload": return JSON.parse(JSON.stringify(play));
  }
}

it("finds the files", () => expect(Object.keys(files).length).toBeGreaterThanOrEqual(12));

for (const [path, content] of Object.entries(files)) {
  // Anything the format doesn't have, such as a misspelt field, would otherwise go unchecked.
  const { scene, playthroughs } = Schema.decodeUnknownSync(PlaythroughFile, { onExcessProperty: "error" })(content);
  describe(path.split("/").at(-1)!, () => {
    it.each(playthroughs)("$name", ({ steps }) => {
      let play = beginning(0);
      let signals = 0;
      steps.forEach((step, index) => {
        const next = take(play, scene, step);
        const refused = "refused" in next ? next.refused : undefined;
        if (!("refused" in next)) play = next;

        const now = look(play, scene);
        if (step.do === "start") signals = 0;
        const emitted = now.signals.filter(({ id }) => id > signals).toReversed();
        signals = now.signals[0]?.id ?? 0;
        const expected = step.expect ?? {};
        const optionsThat = (fits: (choice: Choice) => boolean) => now.choices.filter(fits).map(({ option }) => option.id);
        const actual = {
          standing: now.standing,
          passage: now.line?.id ?? null,
          text: now.line?.text,
          options: now.options?.id ?? null,
          reachedBy: now.ledHere.map(({ checkId, succeeded }) => ({ check: checkId, succeeded })),
          asks: now.asked
            ? { check: now.asked.check.id, code: now.asked.check.code, voice: now.asked.voice?.id ?? null, difficulty: now.asked.check.difficulty, secret: now.asked.check.secret }
            : null,
          available: optionsThat(({ isAvailable }) => isAvailable),
          locked: optionsThat(({ isAvailable, isHidden }) => !isAvailable && !isHidden),
          hidden: optionsThat(({ isHidden }) => isHidden),
          values: Object.fromEntries(Object.keys(expected.values ?? {}).map((id) => [id, now.values[id]])),
          results: Object.fromEntries(Object.keys(expected.results ?? {}).map((id) => [id, now.results[id] ?? null])),
          checkLocks: Object.fromEntries(Object.keys(expected.checkLocks ?? {}).map((id) => [id, now.locked.includes(id)])),
          visits: Object.fromEntries(Object.keys(expected.visits ?? {}).map((id) => [id, now.visits[id] ?? 0])),
          emits: emitted.map(({ name, payload }) => ({ name, payload })),
        };
        const checked = Object.fromEntries(Object.entries(actual).filter(([field]) => field in expected));
        expect({ ...checked, refused }, `step ${index + 1}: ${step.do}`).toEqual({ refused: undefined, ...expected });
      });
    });
  });
}
