import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ConversationGraphSchema, StateValueSchema } from "../domain/schema";
import { type Choice, type Playthrough, BEGINNING, toward } from "./rules";
import { loadRules } from "./testing";

const { answer, choose, look, proceed, setLocked, setValue, startAgain, startAt } = await loadRules();

/** What `playthroughs/README.md` describes. */
const PlaythroughFile = Schema.Struct({
  scene: ConversationGraphSchema,
  playthroughs: Schema.Array(Schema.Struct({
    name: Schema.String,
    steps: Schema.Array(Schema.Struct({
      do: Schema.Literals(["start", "startAgain", "startAt", "choose", "proceed", "answer", "set", "lock", "unlock", "reload", "loadOld"]),
      passage: Schema.optional(Schema.String),
      option: Schema.optional(Schema.String),
      variable: Schema.optional(Schema.String),
      value: Schema.optional(StateValueSchema),
      check: Schema.optional(Schema.String),
      succeeded: Schema.optional(Schema.Boolean),
      expect: Schema.optional(Schema.Struct({
        standing: Schema.optional(Schema.Literals(["open", "continue", "waiting", "stuck", "ended", "missing"])),
        passage: Schema.optional(Schema.NullOr(Schema.String)),
        text: Schema.optional(Schema.String),
        reachedBy: Schema.optional(Schema.Array(Schema.Struct({ check: Schema.String, succeeded: Schema.Boolean }))),
        asks: Schema.optional(Schema.NullOr(Schema.Struct({
          check: Schema.String,
          name: Schema.String,
          passive: Schema.Boolean,
          voice: Schema.NullOr(Schema.String),
          difficulty: Schema.Number,
        }))),
        available: Schema.optional(Schema.Array(Schema.String)),
        locked: Schema.optional(Schema.Array(Schema.String)),
        hidden: Schema.optional(Schema.Array(Schema.String)),
        values: Schema.optional(Schema.Record(Schema.String, StateValueSchema)),
        results: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.Boolean))),
        checkLocks: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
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
    case "start": return BEGINNING;
    case "startAgain": return startAgain(play, scene);
    case "startAt": return startAt(play, scene, step.passage!);
    case "choose": return choose(play, scene, step.option!, 0);
    case "proceed": return proceed(play, scene, 0);
    case "answer": return answer(play, scene, step.check!, step.succeeded!, 0);
    case "set": return setValue(play, scene, step.variable!, step.value!) ?? { refused: "value" };
    case "lock": return setLocked(play, scene, step.check!, true);
    case "unlock": return setLocked(play, scene, step.check!, false);
    // The playtest is never saved, but it does have to consist of plain data.
    case "reload": return JSON.parse(JSON.stringify(play));
    case "loadOld": return { ...play, at: { ...toward(step.passage!), arrived: true }, results: {}, locked: [], path: [] };
  }
}

it("finds the files", () => expect(Object.keys(files).length).toBeGreaterThanOrEqual(12));

for (const [path, content] of Object.entries(files)) {
  // Anything the format doesn't have, such as a misspelt field, would otherwise go unchecked.
  const { scene, playthroughs } = Schema.decodeUnknownSync(PlaythroughFile, { onExcessProperty: "error" })(content);
  describe(path.split("/").at(-1)!, () => {
    it.each(playthroughs)("$name", ({ steps }) => {
      let play = BEGINNING;
      steps.forEach((step, index) => {
        const next = take(play, scene, step);
        const refused = "refused" in next ? next.refused : undefined;
        const emitted = "refused" in next || !["choose", "answer"].includes(step.do) ? [] : next.path.at(-1)!.emitted;
        if (!("refused" in next)) play = next;

        const now = look(play, scene);
        const ledHere = play.at.kind === "passage" && play.at.arrived ? play.at.ledHere : [];
        const expected = step.expect ?? {};
        const optionsThat = (fits: (choice: Choice) => boolean) => now.choices.filter(fits).map(({ option }) => option.id);
        const actual = {
          standing: now.standing,
          passage: now.passageId,
          text: now.text,
          reachedBy: ledHere.map(({ checkId, succeeded }) => ({ check: checkId, succeeded })),
          asks: now.asked
            ? {
              check: now.asked.check.id,
              name: now.asked.check.name,
              passive: now.asked.check.passive ?? false,
              voice: now.asked.voice?.id ?? null,
              difficulty: now.asked.check.difficulty,
            }
            : null,
          available: optionsThat(({ availability }) => availability.passed),
          locked: optionsThat(({ availability, hidden }) => !availability.passed && !hidden),
          hidden: optionsThat(({ hidden }) => hidden),
          values: Object.fromEntries(Object.keys(expected.values ?? {}).map((id) => [id, now.values[id]])),
          results: Object.fromEntries(Object.keys(expected.results ?? {}).map((id) => [id, play.results[id] ?? null])),
          checkLocks: Object.fromEntries(Object.keys(expected.checkLocks ?? {}).map((id) => [id, play.locked.includes(id)])),
          emits: emitted.map(({ name, payload }) => ({ name, payload })),
        };
        const checked = Object.fromEntries(Object.entries(actual).filter(([field]) => field in expected));
        expect({ ...checked, refused }, `step ${index + 1}: ${step.do}`).toEqual({ refused: undefined, ...expected });
      });
    });
  });
}
