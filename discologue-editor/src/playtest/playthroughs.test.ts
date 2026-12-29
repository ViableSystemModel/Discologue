import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ConversationGraphSchema, StateValueSchema } from "../domain/schema";
import { type Choice, type Playthrough, BEGINNING, choose, look, setValue, startAgain, startAt } from "./rules";

/** What `playthroughs/README.md` describes. */
const PlaythroughFile = Schema.Struct({
  scene: ConversationGraphSchema,
  playthroughs: Schema.Array(Schema.Struct({
    name: Schema.String,
    steps: Schema.Array(Schema.Struct({
      do: Schema.Literals(["start", "startAgain", "startAt", "choose", "set"]),
      passage: Schema.optional(Schema.String),
      option: Schema.optional(Schema.String),
      variable: Schema.optional(Schema.String),
      value: Schema.optional(StateValueSchema),
      expect: Schema.optional(Schema.Struct({
        standing: Schema.optional(Schema.Literals(["open", "stuck", "ended", "missing"])),
        passage: Schema.optional(Schema.NullOr(Schema.String)),
        available: Schema.optional(Schema.Array(Schema.String)),
        locked: Schema.optional(Schema.Array(Schema.String)),
        hidden: Schema.optional(Schema.Array(Schema.String)),
        values: Schema.optional(Schema.Record(Schema.String, StateValueSchema)),
        emits: Schema.optional(Schema.Array(Schema.Struct({
          name: Schema.String,
          payload: Schema.Record(Schema.String, StateValueSchema),
        }))),
        refused: Schema.optional(Schema.Literals(["unavailable", "absent", "value"])),
      })),
    })),
  })),
});
type Scene = typeof PlaythroughFile.Type["scene"];
type Step = typeof PlaythroughFile.Type["playthroughs"][number]["steps"][number];

const files = import.meta.glob("../../../playthroughs/*.json", { eager: true, import: "default" });

function take(play: Playthrough, scene: Scene, step: Step): Playthrough | { refused: string } {
  switch (step.do) {
    case "start": return BEGINNING;
    case "startAgain": return startAgain(play, scene);
    case "startAt": return startAt(play, step.passage!);
    case "choose": return choose(play, scene, step.option!, 0);
    case "set": return setValue(play, scene, step.variable!, step.value!) ?? { refused: "value" };
  }
}

it("finds the files", () => expect(Object.keys(files).length).toBeGreaterThanOrEqual(5));

for (const [path, content] of Object.entries(files)) {
  // Anything the format doesn't have, such as a misspelt field, would otherwise go unchecked.
  const { scene, playthroughs } = Schema.decodeUnknownSync(PlaythroughFile, { onExcessProperty: "error" })(content);
  describe(path.split("/").at(-1)!, () => {
    it.each(playthroughs)("$name", ({ steps }) => {
      let play = BEGINNING;
      steps.forEach((step, index) => {
        const next = take(play, scene, step);
        const refused = "refused" in next ? next.refused : undefined;
        const emitted = "refused" in next || step.do !== "choose" ? [] : next.path.at(-1)!.emitted;
        if (!("refused" in next)) play = next;

        const now = look(play, scene);
        const expected = step.expect ?? {};
        const optionsThat = (fits: (choice: Choice) => boolean) => now.choices.filter(fits).map(({ option }) => option.id);
        const actual = {
          standing: now.standing,
          passage: now.passageId,
          available: optionsThat(({ check }) => check.passed),
          locked: optionsThat(({ check, hidden }) => !check.passed && !hidden),
          hidden: optionsThat(({ hidden }) => hidden),
          values: Object.fromEntries(Object.keys(expected.values ?? {}).map((id) => [id, now.values[id]])),
          emits: emitted.map(({ name, payload }) => ({ name, payload })),
        };
        const checked = Object.fromEntries(Object.entries(actual).filter(([field]) => field in expected));
        expect({ ...checked, refused }, `step ${index + 1}: ${step.do}`).toEqual({ refused: undefined, ...expected });
      });
    });
  });
}
